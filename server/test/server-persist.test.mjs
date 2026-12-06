// The director server's saves: the autosave across restarts (node:sqlite and the JSON fallback),
// slots, the undo stack, and a stored save that no longer fits the content.
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { AUTO_SLOT, STALE_SLOT, UNDO_DEPTH, startServer } from '../director-server.mjs';
import { DB_FILE, loadSqlite, openStore } from '../store.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HAS_SQLITE = Boolean((await loadSqlite())?.DatabaseSync);
const ROOT = process.env.KH_CONTENT_ROOT || undefined;
const tmpDirs = [];
const tmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-server-persist-'));
  tmpDirs.push(dir);
  return dir;
};
// Every server is closed at the end even when a test fails half way, so the run never hangs.
const live = [];
after(async () => {
  for (const srv of live) await srv.close();
  for (const dir of tmpDirs) fs.rmSync(dir, { recursive: true, force: true });
});

async function boot(savesDir, options = {}) {
  const srv = await startServer({ port: 0, savesDir, root: ROOT, ...options });
  live.push(srv);
  const call = async (method, route, body) => {
    const res = await fetch(srv.url + route, body === undefined ? { method } : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, json: await res.json() };
  };
  return { ...srv, get: (route) => call('GET', route), post: (route, body = {}) => call('POST', route, body) };
}

async function firstPlayer(srv) {
  return (await srv.get('/api/cast')).json.characters.find((c) => c.eligible).id;
}

for (const storage of ['sqlite', 'json']) {
  describe(`autosave with the ${storage} store`, { skip: storage === 'sqlite' && !HAS_SQLITE && 'node:sqlite is not in this Node' }, () => {
    test('a restart continues the same game', async () => {
      const dir = tmp();
      const first = await boot(dir, { storage });
      assert.equal(first.storage, storage);
      const playerId = await firstPlayer(first);
      assert.equal((await first.post('/api/new-game', { playerId, seed: 21 })).status, 200);
      await first.post('/api/pass-time');
      await first.post('/api/next-day');
      const last = await first.post('/api/pass-time');
      assert.equal(last.status, 200);
      await first.close();

      if (storage === 'sqlite') assert.deepEqual(fs.readdirSync(dir), [DB_FILE], 'one file');
      else assert.ok(fs.existsSync(path.join(dir, 'slots', `${AUTO_SLOT}.json`)));

      const second = await boot(dir, { storage });
      const state = await second.get('/api/state');
      assert.equal(state.json.started, true);
      assert.equal(state.json.notice, undefined);
      assert.deepEqual(state.json.view, last.json.view);
      assert.ok(state.json.rev >= last.json.rev, 'the revision never goes backwards across a restart');
      // ...and it keeps playing from there.
      const next = await second.post('/api/next-day');
      assert.equal(next.status, 200);
      assert.ok(next.json.rev > last.json.rev);
      await second.close();

      const store = await openStore(dir, { backend: storage });
      const log = store.recentOutputs(50);
      assert.ok(log.length >= 5, 'every call is in the outputs log');
      assert.deepEqual(log.map((row) => row.call).slice(-5), ['new-game', 'pass-time', 'next-day', 'pass-time', 'next-day']);
      assert.ok(log.every((row) => Array.isArray(row.outputs)));
      store.close();
    });

    test('save slots survive a restart and load back', async () => {
      const dir = tmp();
      const first = await boot(dir, { storage });
      const playerId = await firstPlayer(first);
      await first.post('/api/new-game', { playerId, seed: 4 });
      const saved = await first.post('/api/save', { slot: 'before-the-party' });
      assert.equal(saved.status, 200);
      await first.post('/api/next-day');
      await first.close();

      const second = await boot(dir, { storage });
      const saves = (await second.get('/api/saves')).json.saves;
      assert.deepEqual(saves.map((s) => s.slot).sort(), [AUTO_SLOT, 'before-the-party']);
      const loaded = await second.post('/api/load', { slot: 'before-the-party' });
      assert.equal(loaded.status, 200);
      assert.deepEqual(loaded.json.view, saved.json.view);
      await second.close();
    });
  });
}

describe('a stored save that no longer fits the content', () => {
  test('starts fresh, says so, keeps the old save aside, and does not crash', async () => {
    const dir = tmp();
    const first = await boot(dir);
    const playerId = await firstPlayer(first);
    await first.post('/api/new-game', { playerId, seed: 8 });
    await first.post('/api/next-day');
    await first.close();

    // The content "changed": the save names a person the cast no longer has.
    const store = await openStore(dir);
    const { state } = store.load(AUTO_SLOT);
    state.chars.someone_who_left = { ...state.chars[playerId] };
    store.save(AUTO_SLOT, state);
    store.close();

    const second = await boot(dir);
    const answer = (await second.get('/api/state')).json;
    assert.equal(answer.started, false);
    assert.equal(answer.view, null);
    assert.equal(answer.notice?.code, 'save_reset');
    assert.match(answer.notice.message, /someone_who_left/);
    assert.equal((await second.post('/api/advance')).status, 409);
    const slots = (await second.get('/api/saves')).json.saves.map((s) => s.slot);
    assert.ok(slots.includes(STALE_SLOT), 'the old save is kept');
    const reload = await second.post('/api/load', { slot: STALE_SLOT });
    assert.equal(reload.status, 400);
    assert.equal(reload.json.error.code, 'stale_save');
    const fresh = await second.post('/api/new-game', { playerId, seed: 8 });
    assert.equal(fresh.status, 200);
    assert.equal((await second.get('/api/state')).json.notice, undefined, 'the notice goes once a game is running');
    await second.close();
  });

  test('a save naming a night that is gone, and a save that is not JSON', async () => {
    const dir = tmp();
    const first = await boot(dir, { storage: 'json' });
    const playerId = await firstPlayer(first);
    await first.post('/api/new-game', { playerId, seed: 8 });
    let view = (await first.get('/api/state')).json.view;
    while (!view.tonight.length) view = (await first.post('/api/next-day')).json.view;
    await first.post('/api/start', { scenarioId: view.tonight[0].scenarioId });
    await first.close();

    const file = path.join(dir, 'slots', `${AUTO_SLOT}.json`);
    const record = JSON.parse(fs.readFileSync(file, 'utf8'));
    record.state.scenario.id = 'a_night_that_was_cut';
    fs.writeFileSync(file, JSON.stringify(record));
    const second = await boot(dir, { storage: 'json' });
    const answer = (await second.get('/api/state')).json;
    assert.equal(answer.started, false);
    assert.match(answer.notice.message, /a_night_that_was_cut/);
    await second.close();

    fs.writeFileSync(file, '{ this is not json');
    const third = await boot(dir, { storage: 'json' });
    const broken = (await third.get('/api/state')).json;
    assert.equal(broken.started, false);
    assert.equal(broken.notice?.code, 'save_reset');
    await third.close();
  });
});

describe('undo', () => {
  test(`keeps the last ${UNDO_DEPTH} states`, async () => {
    const srv = await boot(tmp());
    const playerId = await firstPlayer(srv);
    await srv.post('/api/new-game', { playerId, seed: 2 });
    const views = [(await srv.get('/api/state')).json.view];
    for (let i = 0; i < UNDO_DEPTH + 5; i++) {
      const res = await srv.post('/api/pass-time');
      assert.equal(res.status, 200);
      views.push(res.json.view);
    }
    for (let i = 0; i < UNDO_DEPTH; i++) {
      const res = await srv.post('/api/undo');
      assert.equal(res.status, 200);
      assert.deepEqual(res.json.view, views[views.length - 2 - i]);
    }
    const none = await srv.post('/api/undo');
    assert.equal(none.status, 409);
    assert.equal(none.json.error.code, 'nothing_to_undo');
    await srv.close();
  });

  test('a refused call is not on the stack, and undo crosses a new game', async () => {
    const srv = await boot(tmp());
    const playerId = await firstPlayer(srv);
    const first = (await srv.post('/api/new-game', { playerId, seed: 2 })).json;
    assert.equal((await srv.post('/api/advance')).status, 409);
    assert.equal((await srv.post('/api/undo')).status, 409, 'nothing to undo: the refused call left no step');
    await srv.post('/api/new-game', { playerId, seed: 3 });
    const back = await srv.post('/api/undo');
    assert.equal(back.status, 200);
    assert.deepEqual(back.json.view, first.view);
    // The autosave follows the undo.
    await srv.close();
    const again = await boot(srv.savesDir);
    assert.deepEqual((await again.get('/api/state')).json.view, first.view);
    await again.close();
  });
});

describe('store.mjs', () => {
  for (const backend of ['sqlite', 'json']) {
    test(`${backend}: save, load, list, remove, and slot names`, { skip: backend === 'sqlite' && !HAS_SQLITE && 'node:sqlite is not in this Node' }, async () => {
      const dir = tmp();
      const store = await openStore(dir, { backend });
      assert.equal(store.kind, backend);
      assert.equal(store.load('missing'), null);
      store.save('a', { version: 1, n: 1 });
      store.save('b', { version: 1, n: 2 });
      store.save('a', { version: 1, n: 3 });
      assert.deepEqual(store.load('a').state, { version: 1, n: 3 });
      assert.equal(typeof store.load('a').updatedAt, 'string');
      assert.deepEqual(store.list().map((row) => row.slot).sort(), ['a', 'b']);
      assert.equal(store.remove('b'), true);
      assert.equal(store.remove('b'), false);
      assert.deepEqual(store.list().map((row) => row.slot), ['a']);
      for (const bad of ['', '../x', 'a/b', '.hidden', 'x'.repeat(41), 5, null]) {
        assert.throws(() => store.save(bad, {}), { code: 'bad_slot' }, String(bad));
      }
      store.logOutputs({ call: 'advance', args: {}, outputs: [{ type: 'toast', text: 'hi' }] });
      assert.deepEqual(store.recentOutputs(1)[0].outputs, [{ type: 'toast', text: 'hi' }]);
      store.close();
    });
  }

  test('node:sqlite loads without printing its experimental warning; other warnings still print', { skip: !HAS_SQLITE && 'node:sqlite is not in this Node' }, () => {
    const dir = tmp();
    const script = `
      const { openStore } = await import(${JSON.stringify(pathToFileURL(path.join(HERE, '..', 'store.mjs')).href)});
      const store = await openStore(${JSON.stringify(dir)});
      console.log(store.kind);
      store.close();
      process.emitWarning('a different experiment', 'ExperimentalWarning');
    `;
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), 'sqlite');
    assert.doesNotMatch(result.stderr, /SQLite/i, 'no SQLite warning');
    assert.match(result.stderr, /a different experiment/, 'other warnings are not swallowed');
  });
});
