#!/usr/bin/env node
import { loadConfig } from './config.mjs';
import { ensureWorktrees } from './worktrees.mjs';

const HELP = `lanes - memory-budget job queue over isolated git worktrees

  lanes init                         create the lane branches + worktrees (safe to re-run)
  lanes daemon                       run the queue daemon (one per machine)
  lanes status [--json]              memory budget, lanes, running and queued jobs
  lanes run    <opts> -- <command>   queue a job, wait for it, stream its log, exit with its code
  lanes submit <opts> -- <command>   queue a job and return immediately
  lanes logs <job-id> [-f]           print (or follow) a job's log
  lanes cancel <job-id>              cancel a queued or running job
  lanes stop                         stop the daemon and its running jobs

  options for run/submit:
    --lane <name>        which worktree to run in (required)
    --profile <name>     memory preset from lanes.config.json (cycles-render, ue-compile, ...)
    --mem <size>         declared peak memory, e.g. 12G or 800M (overrides the profile)
    --shared             do not take the lane's exclusive slot (profiles set this already)
    --priority <n>       higher starts first (default 0)
    --label <text>       shown in status
    --cwd <relative>     subdirectory of the worktree to run in
    --shell              run the command through the shell (needed for .cmd/.bat on Windows)
`;

const cfg = loadConfig();
const base = `http://127.0.0.1:${cfg.port}`;

async function api(method, path, body) {
  let res;
  try {
    res = await fetch(base + path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  } catch {
    throw new Error(`cannot reach the Lanes daemon on port ${cfg.port}; start it with \`lanes daemon\``);
  }
  const json = await res.json();
  if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
  return json;
}

function parseJobArgs(argv) {
  const split = argv.indexOf('--');
  if (split < 0 || split === argv.length - 1) throw new Error('put the command after `--`, e.g. lanes run --lane lane-house-lookdev --profile cycles-render -- blender -b house.blend -f 1');
  const opts = argv.slice(0, split);
  const body = { cmd: argv.slice(split + 1) };
  for (let i = 0; i < opts.length; i++) {
    const take = () => { if (i + 1 >= opts.length) throw new Error(`${opts[i]} needs a value`); return opts[++i]; };
    switch (opts[i]) {
      case '--lane': body.lane = take(); break;
      case '--profile': body.profile = take(); break;
      case '--mem': body.memMb = take(); break;
      case '--priority': body.priority = Number(take()); break;
      case '--label': body.label = take(); break;
      case '--cwd': body.cwd = take(); break;
      case '--shared': body.exclusive = false; break;
      case '--shell': body.shell = true; break;
      default: throw new Error(`unknown option ${opts[i]}`);
    }
  }
  if (!body.lane) throw new Error('--lane is required');
  return body;
}

const gb = (mb) => `${(mb / 1024).toFixed(1)}G`;
const age = (ms) => { const s = Math.round((Date.now() - ms) / 1000); return s < 90 ? `${s}s` : s < 5400 ? `${Math.round(s / 60)}m` : `${(s / 3600).toFixed(1)}h`; };
const short = (j) => (j.label ?? j.cmd.join(' ')).slice(0, 60);

function printStatus(s) {
  const m = s.memory;
  console.log(`memory  budget ${gb(m.budgetMb)} of ${gb(m.totalMb)}  |  committed ${gb(m.committedMb)}  |  jobs using ${gb(m.usedByJobsMb)}  |  system available ${gb(m.availableMb)}`);
  console.log('\nlanes');
  for (const l of s.lanes) {
    const state = !l.present ? 'MISSING (run `lanes init`)' : l.running.length ? `running ${l.running.join(',')}` : 'idle';
    console.log(`  ${l.name.padEnd(22)} ${state}${l.queued.length ? `  queued ${l.queued.length}` : ''}`);
  }
  console.log(`\nrunning (${s.running.length})`);
  for (const j of s.running) console.log(`  ${j.id}  ${j.lane.padEnd(22)} ${gb(j.rssMb ?? 0).padStart(6)} / ${gb(j.memMb).padEnd(6)} ${age(j.startedAt).padStart(5)}  ${short(j)}${j.overBudget ? '  OVER BUDGET' : ''}`);
  console.log(`\nqueued (${s.queued.length})`);
  for (const j of s.queued) console.log(`  ${j.id}  ${j.lane.padEnd(22)} ${gb(j.memMb).padStart(6)}  waiting ${age(j.enqueuedAt).padStart(5)}  ${(j.waitReason ?? '').padEnd(16)} ${short(j)}`);
  if (s.recent.length) {
    console.log('\nrecent');
    for (const j of s.recent.slice(0, 8)) console.log(`  ${j.id}  ${j.status.padEnd(11)} peak ${gb(j.peakRssMb ?? 0).padStart(6)}  ${short(j)}${j.note ? `  (${j.note})` : ''}`);
  }
}

async function follow(id, { untilDone }) {
  let offset = 0;
  for (;;) {
    const r = await api('GET', `/jobs/${id}/log?offset=${offset}`);
    if (r.text) process.stdout.write(r.text);
    offset = r.nextOffset;
    const finished = !['queued', 'running'].includes(r.status);
    if (finished && !r.text) return r;
    if (!untilDone && !r.text) return r;
    if (!r.text) await new Promise((res) => setTimeout(res, 400));
  }
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  switch (cmd) {
    case 'init':
      ensureWorktrees(cfg);
      break;
    case 'daemon': {
      const { startDaemon } = await import('./daemon.mjs');
      startDaemon(cfg);
      break;
    }
    case 'status': {
      const s = await api('GET', '/status');
      if (rest.includes('--json')) console.log(JSON.stringify(s, null, 2)); else printStatus(s);
      break;
    }
    case 'submit': {
      const job = await api('POST', '/jobs', parseJobArgs(rest));
      console.log(job.id);
      break;
    }
    case 'run': {
      const job = await api('POST', '/jobs', parseJobArgs(rest));
      console.error(`[lanes] ${job.id} queued in ${job.lane} (${gb(job.memMb)})`);
      process.on('SIGINT', async () => { try { await api('POST', `/jobs/${job.id}/cancel`); } finally { process.exit(130); } });
      const end = await follow(job.id, { untilDone: true });
      console.error(`[lanes] ${job.id} ${end.status}`);
      process.exitCode = end.status === 'done' ? 0 : (end.exitCode || 1);
      break;
    }
    case 'logs': {
      if (!rest[0]) throw new Error('usage: lanes logs <job-id> [-f]');
      await follow(rest[0], { untilDone: rest.includes('-f') });
      break;
    }
    case 'cancel': {
      if (!rest[0]) throw new Error('usage: lanes cancel <job-id>');
      const j = await api('POST', `/jobs/${rest[0]}/cancel`);
      console.log(`${j.id} ${j.status === 'running' ? 'stopping' : j.status}`);
      break;
    }
    case 'stop':
      await api('POST', '/shutdown');
      console.log('daemon stopping');
      break;
    default:
      console.log(HELP);
      process.exitCode = cmd && cmd !== 'help' && cmd !== '--help' ? 1 : 0;
  }
}

main().catch((e) => { console.error(`lanes: ${e.message}`); process.exit(1); });
