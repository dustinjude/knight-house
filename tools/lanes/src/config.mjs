import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

// Root of the *main* checkout, even when called from inside a lane worktree, so every lane
// shares one daemon state directory and one config.
export function mainRepoRoot(cwd = here) {
  const common = git(['rev-parse', '--path-format=absolute', '--git-common-dir'], cwd);
  return path.dirname(common);
}

export function loadConfig() {
  const root = process.env.LANES_REPO_ROOT ? path.resolve(process.env.LANES_REPO_ROOT) : mainRepoRoot();
  const file = process.env.LANES_CONFIG ?? path.join(root, 'tools', 'lanes', 'lanes.config.json');
  const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  const totalMb = Math.floor(os.totalmem() / 1048576);
  const mem = cfg.memory ?? {};
  // Default reserve: keep 15% of RAM (at least 4 GB) for the OS, editor and browser.
  const reserveMb = mem.reserveMb ?? Math.max(4096, Math.round(totalMb * 0.15));
  const budgetMb = mem.budgetMb ?? Math.max(1024, totalMb - reserveMb);
  const port = Number(process.env.LANES_PORT ?? cfg.port ?? 4400);
  const lanes = {};
  for (const [name, lane] of Object.entries(cfg.lanes ?? {})) {
    lanes[name] = { ...lane, name, path: path.resolve(root, cfg.worktreeRoot ?? '../knight-house-lanes', name) };
  }
  return {
    root,
    port,
    stateDir: path.join(root, '.lanes'),
    lanes,
    profiles: cfg.profiles ?? {},
    memory: {
      totalMb,
      budgetMb,
      minFreeMb: mem.minFreeMb ?? 2048,
      criticalFreeMb: mem.criticalFreeMb ?? 1024,
      overBudgetFactor: mem.overBudgetFactor ?? 1.25,
      killOverBudget: mem.killOverBudget ?? false,
      starvationMs: (mem.starvationSec ?? 600) * 1000,
      maxEvictionRetries: mem.maxEvictionRetries ?? 1,
    },
  };
}

// "12G", "800M", "4096" (MB) -> MB
export function parseMem(value) {
  const m = /^(\d+(?:\.\d+)?)\s*([gGmM])?[bB]?$/.exec(String(value).trim());
  if (!m) throw new Error(`cannot parse memory size "${value}" (use e.g. 12G or 800M)`);
  const n = Number(m[1]);
  return Math.round(m[2] && m[2].toLowerCase() === 'g' ? n * 1024 : n);
}
