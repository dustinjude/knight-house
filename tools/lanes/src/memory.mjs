import fs from 'node:fs';
import os from 'node:os';
import { execFile } from 'node:child_process';

// Memory the OS could hand to a new process without swapping, in MB.
export function availableMb() {
  if (process.platform === 'linux') {
    try {
      const m = /^MemAvailable:\s+(\d+) kB/m.exec(fs.readFileSync('/proc/meminfo', 'utf8'));
      if (m) return Math.floor(Number(m[1]) / 1024);
    } catch { /* fall through */ }
  }
  return Math.floor(os.freemem() / 1048576);
}

function processTable() {
  return new Promise((resolve) => {
    const done = (err, stdout) => {
      const rows = [];
      if (!err) {
        for (const line of stdout.split('\n')) {
          const m = /^\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)\s*$/.exec(line);
          if (m) rows.push({ pid: Number(m[1]), ppid: Number(m[2]), rssKb: Number(m[3]) });
        }
      }
      resolve(rows);
    };
    if (process.platform === 'win32') {
      const ps = 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $([math]::Floor($_.WorkingSetSize/1024))" }';
      execFile('powershell.exe', ['-NoProfile', '-Command', ps], { maxBuffer: 16 * 1048576 }, done);
    } else {
      execFile('ps', ['-A', '-o', 'pid=,ppid=,rss='], { maxBuffer: 16 * 1048576 }, done);
    }
  });
}

// Resident memory (MB) of each root pid plus all of its descendants.
export async function treeRssMb(rootPids) {
  const rows = await processTable();
  const children = new Map();
  const rss = new Map();
  for (const r of rows) {
    rss.set(r.pid, r.rssKb);
    if (!children.has(r.ppid)) children.set(r.ppid, []);
    children.get(r.ppid).push(r.pid);
  }
  const out = new Map();
  for (const root of rootPids) {
    let total = 0;
    const stack = [root];
    const seen = new Set();
    while (stack.length) {
      const pid = stack.pop();
      if (seen.has(pid)) continue;
      seen.add(pid);
      total += rss.get(pid) ?? 0;
      for (const c of children.get(pid) ?? []) stack.push(c);
    }
    out.set(root, Math.round(total / 1024));
  }
  return out;
}

export function killTree(pid) {
  try {
    if (process.platform === 'win32') {
      execFile('taskkill', ['/pid', String(pid), '/T', '/F'], () => {});
    } else {
      // Jobs are spawned detached, so the pid is also the process-group id.
      process.kill(-pid, 'SIGTERM');
      setTimeout(() => { try { process.kill(-pid, 'SIGKILL'); } catch { /* already gone */ } }, 5000).unref();
    }
  } catch { /* already gone */ }
}
