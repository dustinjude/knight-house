import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, pickEvictionVictim, selectNext } from '../src/scheduler.mjs';
import { parseMem } from '../src/config.mjs';

let n = 0;
const job = (o = {}) => ({ id: `J-${++n}`, seq: n, lane: 'a', memMb: 1000, exclusive: true, priority: 0, enqueuedAt: 0, ...o });
const ctx = (o = {}) => ({ queued: [], running: [], budgetMb: 10000, availableMb: 16000, minFreeMb: 2000, starvationMs: 600000, now: 1000, ...o });

test('admits a job that fits', () => {
  const j = job();
  assert.equal(selectNext(ctx({ queued: [j] })).start, j);
});

test('one exclusive job per lane, other lanes unaffected', () => {
  const running = [job({ lane: 'a' })];
  assert.equal(evaluate(job({ lane: 'a' }), ctx({ running })), 'lane-busy');
  assert.equal(evaluate(job({ lane: 'b' }), ctx({ running })), null);
});

test('shared jobs do not take or need the lane slot', () => {
  assert.equal(evaluate(job({ exclusive: false }), ctx({ running: [job()] })), null);
  assert.equal(evaluate(job(), ctx({ running: [job({ exclusive: false })] })), null);
});

test('declared memory of running jobs counts against the budget', () => {
  const running = [job({ lane: 'b', memMb: 8000 })];
  assert.equal(evaluate(job({ memMb: 3000 }), ctx({ running })), 'memory-budget');
  assert.equal(evaluate(job({ memMb: 2000 }), ctx({ running })), null);
});

test('memory a running job reserved but has not touched yet is not treated as free', () => {
  // OS says 9 GB available, but a just-admitted render will still grow by 5.5 GB.
  const running = [job({ lane: 'b', memMb: 6000, rssMb: 500 })];
  const c = ctx({ running, budgetMb: 100000, availableMb: 9000 });
  assert.equal(evaluate(job({ memMb: 2000 }), c), 'low-free-memory'); // 9000-5500-2000 < 2000
  assert.equal(evaluate(job({ memMb: 1000 }), c), null);
});

test('low system memory blocks admission even with budget left', () => {
  assert.equal(evaluate(job({ memMb: 1000 }), ctx({ availableMb: 2500 })), 'low-free-memory');
});

test('priority first, then oldest', () => {
  const a = job({ enqueuedAt: 1 });
  const b = job({ enqueuedAt: 2, priority: 5 });
  const c = job({ enqueuedAt: 0, lane: 'b' });
  assert.equal(selectNext(ctx({ queued: [a, b, c] })).start, b);
  assert.equal(selectNext(ctx({ queued: [a, c] })).start, c);
});

test('small jobs backfill past a memory-blocked job', () => {
  const running = [job({ lane: 'x', memMb: 6000 })];
  const big = job({ lane: 'a', memMb: 8000, enqueuedAt: 500 });
  const small = job({ lane: 'b', memMb: 1000, enqueuedAt: 900 });
  const r = selectNext(ctx({ queued: [big, small], running }));
  assert.equal(r.start, small);
  assert.equal(r.waiting.get(big.id), 'memory-budget');
});

test('a starving job stops backfill so it can eventually run', () => {
  const running = [job({ lane: 'x', memMb: 6000 })];
  const big = job({ lane: 'a', memMb: 8000, enqueuedAt: 0 });
  const small = job({ lane: 'b', memMb: 1000, enqueuedAt: 900 });
  const r = selectNext(ctx({ queued: [big, small], running, now: 700000 }));
  assert.equal(r.start, null);
  assert.match(r.waiting.get(small.id), /^behind-starving-job/);
});

test('a job waiting only for its lane never blocks other lanes', () => {
  const running = [job({ lane: 'a' })];
  const sameLane = job({ lane: 'a', enqueuedAt: 0 });
  const other = job({ lane: 'b', enqueuedAt: 900 });
  assert.equal(selectNext(ctx({ queued: [sameLane, other], running, now: 9e9 })).start, other);
});

test('eviction prefers low priority, then the newest job', () => {
  const old = job({ startedAt: 1 });
  const fresh = job({ startedAt: 9 });
  const important = job({ startedAt: 10, priority: 5 });
  assert.equal(pickEvictionVictim([old, fresh, important]), fresh);
  assert.equal(pickEvictionVictim([]), null);
});

test('parseMem', () => {
  assert.equal(parseMem('12G'), 12288);
  assert.equal(parseMem('1.5gb'), 1536);
  assert.equal(parseMem('800M'), 800);
  assert.equal(parseMem(4096), 4096);
  assert.throws(() => parseMem('lots'));
});
