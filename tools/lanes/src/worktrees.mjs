import fs from 'node:fs';
import path from 'node:path';
import { git } from './config.mjs';

export function listWorktrees(root) {
  const out = git(['worktree', 'list', '--porcelain'], root);
  const trees = [];
  let cur = null;
  for (const line of out.split('\n')) {
    if (line.startsWith('worktree ')) { cur = { path: path.resolve(line.slice(9)) }; trees.push(cur); }
    else if (line.startsWith('branch ') && cur) cur.branch = line.slice(7).replace('refs/heads/', '');
  }
  return trees;
}

function branchExists(root, branch) {
  try { git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], root); return true; } catch { return false; }
}

// Idempotent: creates each lane's branch + worktree if missing, leaves existing ones alone.
export function ensureWorktrees(cfg, log = console.log) {
  try { git(['rev-parse', '--verify', 'HEAD'], cfg.root); } catch {
    throw new Error('the repository has no commits yet; make an initial commit before `lanes init`');
  }
  git(['worktree', 'prune'], cfg.root);
  const existing = new Map(listWorktrees(cfg.root).map((t) => [t.path, t]));
  const results = [];
  for (const lane of Object.values(cfg.lanes)) {
    const have = existing.get(lane.path);
    if (have) {
      log(`ok       ${lane.name}  ${lane.path}  [${have.branch ?? 'detached'}]`);
      results.push({ lane: lane.name, created: false });
      continue;
    }
    if (fs.existsSync(lane.path) && fs.readdirSync(lane.path).length) {
      throw new Error(`${lane.path} exists, is not empty and is not a registered worktree; move it aside first`);
    }
    fs.mkdirSync(path.dirname(lane.path), { recursive: true });
    if (branchExists(cfg.root, lane.branch)) git(['worktree', 'add', lane.path, lane.branch], cfg.root);
    else git(['worktree', 'add', '-b', lane.branch, lane.path, 'HEAD'], cfg.root);
    log(`created  ${lane.name}  ${lane.path}  [${lane.branch}]`);
    results.push({ lane: lane.name, created: true });
  }
  return results;
}
