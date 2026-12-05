// Pin debugger harness. Sits beside the game runtime:
//   game (UE5 or the mock)  --ws /game-->  harness  <--ws /ui--  desktop UI (browser window)
// The harness owns the 30 s ring buffer, so the replay survives a game crash.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { RingBuffer } from './ring-buffer.mjs';
import { PinStore, defaultPinsDir, isPinId } from './pin-store.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.json': 'application/json', '.jsonl': 'application/x-ndjson' };
export const PROTOCOL = 1;

export function createHarness({ port = 4410, pinsDir = defaultPinsDir(), windowSec = 30, quiet = false } = {}) {
  const publicDir = path.resolve(here, '../public');
  const store = new PinStore(pinsDir);
  const buffer = new RingBuffer(windowSec * 1000);
  const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 13);
  const sessionId = `KH-S-${stamp}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  const log = (...a) => { if (!quiet) console.log('[khpin]', ...a); };

  let game = null;          // the single connected game socket
  let gameInfo = null;      // its hello payload
  let paused = false;
  let lastSample = null;
  let lastFrame = null;
  let pickSeq = 0;
  const picks = new Map();  // requestId -> { ui, u, v, result }
  const uis = new Set();

  const send = (ws, msg) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); };
  const broadcast = (msg) => { const s = JSON.stringify(msg); for (const ws of uis) if (ws.readyState === 1) ws.send(s); };
  const state = () => ({
    type: 'state', protocol: PROTOCOL, sessionId, gameConnected: !!game, paused,
    game: gameInfo, lightingPreset: lastSample?.lightingPreset ?? null,
    buffer: buffer.stats(), pinsDir,
  });

  // ---- game socket -------------------------------------------------------------------
  const gameWss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1048576 });
  gameWss.on('connection', (ws) => {
    if (game) game.close(4000, 'replaced by a newer game connection');
    game = ws;
    paused = false;
    log('game connected');
    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      const rt = Date.now();
      switch (msg.type) {
        case 'hello':
          gameInfo = { map: msg.map ?? null, build: msg.build ?? null, engine: msg.engine ?? null, protocol: msg.protocol ?? null };
          broadcast(state());
          break;
        case 'sample':
          lastSample = msg;
          buffer.push({ ...msg, rt });
          break;
        case 'frame':
          lastFrame = { ...msg, rt };
          buffer.push(lastFrame);
          broadcast({ type: 'frame', t: msg.t, mime: msg.mime, data: msg.data });
          break;
        case 'paused':
          paused = !!msg.paused;
          broadcast(state());
          break;
        case 'pickResult': {
          const p = picks.get(msg.requestId);
          if (!p) break;
          p.result = msg;
          send(p.ui, { type: 'pickResult', requestId: msg.requestId, u: p.u, v: p.v, ...stripType(msg) });
          break;
        }
        case 'requestPin': {
          // The in-game console command `KH.Pin.Goto KH-PIN-101` lands here.
          const pin = isPinId(msg.id ?? '') ? store.get(msg.id) : null;
          if (pin) send(ws, restoreMessage(pin));
          else send(ws, { type: 'error', message: `no pin ${msg.id}` });
          break;
        }
      }
    });
    ws.on('close', () => {
      if (game !== ws) return;
      game = null;
      paused = false;
      log('game disconnected (buffer kept)');
      broadcast(state());
    });
    broadcast(state());
  });

  // ---- UI sockets --------------------------------------------------------------------
  const uiWss = new WebSocketServer({ noServer: true, maxPayload: 1048576 });
  uiWss.on('connection', (ws) => {
    uis.add(ws);
    send(ws, state());
    if (lastFrame) send(ws, { type: 'frame', t: lastFrame.t, mime: lastFrame.mime, data: lastFrame.data });
    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      if (msg.type === 'setPaused') send(game, { type: 'setPaused', paused: !!msg.paused });
      else if (msg.type === 'pick') {
        if (!game) return send(ws, { type: 'error', message: 'no game connected' });
        const requestId = ++pickSeq;
        picks.set(requestId, { ui: ws, u: Number(msg.u), v: Number(msg.v), result: null });
        if (picks.size > 50) picks.delete(picks.keys().next().value);
        send(game, { type: 'pick', requestId, u: Number(msg.u), v: Number(msg.v) });
      }
    });
    ws.on('close', () => uis.delete(ws));
  });

  // Live telemetry for the UI at 10 Hz (the game samples faster than a person can read).
  const telemetry = setInterval(() => {
    if (!uis.size || !lastSample) return;
    broadcast({ type: 'telemetry', sample: lastSample, buffer: buffer.stats() });
  }, 100);

  function restoreMessage(pin) {
    return { type: 'restore', pinId: pin.id, camera: pin.camera, player: pin.player, lightingPreset: pin.lightingPreset, target: pin.world.location };
  }

  // ---- HTTP --------------------------------------------------------------------------
  const sameOrigin = (req) => {
    const origin = req.headers.origin;
    if (!origin) return true; // CLI and curl send none
    try { const u = new URL(origin); return ['127.0.0.1', 'localhost'].includes(u.hostname) && u.host === req.headers.host; } catch { return false; }
  };

  const server = http.createServer(async (req, res) => {
    const json = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    const file = (p) => {
      if (!fs.existsSync(p) || !fs.statSync(p).isFile()) return json(404, { error: 'not found' });
      res.writeHead(200, { 'content-type': MIME[path.extname(p)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
      fs.createReadStream(p).pipe(res);
    };
    try {
      const url = new URL(req.url, 'http://localhost');
      const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
      if (req.method !== 'GET' && !sameOrigin(req)) return json(403, { error: 'cross-origin request refused' });

      if (parts[0] === 'api') {
        if (req.method === 'GET' && parts[1] === 'state') return json(200, state());
        if (parts[1] === 'pins' && parts.length === 2) {
          if (req.method === 'GET') return json(200, store.list());
          if (req.method === 'POST') {
            const body = await readJson(req);
            const pick = picks.get(Number(body.requestId));
            if (!pick?.result?.hit) return json(400, { error: 'pin needs a successful world pick first (pause, then click a surface)' });
            const pin = store.create({
              sessionId, game: gameInfo, pick: pick.result, screen: { u: pick.u, v: pick.v },
              comment: String(body.comment ?? '').slice(0, 4000), entries: buffer.snapshot(), pauseFrame: lastFrame,
            });
            log(`pin ${pin.id} at ${pin.world.location.map((n) => n.toFixed(1)).join(', ')}`);
            broadcast({ type: 'pinCreated', pin });
            return json(201, pin);
          }
        }
        if (parts[1] === 'pins' && parts[2]) {
          if (!isPinId(parts[2])) return json(400, { error: 'bad pin id' });
          const pin = store.get(parts[2]);
          if (!pin) return json(404, { error: `no pin ${parts[2]}` });
          const dir = store.pinDir(pin.id);
          if (req.method === 'GET' && parts.length === 3) return json(200, { ...pin, dir });
          if (req.method === 'PATCH' && parts.length === 3) {
            const updated = store.update(pin.id, await readJson(req));
            broadcast({ type: 'pinUpdated', pin: updated });
            return json(200, updated);
          }
          if (req.method === 'POST' && parts[3] === 'goto') {
            if (!game) return json(409, { error: 'no game connected' });
            send(game, restoreMessage(pin));
            return json(200, { ok: true });
          }
          if (req.method === 'GET' && parts[3] === 'frame' && pin.frame) return file(path.join(dir, pin.frame));
          if (req.method === 'GET' && parts[3] === 'replay') return file(path.join(dir, 'replay.jsonl'));
          if (req.method === 'GET' && parts[3] === 'frames') {
            const name = parts[4] ?? 'frames.json';
            if (!/^[\w.]+$/.test(name)) return json(400, { error: 'bad frame name' });
            return file(path.join(dir, 'frames', name));
          }
        }
        return json(404, { error: 'not found' });
      }

      if (req.method !== 'GET') return json(405, { error: 'method not allowed' });
      const rel = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
      const target = path.resolve(publicDir, rel);
      if (!target.startsWith(publicDir + path.sep)) return json(403, { error: 'forbidden' });
      return file(target);
    } catch (e) {
      json(e.statusCode ?? 500, { error: e.message });
    }
  });

  server.on('upgrade', (req, socket, head) => {
    const { pathname } = new URL(req.url, 'http://localhost');
    if (pathname === '/game') gameWss.handleUpgrade(req, socket, head, (ws) => gameWss.emit('connection', ws, req));
    else if (pathname === '/ui' && sameOrigin(req)) uiWss.handleUpgrade(req, socket, head, (ws) => uiWss.emit('connection', ws, req));
    else socket.destroy();
  });

  return {
    sessionId, store, buffer,
    listen: () => new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => {
        const actual = server.address().port;
        log(`session ${sessionId}`);
        log(`UI    http://127.0.0.1:${actual}`);
        log(`game  ws://127.0.0.1:${actual}/game`);
        log(`pins  ${pinsDir}`);
        resolve(actual);
      });
    }),
    close: () => new Promise((resolve) => {
      clearInterval(telemetry);
      for (const ws of [...uis, game]) ws?.terminate();
      server.close(() => resolve());
    }),
  };
}

function stripType({ type, ...rest }) { return rest; }

function readJson(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 1048576) reject(Object.assign(new Error('body too large'), { statusCode: 413 })); });
    req.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch { reject(Object.assign(new Error('invalid JSON'), { statusCode: 400 })); } });
    req.on('error', reject);
  });
}
