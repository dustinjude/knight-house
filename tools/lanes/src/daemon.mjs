// Lanes daemon: one per machine. Holds the job queue, admits jobs against the memory budget,
// runs each job inside its lane's git worktree, and evicts under real memory pressure.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { loadConfig, parseMem } from './config.mjs';
import { availableMb, killTree, treeRssMb } from './memory.mjs';
import { pickEvictionVictim, selectNext } from './scheduler.mjs';

const FINISHED = new Set(['done', 'failed', 'cancelled', 'interrupted']);
const KEEP_FINISHED = 200;

export function startDaemon(cfg = loadConfig()) {
  const logDir = path.join(cfg.stateDir, 'logs');
  const stateFile = path.join(cfg.stateDir, 'state.json');
  fs.mkdirSync(logDir, { recursive: true });

  let seq = 0;
  const jobs = new Map();
  const children = new Map();
  let admitAfter = 0;
  let lastAvailable = availableMb();

  const event = (msg) => {
    const line = `${new Date().toISOString()} ${msg}`;
    fs.appendFileSync(path.join(cfg.stateDir, 'daemon.log'), line + '\n');
    if (!process.env.LANES_QUIET) console.log(line);
  };

  const save = () => {
    const finished = [...jobs.values()].filter((j) => FINISHED.has(j.status));
    for (const old of finished.slice(0, Math.max(0, finished.length - KEEP_FINISHED))) jobs.delete(old.id);
    const tmp = stateFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ seq, jobs: [...jobs.values()] }, null, 1));
    fs.renameSync(tmp, stateFile);
  };

  // Restore the queue after a daemon restart. Jobs that were running are not adopted: their
  // processes were children of the old daemon, so they are reported as interrupted.
  if (fs.existsSync(stateFile)) {
    try {
      const prev = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      seq = prev.seq ?? 0;
      for (const j of prev.jobs ?? []) {
        if (j.status === 'running') { j.status = 'interrupted'; j.endedAt = Date.now(); j.note = 'daemon restarted while this job was running'; }
        jobs.set(j.id, j);
      }
    } catch (e) { event(`could not read previous state (${e.message}); starting empty`); }
  }

  const running = () => [...jobs.values()].filter((j) => j.status === 'running');
  const queued = () => [...jobs.values()].filter((j) => j.status === 'queued');

  function submit(body) {
    const lane = cfg.lanes[body.lane];
    if (!lane) throw httpError(400, `unknown lane "${body.lane}" (known: ${Object.keys(cfg.lanes).join(', ')})`);
    if (!fs.existsSync(lane.path)) throw httpError(409, `worktree for ${lane.name} is missing; run \`lanes init\``);
    if (!Array.isArray(body.cmd) || !body.cmd.length) throw httpError(400, 'cmd must be a non-empty array');
    const profile = body.profile ? cfg.profiles[body.profile] : null;
    if (body.profile && !profile) throw httpError(400, `unknown profile "${body.profile}" (known: ${Object.keys(cfg.profiles).join(', ')})`);
    const memMb = body.memMb != null ? parseMem(body.memMb) : profile?.memMb;
    if (!memMb) throw httpError(400, 'a memory size is required: pass --mem or --profile');
    if (memMb > cfg.memory.budgetMb) {
      throw httpError(400, `job asks for ${memMb} MB but the whole budget is ${cfg.memory.budgetMb} MB; it could never start`);
    }
    const cwd = path.resolve(lane.path, body.cwd ?? '.');
    if (cwd !== lane.path && !cwd.startsWith(lane.path + path.sep)) throw httpError(400, 'cwd must stay inside the lane worktree');
    const id = `J-${String(++seq).padStart(4, '0')}`;
    const job = {
      id, seq, lane: lane.name, cmd: body.cmd.map(String), shell: !!body.shell, cwd,
      memMb, exclusive: body.exclusive ?? profile?.exclusive ?? true,
      profile: body.profile ?? null, priority: Number(body.priority ?? 0), label: body.label ?? null,
      env: body.env ?? {}, status: 'queued', enqueuedAt: Date.now(), attempts: 0,
      logFile: path.join(logDir, `${id}.log`),
    };
    jobs.set(id, job);
    event(`queued ${id} lane=${job.lane} mem=${memMb}MB ${job.exclusive ? 'exclusive' : 'shared'} :: ${job.cmd.join(' ')}`);
    save();
    setImmediate(schedule);
    return job;
  }

  function start(job) {
    job.attempts += 1;
    const fd = fs.openSync(job.logFile, 'a');
    const env = { ...process.env, ...job.env, LANES_JOB_ID: job.id, LANES_LANE: job.lane, LANES_MEM_MB: String(job.memMb) };
    const [command, args] = job.shell ? [job.cmd.join(' '), []] : [job.cmd[0], job.cmd.slice(1)];
    const child = spawn(command, args, {
      cwd: job.cwd, env, shell: job.shell, windowsHide: true,
      detached: process.platform !== 'win32', stdio: ['ignore', fd, fd],
    });
    fs.closeSync(fd);
    Object.assign(job, { status: 'running', startedAt: Date.now(), pid: child.pid ?? null, rssMb: 0, waitReason: null });
    children.set(job.id, child);
    event(`start  ${job.id} pid=${child.pid} attempt=${job.attempts}`);

    let settled = false;
    const finish = (code, signal, error) => {
      if (settled) return;
      settled = true;
      children.delete(job.id);
      job.endedAt = Date.now();
      job.exitCode = code;
      job.pid = null;
      if (job.evicted) {
        // Killed by the pressure guard, not by its own failure.
        delete job.evicted;
        if (job.attempts <= cfg.memory.maxEvictionRetries) {
          Object.assign(job, { status: 'queued', waitReason: 'cooldown', notBefore: Date.now() + 30000, startedAt: null, endedAt: null, exitCode: null });
          event(`requeue ${job.id} after eviction`);
        } else {
          job.status = 'failed';
          job.note = 'evicted under memory pressure and out of retries; raise its --mem so it is admitted alone';
        }
      } else if (job.cancelRequested) job.status = 'cancelled';
      else if (error) { job.status = 'failed'; job.note = `could not start: ${error.message}`; }
      else job.status = code === 0 ? 'done' : 'failed';
      if (job.status !== 'queued') event(`end    ${job.id} ${job.status} exit=${code ?? signal ?? '-'} peak=${job.peakRssMb ?? 0}MB`);
      save();
      schedule();
    };
    child.on('error', (e) => finish(null, null, e));
    child.on('exit', (code, signal) => finish(code, signal));
  }

  function schedule() {
    lastAvailable = availableMb();
    if (Date.now() < admitAfter) return;
    for (;;) {
      const { start: next, waiting } = selectNext({
        queued: queued(), running: running(), budgetMb: cfg.memory.budgetMb,
        availableMb: lastAvailable, minFreeMb: cfg.memory.minFreeMb,
        starvationMs: cfg.memory.starvationMs, now: Date.now(),
      });
      for (const [id, reason] of waiting) jobs.get(id).waitReason = reason;
      if (!next) break;
      start(next);
    }
    save();
  }

  let sampling = false;
  async function sample() {
    if (sampling) return;
    sampling = true;
    try {
      const live = running().filter((j) => j.pid);
      if (live.length) {
        const rss = await treeRssMb(live.map((j) => j.pid));
        for (const j of live) {
          j.rssMb = rss.get(j.pid) ?? 0;
          j.peakRssMb = Math.max(j.peakRssMb ?? 0, j.rssMb);
          const over = j.rssMb > j.memMb * cfg.memory.overBudgetFactor;
          if (over && !j.overBudget) {
            j.overBudget = true;
            event(`warn   ${j.id} uses ${j.rssMb}MB, declared ${j.memMb}MB`);
            if (cfg.memory.killOverBudget) { j.note = `killed: used ${j.rssMb}MB against a declared ${j.memMb}MB`; cancel(j, false); }
          }
        }
      }
      lastAvailable = availableMb();
      if (lastAvailable < cfg.memory.criticalFreeMb && Date.now() >= admitAfter) {
        const victim = pickEvictionVictim(running());
        if (victim) {
          event(`PRESSURE available=${lastAvailable}MB < ${cfg.memory.criticalFreeMb}MB; evicting ${victim.id}`);
          victim.evicted = true;
          admitAfter = Date.now() + 15000;
          killTree(victim.pid);
        }
      }
    } finally { sampling = false; }
  }

  function cancel(job, byUser = true) {
    if (job.status === 'queued') {
      Object.assign(job, { status: 'cancelled', endedAt: Date.now() });
      event(`cancel ${job.id} (was queued)`);
      save();
    } else if (job.status === 'running') {
      job.cancelRequested = true;
      if (byUser) event(`cancel ${job.id} (running, pid ${job.pid})`);
      killTree(job.pid);
    }
    return job;
  }

  function status() {
    const run = running();
    const committedMb = run.reduce((s, j) => s + j.memMb, 0);
    const all = [...jobs.values()];
    return {
      pid: process.pid,
      memory: {
        totalMb: cfg.memory.totalMb, budgetMb: cfg.memory.budgetMb, committedMb,
        usedByJobsMb: run.reduce((s, j) => s + (j.rssMb ?? 0), 0), availableMb: lastAvailable,
        minFreeMb: cfg.memory.minFreeMb, criticalFreeMb: cfg.memory.criticalFreeMb,
      },
      lanes: Object.values(cfg.lanes).map((l) => ({
        name: l.name, branch: l.branch, path: l.path, description: l.description, present: fs.existsSync(l.path),
        running: run.filter((j) => j.lane === l.name).map((j) => j.id),
        queued: all.filter((j) => j.status === 'queued' && j.lane === l.name).map((j) => j.id),
      })),
      running: run,
      queued: all.filter((j) => j.status === 'queued').sort((a, b) => a.seq - b.seq),
      recent: all.filter((j) => FINISHED.has(j.status)).sort((a, b) => b.endedAt - a.endedAt).slice(0, 15),
    };
  }

  const server = http.createServer(async (req, res) => {
    const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    try {
      const url = new URL(req.url, 'http://localhost');
      const parts = url.pathname.split('/').filter(Boolean);
      // Only local tools talk to this; refuse anything a web page could send cross-origin.
      if (req.headers.origin) return send(403, { error: 'browser requests are not accepted' });
      if (req.method === 'GET' && url.pathname === '/status') return send(200, status());
      if (req.method === 'POST' && url.pathname === '/jobs') return send(201, submit(await readJson(req)));
      if (req.method === 'POST' && url.pathname === '/shutdown') { send(200, { ok: true }); return shutdown(); }
      if (parts[0] === 'jobs' && parts[1]) {
        const job = jobs.get(parts[1]);
        if (!job) return send(404, { error: `no job ${parts[1]}` });
        if (req.method === 'GET' && parts.length === 2) return send(200, job);
        if (req.method === 'POST' && parts[2] === 'cancel') return send(200, cancel(job));
        if (req.method === 'GET' && parts[2] === 'log') {
          const offset = Number(url.searchParams.get('offset') ?? 0);
          let text = '';
          let next = offset;
          if (fs.existsSync(job.logFile)) {
            const size = fs.statSync(job.logFile).size;
            if (size > offset) {
              const buf = Buffer.alloc(Math.min(size - offset, 1048576));
              const fd = fs.openSync(job.logFile, 'r');
              fs.readSync(fd, buf, 0, buf.length, offset);
              fs.closeSync(fd);
              text = buf.toString('utf8');
              next = offset + buf.length;
            }
          }
          return send(200, { text, nextOffset: next, status: job.status, exitCode: job.exitCode ?? null });
        }
      }
      send(404, { error: 'not found' });
    } catch (e) {
      send(e.statusCode ?? 500, { error: e.message });
    }
  });

  const timers = [setInterval(schedule, 1000), setInterval(sample, 3000)];
  function shutdown() {
    for (const t of timers) clearInterval(t);
    for (const j of running()) { j.cancelRequested = true; killTree(j.pid); }
    server.close();
    setTimeout(() => process.exit(0), 300);
  }
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  server.on('error', (e) => {
    console.error(e.code === 'EADDRINUSE' ? `port ${cfg.port} is in use: a Lanes daemon is probably already running` : e.message);
    process.exit(1);
  });
  server.listen(cfg.port, '127.0.0.1', () => {
    event(`lanes daemon up on 127.0.0.1:${cfg.port} budget=${cfg.memory.budgetMb}MB of ${cfg.memory.totalMb}MB`);
    schedule();
  });
  return { server, shutdown };
}

function httpError(statusCode, message) { return Object.assign(new Error(message), { statusCode }); }

function readJson(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 1048576) reject(httpError(413, 'body too large')); });
    req.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch { reject(httpError(400, 'invalid JSON')); } });
    req.on('error', reject);
  });
}
