// The director server's event stream (/api/stream), and web/systems/director-client.mjs on top of it.
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../director-server.mjs';
import { createClient } from '../../web/systems/director-client.mjs';

const ROOT = process.env.KH_CONTENT_ROOT || undefined;
const tmpDirs = [];
const tmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-server-stream-'));
  tmpDirs.push(dir);
  return dir;
};
// Everything opened here is closed at the end even when a test fails half way, so the run never hangs.
const live = [];
after(async () => {
  for (const thing of live.reverse()) await thing.close();
  for (const dir of tmpDirs) fs.rmSync(dir, { recursive: true, force: true });
});

async function boot(options = {}) {
  const srv = await startServer({ port: 0, savesDir: tmp(), root: ROOT, ...options });
  live.push(srv);
  // Added onto the server object itself: copying it would freeze getters such as srv.streams.
  return Object.assign(srv, {
    async post(route, body = {}) {
      const res = await fetch(srv.url + route, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      return { status: res.status, json: await res.json() };
    },
    async get(route) {
      return (await fetch(srv.url + route)).json();
    },
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, { timeout = 3000, what = 'the condition' } = {}) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (check()) return;
    await sleep(10);
  }
  assert.fail(`timed out waiting for ${what}`);
}

// Reads /api/stream with fetch and parses it the way a browser's EventSource does.
function parseBlock(block) {
  const event = { event: 'message', data: [], id: null, comment: null };
  for (const line of block.split('\n')) {
    if (line.startsWith(':')) {
      event.comment = line.slice(1).trim();
      continue;
    }
    const at = line.indexOf(':');
    const key = at < 0 ? line : line.slice(0, at);
    const value = at < 0 ? '' : line.slice(at + 1).replace(/^ /, '');
    if (key === 'event') event.event = value;
    else if (key === 'data') event.data.push(value);
    else if (key === 'id') event.id = value;
    else if (key === 'retry') event.retry = Number(value);
  }
  return event;
}

function openStream(url) {
  const controller = new AbortController();
  const events = [];
  let headers = null;
  let ended = false;
  live.push({ close: () => controller.abort() });
  const done = (async () => {
    try {
      const res = await fetch(`${url}/api/stream`, { signal: controller.signal });
      headers = res.headers;
      const decoder = new TextDecoder();
      let buffer = '';
      for await (const chunk of res.body) {
        buffer += decoder.decode(chunk, { stream: true });
        let at;
        while ((at = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, at);
          buffer = buffer.slice(at + 2);
          const event = parseBlock(block);
          events.push({ ...event, json: event.data.length ? JSON.parse(event.data.join('\n')) : undefined });
        }
      }
    } catch (error) {
      if (error.name !== 'AbortError') throw error;
    } finally {
      ended = true;
    }
  })();
  return {
    events,
    get headers() { return headers; },
    get ended() { return ended; },
    named: (name) => events.filter((e) => e.event === name),
    close: () => controller.abort(),
    done,
  };
}

// A small EventSource for Node, enough for the client: named events, lastEventId, open, error, close.
class TestEventSource {
  static instances = [];

  constructor(url) {
    this.url = url;
    this.readyState = 0;
    this.lastEventId = '';
    this.listeners = {};
    this.controller = new AbortController();
    TestEventSource.instances.push(this);
    this.run();
  }

  addEventListener(type, fn) {
    (this.listeners[type] ??= []).push(fn);
  }

  dispatch(type, event) {
    for (const fn of this.listeners[type] ?? []) fn(event);
  }

  close() {
    this.readyState = 2;
    this.controller.abort();
  }

  fail() {
    if (this.readyState === 2) return;
    this.readyState = 2;
    this.dispatch('error', {});
  }

  async run() {
    try {
      const res = await fetch(this.url, { signal: this.controller.signal });
      if (!res.ok) return this.fail();
      this.readyState = 1;
      this.dispatch('open', {});
      const decoder = new TextDecoder();
      let buffer = '';
      for await (const chunk of res.body) {
        buffer += decoder.decode(chunk, { stream: true });
        let at;
        while ((at = buffer.indexOf('\n\n')) >= 0) {
          const event = parseBlock(buffer.slice(0, at));
          buffer = buffer.slice(at + 2);
          if (event.id !== null) this.lastEventId = event.id;
          if (event.data.length) this.dispatch(event.event, { data: event.data.join('\n'), lastEventId: this.lastEventId });
        }
      }
      this.fail();
    } catch {
      this.fail();
    }
  }
}

describe('/api/stream', () => {
  test('sends the view on connect, then outputs, ripple and view events for every change', async () => {
    const srv = await boot();
    const stream = openStream(srv.url);
    await until(() => stream.named('view').length === 1, { what: 'the first view event' });
    assert.match(stream.headers.get('content-type'), /^text\/event-stream/);
    assert.equal(stream.headers.get('cache-control'), 'no-store');
    assert.equal(stream.events[0].retry, 2000, 'a retry hint comes first');
    assert.equal(stream.named('view')[0].json, null, 'no game yet');
    assert.equal(srv.streams, 1);

    const cast = await srv.get('/api/cast');
    const playerId = cast.characters.find((c) => c.eligible).id;
    const game = await srv.post('/api/new-game', { playerId, seed: 5 });
    await until(() => stream.named('view').length === 2, { what: 'the view after new-game' });
    const outputs = stream.named('outputs');
    assert.equal(outputs.length, 1);
    assert.deepEqual(outputs[0].json, []);
    assert.equal(Number(outputs[0].id), game.json.rev);
    const view = stream.named('view')[1];
    assert.equal(Number(view.id), game.json.rev);
    assert.deepEqual(view.json, game.json.view);

    const day = await srv.post('/api/next-day');
    await until(() => stream.named('view').length === 3, { what: 'the view after next-day' });
    assert.deepEqual(stream.named('outputs')[1].json, day.json.outputs);
    assert.deepEqual(stream.named('view')[2].json, day.json.view);

    // A reaction whose rule always raises a ripple (no `when`), between nights.
    const rules = srv.director.engine.content.reactions.events;
    const type = Object.keys(rules).find((k) => rules[k].ripple && !rules[k].ripple.when);
    assert.ok(type, 'the content has a reaction that always raises a ripple');
    const reacted = await srv.post('/api/react', { event: { type } });
    assert.equal(reacted.status, 200);
    const rippleOutputs = reacted.json.outputs.filter((o) => o.type === 'ripple');
    assert.ok(rippleOutputs.length >= 1, 'the answer has the ripple output');
    await until(() => stream.named('view').length === 4, { what: 'the view after react' });
    const ripples = stream.named('ripple');
    assert.deepEqual(ripples.map((e) => e.json), rippleOutputs, 'one ripple event per ripple output');
    assert.ok(ripples.every((e) => Number(e.id) === reacted.json.rev));
    // Order within one change: outputs, then the ripples, then the view.
    const ofThisChange = stream.events.filter((e) => Number(e.id) === reacted.json.rev).map((e) => e.event);
    assert.deepEqual(ofThisChange, ['outputs', ...rippleOutputs.map(() => 'ripple'), 'view']);

    // A call that changes nothing sends nothing.
    const before = stream.events.length;
    await srv.post('/api/party/preview', { plan: { scenarioId: 'x', date: '2000-01-01' } });
    await srv.post('/api/choose', { optionId: 'x' });
    await sleep(50);
    assert.equal(stream.events.length, before);

    stream.close();
    await stream.done;
    await until(() => srv.streams === 0, { what: 'the server to drop the closed stream' });
    await srv.close();
  });

  test('sends a heartbeat comment, and close() ends open streams', async () => {
    const srv = await boot({ heartbeatMs: 40 });
    const a = openStream(srv.url);
    const b = openStream(srv.url);
    await until(() => a.events.some((e) => e.comment === 'heartbeat') && b.events.some((e) => e.comment === 'heartbeat'), { what: 'a heartbeat' });
    assert.equal(srv.streams, 2);
    await srv.close();
    await until(() => a.ended && b.ended, { what: 'the streams to end' });
  });

  test('a client that comes back gets the current view at once', async () => {
    const srv = await boot();
    const cast = await srv.get('/api/cast');
    const playerId = cast.characters.find((c) => c.eligible).id;
    const game = await srv.post('/api/new-game', { playerId, seed: 6 });
    const stream = openStream(srv.url);
    await until(() => stream.named('view').length === 1, { what: 'the first view' });
    assert.deepEqual(stream.named('view')[0].json, game.json.view);
    assert.equal(Number(stream.named('view')[0].id), game.json.rev);
    stream.close();
    await srv.close();
  });
});

describe('web/systems/director-client.mjs', () => {
  const clientFor = (srv, options = {}) => {
    const client = createClient({ baseUrl: srv.url, EventSource: TestEventSource, reconnectMs: 30, ...options });
    live.push(client);
    return client;
  };

  test('init, calls, subscribe, and errors with .code', async () => {
    const srv = await boot();
    const client = clientFor(srv);
    assert.equal(await client.init(), client);
    assert.equal(client.started, false);
    assert.equal(client.view, null);
    assert.ok(client.cast.characters.length > 0);
    const playerId = client.cast.characters.find((c) => c.eligible).id;
    await until(() => client.connected, { what: 'the stream to open' });

    const heard = [];
    const off = client.subscribe((view, outputs) => heard.push({ view, outputs, rev: client.rev }));
    const game = await client.newGame({ playerId, seed: 5 });
    assert.equal(client.started, true);
    assert.deepEqual(client.view, game.view);
    assert.equal(client.view.player.id, playerId);

    const day = await client.nextDay();
    assert.ok(day.outputs.length > 0);
    assert.deepEqual(client.view, day.view);
    await sleep(60); // let the stream's copy of the same changes arrive
    assert.equal(heard.length, 2, 'each change is heard once, from whichever source came first');
    assert.deepEqual(heard[1].outputs, day.outputs);
    assert.ok(heard[0].rev < heard[1].rev);

    await assert.rejects(client.advance(), (error) => error.code === 'no_scenario' && error.status === 409);
    await assert.rejects(client.start('no_such_night'), (error) => error.code === 'unknown_scenario' && error.status === 400);
    await assert.rejects(client.jump('nope'), { code: 'bad_date' });
    const forecast = await client.party.preview({ scenarioId: (await client.scenarios()).scenarios.find((s) => s.hosted).id, date: client.view.date.iso });
    assert.ok(forecast.forecast);
    assert.equal(heard.length, 2, 'refused calls and previews change nothing');

    off();
    await client.passTime();
    await sleep(40);
    assert.equal(heard.length, 2, 'unsubscribed');
    client.close();
    await srv.close();
  });

  test('changes made by someone else arrive through the stream, in order, never backwards', async () => {
    const srv = await boot();
    const client = clientFor(srv);
    await client.init();
    await until(() => client.connected, { what: 'the stream to open' });
    const playerId = client.cast.characters.find((c) => c.eligible).id;
    await client.newGame({ playerId, seed: 9 });

    const revs = [];
    client.subscribe(() => revs.push(client.rev));
    // The "game" changes the save behind the client's back while the client makes its own calls.
    const outside = [srv.post('/api/pass-time'), srv.post('/api/pass-time')];
    const own = [client.passTime(), client.passTime(), client.passTime()];
    await Promise.all([...outside, ...own]);
    const server = await srv.get('/api/state');
    await until(() => client.rev === server.rev, { what: 'the client to catch up' });
    assert.deepEqual(client.view, server.view);
    assert.equal(revs.length, 5, 'five changes, five notices');
    assert.deepEqual(revs, [...revs].sort((a, b) => a - b));
    assert.equal(new Set(revs).size, revs.length);
    client.close();
    await srv.close();
  });

  test('calls go out one at a time, in order', async () => {
    const srv = await boot();
    let inFlight = 0;
    let most = 0;
    const order = [];
    const countingFetch = async (url, init) => {
      inFlight++;
      most = Math.max(most, inFlight);
      order.push(new URL(url).pathname);
      try {
        await sleep(5);
        return await fetch(url, init);
      } finally {
        inFlight--;
      }
    };
    const client = clientFor(srv, { fetch: countingFetch });
    await client.init();
    const playerId = client.cast.characters.find((c) => c.eligible).id;
    most = 0;
    order.length = 0;
    const calls = [client.newGame({ playerId, seed: 1 }), client.passTime(), client.advance().catch((e) => e.code), client.passTime(), client.undo()];
    const results = await Promise.all(calls);
    assert.equal(most, 1, 'never two at once');
    assert.deepEqual(order, ['/api/new-game', '/api/pass-time', '/api/advance', '/api/pass-time', '/api/undo']);
    assert.equal(results[2], 'no_scenario', 'a failed call does not stop the ones after it');
    client.close();
    await srv.close();
  });

  test('reconnects after the server restarts and keeps moving forward', async () => {
    const savesDir = tmp();
    const first = await boot({ savesDir });
    const port = first.port;
    const client = clientFor(first);
    await client.init();
    await until(() => client.connected, { what: 'the stream to open' });
    const playerId = client.cast.characters.find((c) => c.eligible).id;
    await client.newGame({ playerId, seed: 12 });
    const revBefore = client.rev;
    await first.close();
    await until(() => !client.connected, { what: 'the client to notice' });

    const second = await boot({ savesDir, port });
    await until(() => client.connected, { what: 'the client to reconnect', timeout: 5000 });
    await second.post('/api/next-day');
    const server = await second.get('/api/state');
    await until(() => client.rev === server.rev, { what: 'the change made after the restart' });
    assert.ok(client.rev > revBefore);
    assert.deepEqual(client.view, server.view);
    client.close();
    await second.close();
  });

  test('a server that is not there rejects with code "network"', async () => {
    const client = createClient({ baseUrl: 'http://127.0.0.1:9', EventSource: TestEventSource });
    await assert.rejects(client.init(), { code: 'network' });
    client.close();
  });
});
