// Pure admission logic for the Lanes queue. No I/O here so it can be unit-tested.
//
// A queued job may start when all three hold:
//   1. lane slot   - an "exclusive" job (render, export, compile) needs its lane to have no
//                    other exclusive job running. Non-exclusive jobs only reserve memory.
//   2. budget      - sum of declared memory of running jobs + this job <= budgetMb.
//   3. live memory - what the OS reports as available, minus memory that running jobs have
//                    reserved but not yet touched, still leaves minFreeMb after this job.
//
// Jobs are considered by priority (high first) then age. Smaller jobs may backfill past a
// memory-blocked one, until that job has waited starvationMs; then nothing starts ahead of it.

export function orderQueue(queued) {
  return [...queued].sort((a, b) => (b.priority - a.priority) || (a.enqueuedAt - b.enqueuedAt) || (a.seq - b.seq));
}

export function unrealizedMb(running) {
  // Reserved-but-not-yet-used memory: a render that was just admitted has not allocated yet,
  // so the OS still reports that memory as available.
  return running.reduce((sum, j) => sum + Math.max(0, j.memMb - (j.rssMb ?? 0)), 0);
}

export function evaluate(job, ctx) {
  const { running, budgetMb, availableMb, minFreeMb, now } = ctx;
  if (job.notBefore && now < job.notBefore) return 'cooldown';
  if (job.exclusive && running.some((r) => r.lane === job.lane && r.exclusive)) return 'lane-busy';
  const committed = running.reduce((s, r) => s + r.memMb, 0);
  if (committed + job.memMb > budgetMb) return 'memory-budget';
  if (availableMb - unrealizedMb(running) - job.memMb < minFreeMb) return 'low-free-memory';
  return null;
}

// Returns { start: job|null, waiting: Map<jobId, reason> } for one scheduling pass.
export function selectNext(ctx) {
  const waiting = new Map();
  let start = null;
  let starving = null;
  for (const job of orderQueue(ctx.queued)) {
    if (start || starving) {
      waiting.set(job.id, starving ? `behind-starving-job:${starving}` : 'next-pass');
      continue;
    }
    const reason = evaluate(job, ctx);
    if (!reason) { start = job; continue; }
    waiting.set(job.id, reason);
    const memoryBlocked = reason === 'memory-budget' || reason === 'low-free-memory';
    if (memoryBlocked && ctx.now - job.enqueuedAt >= ctx.starvationMs) starving = job.id;
  }
  return { start, waiting };
}

// Under real memory pressure, pick which running job to evict: lowest priority first,
// then the most recently started (it has the least work to lose).
export function pickEvictionVictim(running) {
  if (!running.length) return null;
  return [...running].sort((a, b) => (a.priority - b.priority) || (b.startedAt - a.startedAt))[0];
}
