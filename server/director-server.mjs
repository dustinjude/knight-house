#!/usr/bin/env node
// The HTTP + SSE host for the Consequence Director: one save, served to the web prototype and, later,
// to the Unreal game. Node 22, no dependencies. See README.md ("Running the server") for the routes.
//
//   node server/director-server.mjs [--port 8787] [--saves <dir>] [--root <dir>] [--no-open]
//
// --root (or the KH_CONTENT_ROOT environment variable) is the folder whose data/ holds the cast and
// the scenario content; it defaults to the repo root. web/ is always this repo's.
//
// For tests and tools:  const { url, close } = await startServer({ port: 0, savesDir, root });
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { randomInt } from 'node:crypto';
import { spawn } from 'node:child_process';
import { parseArgs } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as core from './director-core.mjs';
import { ContentLoadError, REPO_ROOT, loadAll } from './content-loader.mjs';
import { StoreError, checkSlot, openStore } from './store.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_PORT = 8787;
export const DEFAULT_SAVES_DIR = path.join(HERE, 'saves');
export const DEFAULT_WEB_DIR = path.join(REPO_ROOT, 'web');
export const BODY_LIMIT = 256 * 1024;
export const UNDO_DEPTH = 30;
export const HEARTBEAT_MS = 20_000;
export const AUTO_SLOT = 'auto';
export const STALE_SLOT = 'auto_stale';
const DRAIN_LIMIT = 16 * 1024 * 1024; // past this an oversized body is not read to the end: the socket is closed

// Director error codes that mean "not now" rather than "not that": answered with 409.
export const WRONG_STATE_CODES = new Set([
  'not_started', 'nothing_to_undo', 'scenario_running', 'no_scenario', 'no_choice', 'already_answered',
  'already_posted', 'party_exists', 'no_party', 'party_refused',
]);

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.glb': 'model/gltf-binary',
};

const LOCAL_HOSTNAMES = new Set(['127.0.0.1', 'localhost']);
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

class HttpError extends Error {
  constructor(status, code, message, headers) {
    super(message);
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

const badRequest = (message) => new HttpError(400, 'bad_request', message);
const notStarted = () => new HttpError(409, 'not_started', 'no game is running: POST /api/new-game first');

// Body fields. A required id is a non-empty string; an optional one may be absent or null.
function need(body, key) {
  const value = body[key];
  if (typeof value !== 'string' || !value) throw badRequest(`"${key}" must be a non-empty string`);
  return value;
}
function optional(body, key) {
  const value = body[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw badRequest(`"${key}" must be a string when given`);
  return value;
}
function defined(object) {
  return Object.fromEntries(Object.entries(object).filter(([, v]) => v !== undefined));
}

// Why a stored save cannot be played against the content as it is now, or null when it can.
export function saveProblem(director, state) {
  const { cast, index } = director.engine;
  if (!isObject(state) || state.version !== 1) return 'it is not a director save (version 1)';
  if (!cast.eligiblePlayerIds().includes(state.playerId)) return `the player "${state.playerId}" is not someone you can play any more`;
  const chars = isObject(state.chars) ? state.chars : {};
  const missing = cast.ids.filter((id) => !Object.hasOwn(chars, id));
  const gone = Object.keys(chars).filter((id) => !cast.has(id));
  if (missing.length || gone.length) {
    const parts = [];
    if (gone.length) parts.push(`no longer in the cast: ${gone.slice(0, 5).join(', ')}`);
    if (missing.length) parts.push(`new to the cast: ${missing.slice(0, 5).join(', ')}`);
    return `the cast has changed since it was saved (${parts.join('; ')})`;
  }
  const sc = state.scenario;
  if (sc) {
    if (!index.scenarios[sc.id]) return `the night "${sc.id}" is no longer in the content`;
    if (sc.venueId !== undefined && !index.venues[sc.venueId]) return `the venue "${sc.venueId}" is no longer in the content`;
    for (const queued of sc.queue ?? []) if (queued?.beatId && !index.beats[queued.beatId]) return `the beat "${queued.beatId}" is no longer in the content`;
    if (sc.choice?.beatId && !index.beats[sc.choice.beatId]) return `the beat "${sc.choice.beatId}" is no longer in the content`;
  }
  const planned = state.party?.plan?.scenarioId;
  if (planned !== undefined && !index.scenarios[planned]) return `the planned night "${planned}" is no longer in the content`;
  for (const offer of state.offers ?? []) if (!index.scenarios[offer?.scenarioId]) return `the offer "${offer?.scenarioId}" is no longer in the content`;
  for (const key of Object.keys(state.pairs ?? {})) {
    const [a, b] = key.split('|');
    if (!cast.has(a) || !cast.has(b)) return `the pair "${key}" names someone who is no longer in the cast`;
  }
  for (const thread of Object.values(state.threads ?? {})) {
    for (const id of thread?.members ?? []) if (!cast.has(id)) return `the thread "${thread.id}" has "${id}", who is no longer in the cast`;
  }
  try {
    const copy = structuredClone(state);
    director.view(copy);
    director.tonight(copy);
  } catch (error) {
    return `the engine cannot read it (${error.message})`;
  }
  return null;
}

// One game: the save, its undo stack, the revision counter the clients use to keep views in order,
// and the stream clients. Everything that changes the save goes through `serial`, one at a time.
function createGame({ director, store, log }) {
  const game = {
    state: null,
    undo: [], // serialised saves, oldest first
    // Revisions only ever grow, across restarts too: the counter starts from the clock, so a client
    // that saw revision n before a restart accepts everything the new process sends.
    rev: Date.now() * 1000,
    notice: null,
  };
  const clients = new Set();
  let chain = Promise.resolve();

  const serial = (work) => {
    const next = chain.then(work);
    chain = next.catch(() => {});
    return next;
  };

  // Start from the autosave when it still fits the content.
  if (store.recoveredFrom) {
    game.notice = {
      code: 'save_reset',
      message: `The saves database was damaged and moved to "${store.recoveredFrom}". A new game is needed.`,
    };
  }
  try {
    const auto = store.load(AUTO_SLOT);
    if (auto) {
      const problem = saveProblem(director, auto.state);
      if (problem) {
        try { store.save(STALE_SLOT, auto.state); } catch { /* keeping a copy is a courtesy */ }
        game.notice = {
          code: 'save_reset',
          message: `The autosave could not be continued because ${problem}. A new game is needed; the old save was kept in slot "${STALE_SLOT}".`,
        };
      } else {
        game.state = auto.state;
      }
    }
  } catch (error) {
    game.notice = { code: 'save_reset', message: `The autosave could not be read (${error.message}). A new game is needed.` };
  }

  const viewOf = () => (game.state ? director.view(game.state) : null);

  const MAX_STREAM_BUFFER = 2 * 1024 * 1024;
  const STREAM_HISTORY = 40;
  const recentFrames = [];
  let lastUndoCall = null;

  const frame = (event, data, rev = game.rev) => `id: ${rev}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  function broadcast(outputs, view) {
    let eventText = '';
    if (outputs.length) {
      eventText += frame('outputs', outputs);
      for (const output of outputs) if (output.type === 'ripple') eventText += frame('ripple', output);
    }
    const text = (outputs.length ? eventText : frame('outputs', outputs)) + frame('view', view);
    if (eventText) {
      recentFrames.push({ rev: game.rev, text: eventText });
      if (recentFrames.length > STREAM_HISTORY) recentFrames.splice(0, recentFrames.length - STREAM_HISTORY);
    }
    if (!clients.size) return;
    for (const res of [...clients]) {
      if (res.destroyed || res.writableEnded || res.writableLength > MAX_STREAM_BUFFER) {
        clients.delete(res);
        try { res.destroy(); } catch { /* ignore */ }
        continue;
      }
      res.write(text);
    }
  }

  function replaySince(lastId) {
    const n = Number(lastId);
    if (!Number.isFinite(n)) return '';
    return recentFrames.filter((entry) => entry.rev > n).map((entry) => entry.text).join('');
  }

  function persist(call, args, outputs) {
    try {
      if (game.state) store.save(AUTO_SLOT, game.state);
      store.logOutputs({ call, args, outputs });
    } catch (error) {
      log(`autosave failed: ${error.message}`);
    }
  }

  // After every change: a new revision, the autosave, and the stream.
  function commit(call, args, outputs) {
    game.rev += 1;
    const view = viewOf();
    persist(call, args, outputs);
    broadcast(outputs, view);
    return { outputs, view, rev: game.rev };
  }

  const pushUndo = (serialised) => {
    game.undo.push(serialised);
    if (game.undo.length > UNDO_DEPTH) game.undo.splice(0, game.undo.length - UNDO_DEPTH);
  };

  // A call into the engine. A call that throws leaves the save exactly as it was.
  function mutate(call, args, work, { undoable = true, coalesce = false } = {}) {
    return serial(() => {
      if (!game.state) throw notStarted();
      const before = JSON.stringify(game.state);
      let result;
      try {
        result = work(game.state);
      } catch (error) {
        game.state = JSON.parse(before);
        throw error;
      }
      if (undoable) {
        if (!(coalesce && lastUndoCall === call && game.undo.length > 0)) pushUndo(before);
        lastUndoCall = call;
      }
      const { outputs, ...extra } = Array.isArray(result) ? { outputs: result } : result;
      return { ...commit(call, args, outputs), ...extra };
    });
  }

  // Replaces the whole save (new game, load, undo).
  function replace(call, args, state, { undoable = true } = {}) {
    if (undoable && game.state) pushUndo(JSON.stringify(game.state));
    lastUndoCall = null;
    game.state = state;
    game.notice = null;
    return commit(call, args, []);
  }

  return {
    game, clients, serial, mutate, replace, viewOf, frame, replaySince,
    get started() { return game.state !== null; },
    settled: () => chain,
  };
}

// `react` at run level, so the outputs (the ripple, its answer, the world) come back with the Reaction.
// It ends the way director.react does (DIRECTOR.md, "react(event)"): pending ripples answered, the
// stale party dropped, the feed grown, the run closed.
function reactWithOutputs(director, state, event) {
  const run = core.beginRun(director.engine, state);
  const reaction = core.react(run, event);
  core.answerPendingRipples(run);
  core.dropStaleParty(run);
  core.growFeed(run);
  return { outputs: core.finishRun(run), reaction };
}

function defaultHouse3dDir() {
  if (process.env.KH_3D_DIR) return process.env.KH_3D_DIR;
  for (const candidate of [
    path.resolve(REPO_ROOT, 'web3d'),
    path.resolve(REPO_ROOT, '..', 'knight-house-3d', 'web'),
    path.resolve(REPO_ROOT, '..', '..', '..', 'knight-house', 'web'),
  ]) {
    try { if (fs.existsSync(path.join(candidate, 'index.html'))) return candidate; } catch { /* next */ }
  }
  return path.resolve(REPO_ROOT, '..', '..', '..', 'knight-house', 'web');
}

export async function startServer({
  port = DEFAULT_PORT,
  host = process.env.KH_HOST ?? (process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1'),
  allowPublicHost = Boolean(process.env.K_SERVICE || process.env.KH_PUBLIC === '1'),
  savesDir = DEFAULT_SAVES_DIR,
  webDir = DEFAULT_WEB_DIR,
  house3dDir = defaultHouse3dDir(),
  root,
  storage = 'auto',
  heartbeatMs = HEARTBEAT_MS,
  log = () => {},
} = {}) {
  const contentRoot = path.resolve(root ?? process.env.KH_CONTENT_ROOT ?? REPO_ROOT);
  const { cast, content } = await loadAll(contentRoot);
  const director = core.createDirector({ cast, content });
  const store = await openStore(savesDir, { backend: storage });
  const g = createGame({ director, store, log });
  const { game } = g;
  const web = path.resolve(webDir);
  let realWeb = web;
  try { realWeb = fs.realpathSync(web); } catch { /* served as 404s until it exists */ }
  const web3d = house3dDir ? path.resolve(house3dDir) : null;
  let realWeb3d = null;
  try { if (web3d && fs.existsSync(path.join(web3d, 'index.html'))) realWeb3d = fs.realpathSync(web3d); } catch { /* optional */ }

  const castAnswer = (() => {
    const c = director.engine.cast;
    const eligible = new Set(c.eligiblePlayerIds());
    return {
      characters: c.ids.map((id) => ({
        id, name: c.firstName(id), displayName: c.displayName(id), group: c.groupOf(id),
        isResident: c.isResident(id), isPet: c.isPet(id), eligible: eligible.has(id),
      })),
      playerSelection: c.seed.playerSelection ?? null,
      ownerId: c.ownerId ?? null,
    };
  })();

  const scenariosAnswer = {
    scenarios: Object.values(director.engine.index.scenarios).map(({ pack }) => {
      const venue = director.engine.index.venues[pack.venue] ?? null;
      return {
        id: pack.id, title: pack.title ?? pack.id, kind: pack.kind, hosted: pack.hosted === true,
        venue: venue ? { id: venue.id, name: venue.name, emoji: venue.emoji ?? null, palette: venue.palette ?? [] } : null,
      };
    }),
  };

  function summaryOf(state) {
    try {
      const c = director.engine.cast;
      const day = core.dayInfo(director.engine, state.clock.day);
      const scenario = state.scenario ? director.engine.index.scenarios[state.scenario.id]?.pack : null;
      return {
        playerId: state.playerId,
        playerName: c.has(state.playerId) ? c.displayName(state.playerId) : null,
        iso: day.iso, label: day.label, time: core.timeLabel(state.clock.minutes),
        night: scenario ? scenario.title ?? scenario.id : null,
      };
    } catch {
      return null;
    }
  }

  function savesAnswer() {
    return {
      saves: store.list().map((row) => {
        let summary = null;
        try { summary = summaryOf(store.load(row.slot)?.state); } catch { /* unreadable */ }
        return { ...row, summary };
      }),
    };
  }

  function systemsAnswer() {
    let names = [];
    try {
      names = fs.readdirSync(path.join(web, 'systems'), { withFileTypes: true })
        .filter((e) => e.isFile() && e.name.endsWith('.mjs') && !e.name.endsWith('.test.mjs'))
        .map((e) => e.name.slice(0, -4))
        .sort();
    } catch { /* no systems folder */ }
    return { modules: names, has3d: Boolean(realWeb3d) };
  }

  const stateAnswer = () => {
    const answer = { started: g.started, view: g.viewOf(), rev: game.rev };
    if (game.notice) answer.notice = game.notice;
    return answer;
  };

  const M = (call, work, opts) => (body) => g.mutate(call, body, (state) => work(state, body), opts);
  const routes = {
    '/api/health': { GET: () => ({ ok: true }) },
    '/api/cast': { GET: () => castAnswer },
    '/api/state': { GET: stateAnswer },
    '/api/scenarios': { GET: () => scenariosAnswer },
    '/api/saves': { GET: () => g.serial(savesAnswer) },
    '/api/dev/systems': { GET: systemsAnswer },
    '/api/stream': { GET: null }, // handled before the JSON routes

    '/api/new-game': {
      POST: (body) => g.serial(() => {
        const playerId = optional(body, 'playerId');
        let seed = body.seed;
        if (seed === undefined || seed === null) seed = randomInt(0, 2 ** 32);
        else if (!(Number.isInteger(seed) || (typeof seed === 'string' && seed))) throw badRequest('"seed" must be an integer or a non-empty string');
        const state = director.newGame({ playerId, seed });
        return { ...g.replace('new-game', { playerId, seed }, state), seed: state.seed };
      }),
    },
    '/api/start': { POST: M('start', (s, b) => director.startScenario(s, need(b, 'scenarioId'))) },
    '/api/advance': { POST: M('advance', (s) => director.advance(s)) },
    '/api/choose': { POST: M('choose', (s, b) => director.choose(s, need(b, 'optionId'))) },
    '/api/end': { POST: M('end', (s) => director.endScenario(s)) },
    '/api/pass-time': { POST: M('pass-time', (s) => director.passTime(s)) },
    '/api/next-day': { POST: M('next-day', (s) => director.nextDay(s)) },
    '/api/jump': { POST: M('jump', (s, b) => director.jumpTo(s, need(b, 'date'))) },
    '/api/chat/send': {
      POST: M('chat/send', (s, b) => director.sendChat(s, defined({
        threadId: need(b, 'threadId'), messageId: optional(b, 'messageId'), replyId: optional(b, 'replyId'), text: optional(b, 'text'),
      }))),
    },
    '/api/chat/read': { POST: M('chat/read', (s, b) => director.markRead(s, need(b, 'threadId')), { undoable: false }) },
    '/api/feed/like': { POST: M('feed/like', (s, b) => director.feedLike(s, need(b, 'itemId'))) },
    '/api/feed/comment': {
      POST: M('feed/comment', (s, b) => director.feedComment(s, need(b, 'itemId'), defined({ quickId: optional(b, 'quickId'), text: optional(b, 'text') }))),
    },
    '/api/feed/post-moment': {
      POST: M('feed/post-moment', (s, b) => director.postMoment(s, need(b, 'momentId'), defined({ kind: optional(b, 'kind') }))),
    },
    '/api/feed/snap': {
      POST: M('feed/snap', (s, b) => {
        let withIds;
        if (b.with !== undefined && b.with !== null) {
          if (!Array.isArray(b.with) || b.with.some((x) => typeof x !== 'string')) throw badRequest('"with" must be an array of strings when given');
          withIds = b.with;
        }
        return director.postSnap(s, defined({
          caption: need(b, 'caption'),
          kind: optional(b, 'kind'),
          with: withIds,
          photo: optional(b, 'photo'),
          risk: optional(b, 'risk'),
        }));
      }),
    },
    '/api/react': { POST: M('react', (s, b) => reactWithOutputs(director, s, b.event)) },
    '/api/minigame': { POST: M('minigame', (s, b) => director.miniGame(s, b.event), { coalesce: true }) },
    '/api/party/preview': {
      POST: (body) => g.serial(() => {
        if (!game.state) throw notStarted();
        return { forecast: director.party.preview(game.state, body.plan) };
      }),
    },
    '/api/party/send': { POST: M('party/send', (s, b) => director.party.send(s, b.plan)) },
    '/api/party/cancel': { POST: M('party/cancel', (s) => director.party.cancel(s)) },
    '/api/party/start': { POST: M('party/start', (s) => director.party.start(s)) },
    '/api/undo': {
      POST: (body) => g.serial(() => {
        if (!game.undo.length) throw new HttpError(409, 'nothing_to_undo', 'there is nothing to undo');
        return g.replace('undo', null, JSON.parse(game.undo.pop()), { undoable: false });
      }),
    },
    '/api/save': {
      POST: (body) => g.serial(() => {
        if (!game.state) throw notStarted();
        const slot = checkSlot(body.slot);
        store.save(slot, game.state);
        return { outputs: [], view: g.viewOf(), rev: game.rev, slot, saves: savesAnswer().saves };
      }),
    },
    '/api/load': {
      POST: (body) => g.serial(() => {
        const slot = checkSlot(body.slot);
        const record = store.load(slot);
        if (!record) throw new HttpError(400, 'unknown_slot', `there is no save in slot "${slot}"`);
        const problem = saveProblem(director, record.state);
        if (problem) throw new HttpError(400, 'stale_save', `slot "${slot}" cannot be loaded: ${problem}`);
        return g.replace('load', { slot }, record.state);
      }),
    },
  };

  // ---- HTTP plumbing ----------------------------------------------------------------------------

  const baseHeaders = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };

  function sendJson(res, status, value, headers = {}) {
    const body = JSON.stringify(value);
    res.writeHead(status, { ...baseHeaders, 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), ...headers });
    res.end(body);
  }

  function sendError(res, error) {
    if (error instanceof HttpError) return sendJson(res, error.status, { error: { code: error.code, message: error.message } }, error.headers);
    if (error instanceof core.DirectorError || error instanceof StoreError) {
      const status = WRONG_STATE_CODES.has(error.code) ? 409 : 400;
      return sendJson(res, status, { error: { code: error.code, message: error.message } });
    }
    log(`internal error: ${error?.stack ?? error}`);
    return sendJson(res, 500, { error: { code: 'internal', message: 'the server hit an unexpected problem; the save was left as it was' } });
  }

  function readBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      let tooBig = false;
      req.on('data', (chunk) => {
        size += chunk.length;
        if (size > BODY_LIMIT) {
          tooBig = true;
          chunks.length = 0;
          if (size > DRAIN_LIMIT) req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      const tooLarge = () => new HttpError(400, 'body_too_large', `the body is over the ${BODY_LIMIT / 1024} kB limit`);
      req.on('end', () => {
        if (tooBig) return reject(tooLarge());
        resolve(Buffer.concat(chunks).toString('utf8'));
      });
      req.on('error', reject);
      // A request cut off before its end (or destroyed above) settles too; after 'end' this is a no-op.
      req.on('close', () => reject(tooBig ? tooLarge() : new HttpError(400, 'bad_request', 'the request ended early')));
    });
  }

  async function readJson(req) {
    const type = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > DRAIN_LIMIT) {
      req.destroy();
      throw new HttpError(400, 'body_too_large', `the body is over the ${BODY_LIMIT / 1024} kB limit`);
    }
    const text = await readBody(req);
    if (type && type !== 'application/json') throw new HttpError(400, 'bad_content_type', 'send the body as application/json');
    if (!text.trim()) return {};
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      throw new HttpError(400, 'bad_json', 'the body is not valid JSON');
    }
    if (!isObject(body)) throw badRequest('the body must be a JSON object');
    return body;
  }

  // A local server: refuse requests that name another host (DNS rebinding) or come from another
  // origin's page, so a web page elsewhere cannot drive the save.
  function checkCaller(req) {
    const hostHeader = req.headers.host;
    if (hostHeader && !allowPublicHost) {
      const hostname = hostHeader.replace(/:\d+$/, '').toLowerCase();
      if (!LOCAL_HOSTNAMES.has(hostname)) throw new HttpError(403, 'forbidden_host', 'this server only answers on 127.0.0.1 and localhost');
    }
    const origin = req.headers.origin;
    if (origin !== undefined) {
      const allowed = origin === `http://${hostHeader}` || (allowPublicHost && origin === `https://${hostHeader}`);
      if (!allowed) throw new HttpError(403, 'forbidden_origin', 'requests from other origins are refused');
    }
  }

  function openStream(req, res) {
    res.writeHead(200, {
      ...baseHeaders,
      'Content-Type': 'text/event-stream; charset=utf-8',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders?.();
    const lastId = req.headers['last-event-id'];
    const missed = lastId !== undefined ? g.replaySince(lastId) : '';
    res.write(`retry: 2000\n\n${missed}${g.frame('view', g.viewOf())}`);
    g.clients.add(res);
    const drop = () => g.clients.delete(res);
    res.on('close', drop);
    res.on('error', drop);
  }

  async function serveStatic(req, res, pathname) {
    const notFound = () => {
      res.writeHead(404, { ...baseHeaders, 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(req.method === 'HEAD' ? undefined : 'Not found\n');
    };
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      throw new HttpError(405, 'method_not_allowed', `${req.method} is not allowed here`, { Allow: 'GET, HEAD' });
    }
    let decoded;
    try {
      decoded = decodeURIComponent(pathname);
    } catch {
      return notFound();
    }
    if (decoded.includes('\0') || decoded.includes('\\')) return notFound();
    const is3d = realWeb3d && (decoded === '/3d' || decoded.startsWith('/3d/'));
    const rawSegments = decoded.split('/').filter(Boolean);
    const segments = is3d ? rawSegments.slice(1) : rawSegments;
    const baseDir = is3d ? web3d : web;
    const realBase = is3d ? realWeb3d : realWeb;
    // No "..", no ".", no dotfiles: nothing outside baseDir and nothing hidden inside it.
    if (rawSegments.some((s) => s.startsWith('.') || s.includes(':'))) return notFound();
    if (decoded === '/3d') {
      res.writeHead(301, { ...baseHeaders, Location: '/3d/' });
      return res.end();
    }
    if (decoded.endsWith('/')) segments.push('index.html');
    const file = path.resolve(baseDir, ...segments);
    if (file !== baseDir && !file.startsWith(baseDir + path.sep)) return notFound();
    let real;
    let stat;
    try {
      real = await fsp.realpath(file);
      stat = await fsp.stat(real);
    } catch {
      return notFound();
    }
    if (!real.startsWith(realBase + path.sep)) return notFound();
    if (stat.isDirectory()) {
      // No listings. A folder with an index page is sent to it with the trailing slash.
      try {
        await fsp.access(path.join(real, 'index.html'));
      } catch {
        return notFound();
      }
      // Built from the checked segments, never from the raw path ("//host" would leave the site).
      res.writeHead(301, { ...baseHeaders, Location: `/${rawSegments.map(encodeURIComponent).join('/')}/` });
      return res.end();
    }
    if (!stat.isFile()) return notFound();
    const type = CONTENT_TYPES[path.extname(real).toLowerCase()] ?? 'application/octet-stream';
    const data = req.method === 'HEAD' ? null : await fsp.readFile(real);
    res.writeHead(200, { ...baseHeaders, 'Content-Type': type, 'Content-Length': stat.size });
    res.end(data ?? undefined);
  }

  async function handle(req, res) {
    try {
      checkCaller(req);
      const url = new URL(req.url, 'http://local');
      const pathname = url.pathname;
      if (!pathname.startsWith('/api/') && pathname !== '/api') return await serveStatic(req, res, req.url.split('?')[0].split('#')[0]);
      const route = Object.hasOwn(routes, pathname) ? routes[pathname] : null;
      if (!route) throw new HttpError(404, 'not_found', `no route ${pathname}`);
      if (!Object.hasOwn(route, req.method)) {
        throw new HttpError(405, 'method_not_allowed', `${req.method} is not allowed on ${pathname}`, { Allow: Object.keys(route).join(', ') });
      }
      if (pathname === '/api/stream') return openStream(req, res);
      const body = req.method === 'POST' ? await readJson(req) : null;
      const answer = await route[req.method](body);
      sendJson(res, 200, answer);
    } catch (error) {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      sendError(res, error);
    }
  }

  // ---- lifecycle --------------------------------------------------------------------------------

  const server = http.createServer((req, res) => {
    handle(req, res);
  });
  server.keepAliveTimeout = 5000;
  await new Promise((resolve, reject) => {
    const failed = (error) => {
      store.close();
      reject(error);
    };
    server.once('error', failed);
    server.listen(port, host, () => {
      server.off('error', failed);
      resolve();
    });
  });

  const heartbeat = setInterval(() => {
    for (const res of g.clients) res.write(`: heartbeat\n\n`);
  }, heartbeatMs);
  heartbeat.unref();

  const address = server.address();
  const url = `http://${host}:${address.port}`;
  let closing = null;

  function close() {
    closing ??= (async () => {
      clearInterval(heartbeat);
      for (const res of g.clients) res.end();
      g.clients.clear();
      const closed = new Promise((resolve) => server.close(() => resolve()));
      server.closeIdleConnections();
      // Let the calls already in the queue finish and answer, then drop whatever is still connected.
      await g.settled();
      await new Promise((resolve) => setImmediate(resolve));
      server.closeAllConnections();
      await closed;
      store.close();
    })();
    return closing;
  }

  return {
    url,
    port: address.port,
    close,
    storage: store.kind,
    contentRoot,
    savesDir: path.resolve(savesDir),
    notice: game.notice,
    get state() { return game.state; },
    get streams() { return g.clients.size; },
    director,
  };
}

// ---- command line --------------------------------------------------------------------------------

function openBrowser(url) {
  const [command, args] = process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', url]]
      : ['xdg-open', [url]];
  try {
    const child = spawn(command, args, { stdio: 'ignore', detached: true });
    child.on('error', () => {});
    child.unref();
  } catch { /* no browser to open: the URL is printed */ }
}

const USAGE = `usage: node server/director-server.mjs [--port 8787] [--saves <dir>] [--root <dir>] [--no-open]

  --port   port on 127.0.0.1 (default ${DEFAULT_PORT}; 0 picks a free one)
  --saves  folder for the save slots (default server/saves)
  --root   folder whose data/ holds the content (default: $KH_CONTENT_ROOT, else the repo root)
  --no-open  do not open a browser`;

async function main() {
  let values;
  try {
    ({ values } = parseArgs({
      options: {
        port: { type: 'string' }, saves: { type: 'string' }, root: { type: 'string' },
        'no-open': { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
      },
    }));
  } catch (error) {
    console.error(`${error.message}\n\n${USAGE}`);
    process.exit(2);
  }
  if (values.help) {
    console.log(USAGE);
    return;
  }
  const port = values.port === undefined ? (process.env.PORT ? Number(process.env.PORT) : DEFAULT_PORT) : Number(values.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    console.error(`--port must be a whole number 0-65535\n\n${USAGE}`);
    process.exit(2);
  }

  let srv;
  try {
    srv = await startServer({
      port,
      savesDir: values.saves ? path.resolve(values.saves) : DEFAULT_SAVES_DIR,
      root: values.root ? path.resolve(values.root) : undefined,
      log: (line) => console.error(line),
    });
  } catch (error) {
    if (error instanceof ContentLoadError) console.error(`The content did not load.\n${error.message}`);
    else if (error?.code === 'invalid_content') console.error(`The content has errors. Run node tools/director/validate-content.mjs for the list.\n${error.message}`);
    else if (error?.code === 'EADDRINUSE') console.error(`Port ${port} is already in use. If Knight House is already running, use it — or pick both --port and a separate --saves folder.`);
    else console.error(error?.message ?? error);
    process.exit(1);
  }

  console.log(`Knight House director on ${srv.url}`);
  console.log(`  content: ${srv.contentRoot}`);
  console.log(`  saves:   ${srv.savesDir} (${srv.storage})`);
  if (srv.state) {
    const view = srv.director.view(srv.state);
    console.log(`  continuing the autosave: ${view.player.name}, ${view.date.label} ${view.date.time}`);
  } else if (srv.notice) {
    console.log(`  ${srv.notice.message}`);
  } else {
    console.log('  no game yet: start one from the page');
  }
  if (!values['no-open'] && !process.env.K_SERVICE) openBrowser(`${srv.url}/`);

  let stopping = false;
  const stop = async () => {
    if (stopping) process.exit(1);
    stopping = true;
    await srv.close();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

const invoked = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (invoked) main();
