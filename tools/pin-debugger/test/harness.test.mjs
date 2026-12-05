import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { RingBuffer } from '../src/ring-buffer.mjs';
import { PinStore } from '../src/pin-store.mjs';
import { createHarness } from '../src/server.mjs';
import { startMockGame } from '../src/mock-game.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'khpin-'));

test('ring buffer keeps only the window before the newest entry', () => {
  const b = new RingBuffer(30000);
  for (let rt = 0; rt <= 45000; rt += 1000) b.push({ type: 'sample', rt });
  const items = b.snapshot();
  assert.equal(items[0].rt, 15000);
  assert.equal(items.at(-1).rt, 45000);
  assert.equal(b.stats().seconds, 30);
  // No new entries (game paused) -> nothing is evicted, however long we wait.
  assert.equal(b.snapshot().length, 31);
});

test('pin ids start at KH-PIN-101 and never collide', () => {
  const store = new PinStore(tmp());
  const make = () => store.create({ sessionId: 's', game: null, pick: { location: [1, 2, 3] }, screen: { u: 0.5, v: 0.5 }, comment: '', entries: [] });
  assert.equal(make().id, 'KH-PIN-101');
  assert.equal(make().id, 'KH-PIN-102');
  fs.rmSync(store.pinDir('KH-PIN-101'), { recursive: true });
  assert.equal(make().id, 'KH-PIN-103');
  assert.throws(() => store.pinDir('../etc'));
});

test('pause -> click -> pin -> reproduce, end to end with the mock game', async () => {
  const pinsDir = tmp();
  const harness = createHarness({ port: 0, pinsDir, quiet: true });
  const port = await harness.listen();
  const game = startMockGame({ url: `ws://127.0.0.1:${port}/game`, quiet: true });
  const ui = new WebSocket(`ws://127.0.0.1:${port}/ui`, { headers: { origin: `http://127.0.0.1:${port}`, host: `127.0.0.1:${port}` } });
  const inbox = [];
  ui.on('message', (raw) => inbox.push(JSON.parse(raw.toString())));
  const waitFor = async (pred, label) => {
    for (let i = 0; i < 100; i++) { const m = inbox.find(pred); if (m) return m; await sleep(30); }
    throw new Error(`timed out waiting for ${label}`);
  };
  try {
    await waitFor((m) => m.type === 'frame', 'first frame');
    await sleep(700);

    ui.send(JSON.stringify({ type: 'setPaused', paused: true }));
    await waitFor((m) => m.type === 'state' && m.paused, 'paused state');
    const before = harness.buffer.stats().samples;
    await sleep(250);
    assert.equal(harness.buffer.stats().samples, before, 'buffer is frozen while paused');

    // Bottom centre of the frame is ground just in front of the camera.
    ui.send(JSON.stringify({ type: 'pick', u: 0.5, v: 0.9 }));
    const pick = await waitFor((m) => m.type === 'pickResult', 'pick result');
    assert.equal(pick.hit, true);
    assert.equal(pick.location[2], 0);

    // Sky does not produce a pin.
    ui.send(JSON.stringify({ type: 'pick', u: 0.5, v: 0.02 }));
    const sky = await waitFor((m) => m.type === 'pickResult' && m.requestId !== pick.requestId, 'sky pick');
    assert.equal(sky.hit, false);
    const refuse = await fetch(`http://127.0.0.1:${port}/api/pins`, { method: 'POST', body: JSON.stringify({ requestId: sky.requestId }) });
    assert.equal(refuse.status, 400);

    const res = await fetch(`http://127.0.0.1:${port}/api/pins`, { method: 'POST', body: JSON.stringify({ requestId: pick.requestId, comment: 'caustics flicker here' }) });
    assert.equal(res.status, 201);
    const pin = await res.json();
    assert.equal(pin.id, 'KH-PIN-101');
    assert.deepEqual(pin.world.location, pick.location);
    assert.ok(pin.camera?.loc && pin.lightingPreset && pin.replay.samples > 10 && pin.replay.frames >= 2);

    const dir = path.join(pinsDir, pin.id);
    assert.ok(fs.statSync(path.join(dir, pin.frame)).size > 100);
    const lines = fs.readFileSync(path.join(dir, 'replay.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(lines[0].type, 'header');
    assert.equal(lines.length - 1, pin.replay.samples);
    assert.ok(lines.at(-1).tRel <= 0 && lines[1].tRel < lines.at(-1).tRel);
    assert.equal(fs.readdirSync(path.join(dir, 'frames')).length, pin.replay.frames + 1);

    // Cross-origin pages may not create pins or open the UI socket.
    const evil = await fetch(`http://127.0.0.1:${port}/api/pins`, { method: 'POST', headers: { origin: 'https://example.com' }, body: '{}' });
    assert.equal(evil.status, 403);

    // Resume, wander off, then jump back to the pin: camera pose is restored.
    ui.send(JSON.stringify({ type: 'setPaused', paused: false }));
    await sleep(500);
    const moved = harness.buffer.snapshot().filter((e) => e.type === 'sample').at(-1);
    assert.notDeepEqual(moved.camera.loc, pin.camera.loc);
    const go = await fetch(`http://127.0.0.1:${port}/api/pins/${pin.id}/goto`, { method: 'POST' });
    assert.equal(go.status, 200);
    await sleep(250);
    const restored = harness.buffer.snapshot().filter((e) => e.type === 'sample').at(-1);
    assert.deepEqual(restored.camera.loc, pin.camera.loc);
    assert.equal(restored.lightingPreset, pin.lightingPreset);
  } finally {
    ui.terminate();
    game.stop();
    await harness.close();
  }
});
