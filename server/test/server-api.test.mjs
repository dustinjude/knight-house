// The director server's HTTP API, against a real server on port 0 and the content under
// KH_CONTENT_ROOT (default: the repo root).
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../director-server.mjs';
import { createDirector } from '../director-core.mjs';
import { REPO_ROOT, loadAll } from '../content-loader.mjs';

const ROOT = process.env.KH_CONTENT_ROOT || undefined;
const tmpDirs = [];
const tmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-server-api-'));
  tmpDirs.push(dir);
  return dir;
};
after(() => {
  for (const dir of tmpDirs) fs.rmSync(dir, { recursive: true, force: true });
});

async function boot(options = {}) {
  const srv = await startServer({ port: 0, savesDir: tmp(), root: ROOT, ...options });
  const call = async (method, route, body, headers = {}) => {
    const init = { method, headers: { ...headers } };
    if (body !== undefined) {
      init.body = typeof body === 'string' ? body : JSON.stringify(body);
      init.headers = { 'content-type': 'application/json', ...headers };
    }
    const res = await fetch(srv.url + route, init);
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, json, text, headers: res.headers };
  };
  return { ...srv, call, get: (route) => call('GET', route), post: (route, body = {}) => call('POST', route, body) };
}

// The same director in this process, to check what the server did against what the engine does.
async function localDirector() {
  const { cast, content } = await loadAll(ROOT ?? REPO_ROOT);
  return createDirector({ cast, content });
}

function assertMutationAnswer(res, label) {
  assert.equal(res.status, 200, `${label}: ${res.text}`);
  assert.ok(Array.isArray(res.json.outputs), `${label}: outputs is an array`);
  assert.ok(res.json.view && typeof res.json.view === 'object', `${label}: view is an object`);
  assert.equal(typeof res.json.rev, 'number', `${label}: rev is a number`);
  for (const key of ['player', 'date', 'world', 'cast', 'scenario', 'tonight', 'threads', 'feed', 'party', 'couples', 'rumors', 'lastNight', 'calendar', 'log']) {
    assert.ok(Object.hasOwn(res.json.view, key), `${label}: view.${key}`);
  }
  return res.json;
}

function assertError(res, status, code) {
  assert.equal(res.status, status, `expected ${status} ${code}, got ${res.status} ${res.text}`);
  assert.equal(res.json?.error?.code, code, res.text);
  assert.equal(typeof res.json.error.message, 'string');
  assert.doesNotMatch(res.text, /\n\s+at\s|node:internal|\.mjs:\d+/, 'no stack trace in an error answer');
}

const nextIso = (iso, days = 1) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);

// Plays the running night to its end, choosing the first option each time. Returns the last answer.
async function playOut(srv, { onStep } = {}) {
  let answer = null;
  for (let i = 0; i < 400; i++) {
    const view = answer?.view ?? (await srv.get('/api/state')).json.view;
    if (!view.scenario) return answer;
    await onStep?.(view);
    const res = view.scenario.choice
      ? await srv.post('/api/choose', { optionId: view.scenario.choice.options[0].id })
      : await srv.post('/api/advance');
    answer = assertMutationAnswer(res, 'play out');
  }
  throw new Error('the night did not end in 400 calls');
}

async function toNextNight(srv) {
  for (let i = 0; i < 40; i++) {
    const { view } = (await srv.get('/api/state')).json;
    if (view.tonight.length) return view.tonight[0];
    assertMutationAnswer(await srv.post('/api/next-day'), 'next-day');
  }
  throw new Error('no night out in 40 days');
}

describe('every route, in the order a player would use them', () => {
  let srv;
  let player;
  let hosted;
  before(async () => {
    srv = await boot();
  });
  after(() => srv.close());

  test('GET /api/health', async () => {
    const res = await srv.get('/api/health');
    assert.equal(res.status, 200);
    assert.deepEqual(res.json, { ok: true });
    assert.match(res.headers.get('content-type'), /^application\/json/);
    assert.equal(res.headers.get('cache-control'), 'no-store');
  });

  test('GET /api/cast', async () => {
    const res = await srv.get('/api/cast');
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.json.characters) && res.json.characters.length > 0);
    for (const c of res.json.characters) {
      assert.deepEqual(Object.keys(c).sort(), ['displayName', 'eligible', 'group', 'id', 'isPet', 'isResident', 'name'].sort());
      assert.equal(typeof c.eligible, 'boolean');
    }
    assert.ok(Object.hasOwn(res.json, 'playerSelection'));
    player = res.json.characters.find((c) => c.eligible);
    assert.ok(player, 'someone is eligible');
    assert.equal(res.json.characters.find((c) => c.isPet)?.eligible ?? false, false, 'the pet is never playable');
  });

  test('GET /api/state before a game', async () => {
    const res = await srv.get('/api/state');
    assert.equal(res.status, 200);
    assert.equal(res.json.started, false);
    assert.equal(res.json.view, null);
    assert.equal(typeof res.json.rev, 'number');
  });

  test('GET /api/scenarios and /api/dev/systems', async () => {
    const scenarios = await srv.get('/api/scenarios');
    assert.equal(scenarios.status, 200);
    assert.ok(scenarios.json.scenarios.length > 0);
    hosted = scenarios.json.scenarios.find((s) => s.hosted);
    assert.ok(hosted, 'a hosted night exists');
    const systems = await srv.get('/api/dev/systems');
    assert.equal(systems.status, 200);
    assert.ok(systems.json.modules.includes('director-client'));
    assert.ok(!systems.json.modules.some((m) => m.endsWith('.test')));
  });

  test('POST /api/new-game', async () => {
    const res = await srv.post('/api/new-game', { playerId: player.id, seed: 11 });
    const answer = assertMutationAnswer(res, 'new-game');
    assert.deepEqual(answer.outputs, []);
    assert.equal(answer.view.player.id, player.id);
    assert.equal(answer.seed, 11);
    const state = await srv.get('/api/state');
    assert.equal(state.json.started, true);
    assert.equal(state.json.rev, answer.rev);
    assert.deepEqual(state.json.view, answer.view);
  });

  test('POST /api/new-game picks a seed when none is given', async () => {
    const a = assertMutationAnswer(await srv.post('/api/new-game', { playerId: player.id }), 'new-game');
    assert.ok(Number.isInteger(a.seed));
    assertMutationAnswer(await srv.post('/api/new-game', { playerId: player.id, seed: 11 }), 'new-game');
  });

  test('POST /api/chat/send (free text) and /api/chat/read', async () => {
    const { view } = (await srv.get('/api/state')).json;
    const thread = view.threads.find((t) => t.kind === 'group') ?? view.threads[0];
    const sent = assertMutationAnswer(await srv.post('/api/chat/send', { threadId: thread.id, text: 'anyone up for tacos?' }), 'chat/send');
    const mine = sent.outputs.find((o) => o.type === 'chat' && o.message.from === player.id);
    assert.equal(mine?.message.text, 'anyone up for tacos?');
    const read = assertMutationAnswer(await srv.post('/api/chat/read', { threadId: thread.id }), 'chat/read');
    assert.equal(read.view.threads.find((t) => t.id === thread.id).unread, 0);
  });

  test('POST /api/pass-time, /api/jump, /api/next-day', async () => {
    const before = (await srv.get('/api/state')).json.view;
    const passed = assertMutationAnswer(await srv.post('/api/pass-time'), 'pass-time');
    assert.notEqual(passed.view.date.minutes, before.date.minutes);
    const target = nextIso(before.date.iso, 2);
    const jumped = assertMutationAnswer(await srv.post('/api/jump', { date: target }), 'jump');
    assert.equal(jumped.view.date.iso, target);
    const next = assertMutationAnswer(await srv.post('/api/next-day'), 'next-day');
    assert.equal(next.view.date.iso, nextIso(target));
  });

  test('POST /api/party/preview does not change anything', async () => {
    const before = await srv.get('/api/state');
    const { view } = before.json;
    const invited = view.cast.filter((c) => !c.isPet && !c.isPlayer).slice(0, 8).map((c) => c.id);
    const res = await srv.post('/api/party/preview', { plan: { scenarioId: hosted.id, date: view.date.iso, invited } });
    assert.equal(res.status, 200, res.text);
    for (const key of ['expected', 'yes', 'maybe', 'no', 'vibe', 'dramaRisk', 'heatRisk', 'conflicts', 'ownerMood', 'notes']) assert.ok(Object.hasOwn(res.json.forecast, key), key);
    const afterState = await srv.get('/api/state');
    assert.equal(afterState.json.rev, before.json.rev);
    assert.deepEqual(afterState.json.view, view);
  });

  test('POST /api/party/send, /api/party/cancel, /api/party/start', async () => {
    const { view } = (await srv.get('/api/state')).json;
    const invited = view.cast.filter((c) => !c.isPet && !c.isPlayer).slice(0, 10).map((c) => c.id);
    const plan = { scenarioId: hosted.id, date: view.date.iso, invited, openness: 'plus_ones', extras: ['dj'], supplies: 'chip_in', neighborsWarned: true };
    const sent = assertMutationAnswer(await srv.post('/api/party/send', { plan }), 'party/send');
    assert.ok(sent.view.party, 'the plan is in the view');
    const cancelled = assertMutationAnswer(await srv.post('/api/party/cancel'), 'party/cancel');
    assert.equal(cancelled.view.party, null);
    const again = assertMutationAnswer(await srv.post('/api/party/send', { plan }), 'party/send');
    if (again.view.party.status === 'refused') {
      assertError(await srv.post('/api/party/start'), 409, 'party_refused');
      return;
    }
    const started = assertMutationAnswer(await srv.post('/api/party/start'), 'party/start');
    assert.equal(started.view.scenario?.id, hosted.id);
    assert.ok(started.outputs.some((o) => o.type === 'scenario' && o.event === 'start'));
  });

  test('during a night: /api/advance, /api/choose, /api/minigame, /api/react, /api/end', async () => {
    let view = (await srv.get('/api/state')).json.view;
    if (!view.scenario) {
      const offer = await toNextNight(srv);
      view = assertMutationAnswer(await srv.post('/api/start', { scenarioId: offer.scenarioId }), 'start').view;
    }
    let chose = false;
    for (let i = 0; i < 60 && !chose; i++) {
      if (view.scenario.choice) {
        const res = assertMutationAnswer(await srv.post('/api/choose', { optionId: view.scenario.choice.options[0].id }), 'choose');
        assert.equal(res.view.scenario?.choice ?? null, null);
        chose = true;
        view = res.view;
      } else {
        view = assertMutationAnswer(await srv.post('/api/advance'), 'advance').view;
      }
      assert.ok(view.scenario, 'the night is still running');
    }
    assert.ok(chose, 'a choice came up');

    const mini = assertMutationAnswer(await srv.post('/api/minigame', { event: { game: 'dj_booth', type: 'moment', kind: 'peak' } }), 'minigame');
    assert.ok(mini.outputs.some((o) => o.type === 'world'));

    const target = view.scenario.present.find((id) => id !== view.player.id && !view.cast.find((c) => c.id === id)?.isPet);
    const reacted = assertMutationAnswer(await srv.post('/api/react', { event: { type: 'compliment', targetId: target } }), 'react');
    assert.ok(reacted.reaction && typeof reacted.reaction === 'object');
    assert.equal(reacted.reaction.speakerId, target);

    const ended = assertMutationAnswer(await srv.post('/api/end'), 'end');
    assert.equal(ended.view.scenario, null);
    assert.ok(ended.view.lastNight);
    assert.ok(ended.outputs.some((o) => o.type === 'scenario' && o.event === 'end'));
  });

  test('POST /api/feed/like, /api/feed/comment, /api/feed/post-moment, /api/start', async () => {
    // Play whole nights (through /api/start) until someone else has posted and a moment is waiting:
    // one or two nights.
    let view = (await srv.get('/api/state')).json.view;
    for (let night = 0; night < 16; night++) {
      const offer = await toNextNight(srv);
      const started = assertMutationAnswer(await srv.post('/api/start', { scenarioId: offer.scenarioId }), 'start');
      assert.equal(started.view.scenario.id, offer.scenarioId);
      await playOut(srv);
      view = (await srv.get('/api/state')).json.view;
      if (view.feed.moments.length && view.feed.posts.some((p) => p.from !== view.player.id)) break;
    }
    const post = view.feed.posts.find((p) => p.from !== view.player.id);
    assert.ok(post, 'someone posted');
    const liked = assertMutationAnswer(await srv.post('/api/feed/like', { itemId: post.id }), 'feed/like');
    assert.equal(liked.view.feed.posts.find((p) => p.id === post.id).liked, true);
    assert.ok(liked.outputs.some((o) => o.type === 'feed_update' && o.itemId === post.id));
    const quick = view.feed.quickComments[0];
    const commented = assertMutationAnswer(await srv.post('/api/feed/comment', { itemId: post.id, quickId: quick.id }), 'feed/comment');
    assert.ok(commented.view.feed.posts.find((p) => p.id === post.id).comments.some((c) => c.from === view.player.id));
    const typed = assertMutationAnswer(await srv.post('/api/feed/comment', { itemId: post.id, text: 'iconic' }), 'feed/comment text');
    assert.ok(typed.view.feed.posts.find((p) => p.id === post.id).comments.some((c) => c.text === 'iconic'));

    const moment = view.feed.moments[0];
    assert.ok(moment, 'a moment turned up to post');
    const posted = assertMutationAnswer(await srv.post('/api/feed/post-moment', { momentId: moment.id, kind: 'post' }), 'feed/post-moment');
    assert.ok(!posted.view.feed.moments.some((m) => m.id === moment.id));
    assert.ok(posted.outputs.some((o) => o.type === 'feed' && o.item.from === view.player.id));

    const tinypng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const snapped = assertMutationAnswer(await srv.post('/api/feed/snap', { caption: '3D snap test', kind: 'post', photo: tinypng, with: [post.from] }), 'feed/snap');
    assert.equal(snapped.view.feed.posts[0]?.photo, tinypng);
    assertError(await srv.post('/api/feed/snap', { caption: 'bad', photo: 'http://evil.example/x.png' }), 400, 'bad_photo');
  });

  test('POST /api/chat/send with a quick reply', async () => {
    const { view } = (await srv.get('/api/state')).json;
    const thread = view.threads.find((t) => t.messages.some((m) => m.replies?.length && !m.answered));
    if (!thread) return; // nothing is asking right now; the free-text case above covers the route
    const message = [...thread.messages].reverse().find((m) => m.replies?.length && !m.answered);
    const res = await srv.post('/api/chat/send', { threadId: thread.id, messageId: message.id, replyId: message.replies[0].id });
    if (res.status === 400 && res.json.error.code === 'unknown_rumor') return; // a gossip question whose rumour has gone
    const answer = assertMutationAnswer(res, 'chat/send reply');
    const after = answer.view.threads.find((t) => t.id === thread.id).messages.find((m) => m.id === message.id);
    assert.equal(after?.answered ?? message.replies[0].id, message.replies[0].id);
  });

  test('POST /api/undo steps back one call', async () => {
    const before = (await srv.get('/api/state')).json;
    assertMutationAnswer(await srv.post('/api/pass-time'), 'pass-time');
    const undone = assertMutationAnswer(await srv.post('/api/undo'), 'undo');
    assert.deepEqual(undone.view, before.view);
    assert.ok(undone.rev > before.rev, 'an undo is a new revision, not an old one');
    assert.deepEqual(undone.outputs, []);
  });

  test('GET /api/saves, POST /api/save, POST /api/load', async () => {
    const saved = await srv.post('/api/save', { slot: 'slot-1' });
    assert.equal(saved.status, 200, saved.text);
    assert.deepEqual(saved.json.outputs, []);
    assert.ok(saved.json.saves.some((s) => s.slot === 'slot-1'));
    const kept = saved.json.view;
    assertMutationAnswer(await srv.post('/api/next-day'), 'next-day');
    const list = await srv.get('/api/saves');
    assert.equal(list.status, 200);
    const names = list.json.saves.map((s) => s.slot);
    assert.ok(names.includes('slot-1') && names.includes('auto'));
    const entry = list.json.saves.find((s) => s.slot === 'slot-1');
    assert.equal(entry.summary.playerId, player.id);
    assert.equal(typeof entry.updatedAt, 'string');
    const loaded = assertMutationAnswer(await srv.post('/api/load', { slot: 'slot-1' }), 'load');
    assert.deepEqual(loaded.view, kept);
    const back = assertMutationAnswer(await srv.post('/api/undo'), 'undo after load');
    assert.notDeepEqual(back.view.date, kept.date, 'undo takes the load back');
  });
});

describe('error answers', () => {
  let srv;
  before(async () => {
    srv = await boot();
  });
  after(() => srv.close());

  test('a call before any game is 409 not_started', async () => {
    for (const route of ['/api/advance', '/api/choose', '/api/start', '/api/pass-time', '/api/next-day', '/api/end', '/api/party/preview', '/api/save', '/api/react', '/api/chat/send']) {
      assertError(await srv.post(route, {}), 409, 'not_started');
    }
    assertError(await srv.post('/api/undo'), 409, 'nothing_to_undo');
  });

  test('bad JSON, a body that is not an object, the wrong content type', async () => {
    assertError(await srv.post('/api/new-game', '{"playerId": '), 400, 'bad_json');
    assertError(await srv.post('/api/new-game', '[1, 2]'), 400, 'bad_request');
    assertError(await srv.post('/api/new-game', 'null'), 400, 'bad_request');
    assertError(await srv.call('POST', '/api/new-game', 'playerId=x', { 'content-type': 'application/x-www-form-urlencoded' }), 400, 'bad_content_type');
    assertError(await srv.call('POST', '/api/new-game', '{}', { 'content-type': 'text/plain' }), 400, 'bad_content_type');
  });

  test('an unknown route is 404, the wrong method 405', async () => {
    assertError(await srv.get('/api/nope'), 404, 'not_found');
    assertError(await srv.post('/api/nope'), 404, 'not_found');
    assertError(await srv.get('/api/health/'), 404, 'not_found');
    const wrong = await srv.get('/api/advance');
    assertError(wrong, 405, 'method_not_allowed');
    assert.equal(wrong.headers.get('allow'), 'POST');
    const wrong2 = await srv.post('/api/state');
    assertError(wrong2, 405, 'method_not_allowed');
    assert.equal(wrong2.headers.get('allow'), 'GET');
    assertError(await srv.call('DELETE', '/api/saves'), 405, 'method_not_allowed');
  });

  test('a body over 256 kB is refused', async () => {
    const big = JSON.stringify({ playerId: 'x', pad: 'x'.repeat(300 * 1024) });
    assertError(await srv.post('/api/new-game', big), 400, 'body_too_large');
    const health = await srv.get('/api/health');
    assert.equal(health.status, 200, 'the server is still fine');
  });

  test('unknown ids and missing fields', async () => {
    assertError(await srv.post('/api/new-game', { playerId: 'nobody_at_all' }), 400, 'bad_player');
    assertError(await srv.post('/api/new-game', { playerId: 7 }), 400, 'bad_request');
    assertError(await srv.post('/api/new-game', { seed: { x: 1 } }), 400, 'bad_request');
    const cast = (await srv.get('/api/cast')).json;
    const player = cast.characters.find((c) => c.eligible);
    const pet = cast.characters.find((c) => c.isPet);
    if (pet) assertError(await srv.post('/api/new-game', { playerId: pet.id }), 400, 'bad_player');
    const game = assertMutationAnswer(await srv.post('/api/new-game', { playerId: player.id, seed: 3 }), 'new-game');
    const rev = game.rev;

    assertError(await srv.post('/api/start', { scenarioId: 'no_such_night' }), 400, 'unknown_scenario');
    assertError(await srv.post('/api/start', {}), 400, 'bad_request');
    assertError(await srv.post('/api/start', { scenarioId: 5 }), 400, 'bad_request');
    assertError(await srv.post('/api/advance'), 409, 'no_scenario');
    assertError(await srv.post('/api/choose', { optionId: 'x' }), 409, 'no_choice');
    assertError(await srv.post('/api/chat/send', { threadId: 'no_such_thread', text: 'hi' }), 400, 'unknown_thread');
    assertError(await srv.post('/api/chat/send', { threadId: game.view.threads[0].id, replyId: 'nope' }), 400, 'unknown_message');
    assertError(await srv.post('/api/chat/read', {}), 400, 'bad_request');
    assertError(await srv.post('/api/feed/like', { itemId: 'no_such_item' }), 400, 'unknown_item');
    assertError(await srv.post('/api/feed/comment', { itemId: 'no_such_item', quickId: 'hype' }), 400, 'unknown_item');
    assertError(await srv.post('/api/feed/post-moment', { momentId: 'no_such_moment' }), 400, 'unknown_moment');
    assertError(await srv.post('/api/react', { event: { type: 'no_such_event' } }), 400, 'unknown_event');
    assertError(await srv.post('/api/react', { event: { type: 'compliment', targetId: 'nobody_at_all' } }), 400, 'unknown_character');
    assertError(await srv.post('/api/minigame', { event: { game: 'darts', type: 'result' } }), 400, 'unknown_event');
    assertError(await srv.post('/api/jump', { date: 'someday' }), 400, 'bad_date');
    assertError(await srv.post('/api/party/preview', { plan: 'big one' }), 400, 'bad_plan');
    assertError(await srv.post('/api/party/send', { plan: { scenarioId: 'no_such_night', date: game.view.date.iso } }), 400, 'unknown_scenario');
    assertError(await srv.post('/api/party/cancel'), 409, 'no_party');
    assertError(await srv.post('/api/party/start'), 409, 'no_party');
    assertError(await srv.post('/api/load', { slot: 'never-saved' }), 400, 'unknown_slot');
    assertError(await srv.post('/api/load', { slot: '../../etc' }), 400, 'bad_slot');
    assertError(await srv.post('/api/save', { slot: '' }), 400, 'bad_slot');

    // None of that changed the save.
    const state = await srv.get('/api/state');
    assert.equal(state.json.rev, rev);
    assert.deepEqual(state.json.view, game.view);
  });

  test('starting a night while one is running is 409 scenario_running', async () => {
    let view = (await srv.get('/api/state')).json.view;
    for (let i = 0; i < 40 && !view.tonight.length; i++) view = assertMutationAnswer(await srv.post('/api/next-day'), 'next-day').view;
    const offer = view.tonight[0];
    assertMutationAnswer(await srv.post('/api/start', { scenarioId: offer.scenarioId }), 'start');
    assertError(await srv.post('/api/start', { scenarioId: offer.scenarioId }), 409, 'scenario_running');
  });

  test('requests that name another host or come from another origin are refused', async () => {
    // fetch will not send a made-up Host header, so this one goes out by hand.
    const port = new URL(srv.url).port;
    const rebound = await new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, path: '/api/health', headers: { host: `attacker.example:${port}` } }, (res) => {
        let text = '';
        res.on('data', (chunk) => { text += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, text, json: JSON.parse(text) }));
      });
      req.on('error', reject);
      req.end();
    });
    assertError(rebound, 403, 'forbidden_host');
    assertError(await srv.call('POST', '/api/advance', '{}', { 'content-type': 'application/json', origin: 'http://attacker.example' }), 403, 'forbidden_origin');
    const same = await srv.call('GET', '/api/health', undefined, { origin: srv.url });
    assert.equal(same.status, 200);
  });
});

describe('a whole night through HTTP', () => {
  let srv;
  before(async () => {
    srv = await boot();
  });
  after(() => srv.close());

  test('plays out exactly as the engine does in process', async () => {
    const director = await localDirector();
    const playerId = director.engine.cast.eligiblePlayerIds()[0];
    const seed = 2024;
    const local = director.newGame({ playerId, seed });

    assertMutationAnswer(await srv.post('/api/new-game', { playerId, seed }), 'new-game');
    let days = 0;
    while (!director.tonight(local).length) {
      director.nextDay(local);
      assertMutationAnswer(await srv.post('/api/next-day'), 'next-day');
      assert.ok(++days < 40, 'a night out within 40 days');
    }
    const offer = director.tonight(local)[0];
    const startOutputs = director.startScenario(local, offer.scenarioId);
    const started = assertMutationAnswer(await srv.post('/api/start', { scenarioId: offer.scenarioId }), 'start');
    assert.deepEqual(started.outputs, startOutputs);

    let calls = 0;
    let lastRev = started.rev;
    const seen = new Set();
    while (local.scenario) {
      const choice = local.scenario.choice;
      const expected = choice ? director.choose(local, choice.options[0].id) : director.advance(local);
      const res = choice ? await srv.post('/api/choose', { optionId: choice.options[0].id }) : await srv.post('/api/advance');
      const answer = assertMutationAnswer(res, `call ${calls}`);
      assert.deepEqual(answer.outputs, expected, `call ${calls}: the same outputs`);
      assert.ok(answer.rev > lastRev, 'revisions only grow');
      lastRev = answer.rev;
      for (const o of answer.outputs) seen.add(o.type);
      assert.ok(++calls < 400, 'the night ends');
    }
    const final = (await srv.get('/api/state')).json.view;
    assert.equal(final.scenario, null);
    assert.ok(final.lastNight, 'the night is summed up');
    assert.deepEqual(final, director.view(local));
    for (const type of ['narration', 'chat', 'scenario']) assert.ok(seen.has(type), `a night has ${type} outputs`);
  });
});

describe('concurrency', () => {
  let srv;
  before(async () => {
    srv = await boot();
  });
  after(() => srv.close());

  test('calls fired at once are applied one at a time and none is lost', async () => {
    const director = await localDirector();
    const playerId = director.engine.cast.eligiblePlayerIds()[0];
    const seed = 99;
    const local = director.newGame({ playerId, seed });
    assertMutationAnswer(await srv.post('/api/new-game', { playerId, seed }), 'new-game');
    while (!director.tonight(local).length) {
      director.nextDay(local);
      assertMutationAnswer(await srv.post('/api/next-day'), 'next-day');
    }
    const scenarioId = director.tonight(local)[0].scenarioId;
    director.startScenario(local, scenarioId);
    const start = assertMutationAnswer(await srv.post('/api/start', { scenarioId }), 'start');

    const N = 8;
    const answers = await Promise.all(Array.from({ length: N }, () => srv.post('/api/advance')));
    const revs = answers.map((res) => assertMutationAnswer(res, 'advance').rev).sort((a, b) => a - b);
    assert.deepEqual(revs, Array.from({ length: N }, (_, i) => start.rev + 1 + i), 'one revision each, no gaps, no repeats');
    for (let i = 0; i < N; i++) director.advance(local);
    const after = (await srv.get('/api/state')).json;
    assert.equal(after.rev, start.rev + N);
    assert.deepEqual(after.view, director.view(local), 'the same save as eight advances in a row');

    // A mixed burst: reads and writes interleaved still land in one order.
    const burst = await Promise.all([
      srv.post('/api/advance'), srv.get('/api/state'), srv.post('/api/advance'), srv.get('/api/saves'), srv.post('/api/advance'),
    ]);
    for (const res of burst) assert.equal(res.status, 200, res.text);
    director.advance(local);
    director.advance(local);
    director.advance(local);
    assert.deepEqual((await srv.get('/api/state')).json.view, director.view(local));

    // Undo walks back through all of them.
    for (let i = 0; i < N + 3; i++) assertMutationAnswer(await srv.post('/api/undo'), 'undo');
    assert.deepEqual((await srv.get('/api/state')).json.view, start.view);
  });

  test('two new games at once leave one whole game, not a mix', async () => {
    const cast = (await srv.get('/api/cast')).json.characters.filter((c) => c.eligible);
    const [a, b] = [cast[0], cast[1] ?? cast[0]];
    const results = await Promise.all([
      srv.post('/api/new-game', { playerId: a.id, seed: 1 }),
      srv.post('/api/new-game', { playerId: b.id, seed: 2 }),
    ]);
    for (const res of results) assertMutationAnswer(res, 'new-game');
    const last = results.map((r) => r.json).sort((x, y) => y.rev - x.rev)[0];
    const state = (await srv.get('/api/state')).json;
    assert.deepEqual(state.view, last.view);
  });
});

describe('react through HTTP', () => {
  let srv;
  before(async () => {
    srv = await boot();
  });
  after(() => srv.close());

  test('answers the Reaction and the outputs, and leaves the save as director.react does', async () => {
    const director = await localDirector();
    const playerId = director.engine.cast.eligiblePlayerIds()[0];
    const local = director.newGame({ playerId, seed: 5 });
    assertMutationAnswer(await srv.post('/api/new-game', { playerId, seed: 5 }), 'new-game');
    const reactions = director.engine.content.reactions.events;
    const type = Object.keys(reactions).find((k) => reactions[k].ripple && !reactions[k].ripple.when) ?? 'compliment';
    const expected = director.react(local, { type });
    const res = assertMutationAnswer(await srv.post('/api/react', { event: { type } }), 'react');
    assert.deepEqual(res.reaction, expected);
    assert.deepEqual(res.view, director.view(local));
    if (expected.rippleEvent) {
      assert.ok(res.outputs.some((o) => o.type === 'ripple' && o.tag === expected.rippleEvent), 'the ripple is in the outputs');
    }
  });
});
