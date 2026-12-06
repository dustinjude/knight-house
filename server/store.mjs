// Save slots for the director server (server/director-server.mjs). Node only.
//
//   const store = await openStore(dir);            // dir is created when missing
//   store.save('auto', state);                      // state is a plain JSON director save
//   store.load('auto')   -> { slot, state, updatedAt } | null
//   store.list()         -> [{ slot, updatedAt, bytes }]   newest first
//   store.remove('auto') -> true when there was such a slot
//   store.logOutputs({ call, args, outputs })        append-only debugging log of every mutating call
//   store.close()
//   store.kind           -> 'sqlite' | 'json'
//
// Every method is synchronous. With node:sqlite (Node 22.5 and later) everything sits in one file,
// <dir>/knight-house.sqlite: a table of slots (the state as JSON and an updated-at timestamp) and an
// append-only table of outputs. When node:sqlite does not load, the same interface writes JSON files:
// <dir>/slots/<slot>.json and <dir>/outputs.jsonl.
import fs from 'node:fs';
import path from 'node:path';

export const SLOT_PATTERN = /^[a-z0-9][a-z0-9_-]{0,39}$/i;
export const DB_FILE = 'knight-house.sqlite';
const KEEP_OUTPUT_ROWS = 5000; // the debugging log is trimmed to this many rows when a store opens
const MAX_OUTPUT_LOG_BYTES = 8 * 1024 * 1024; // the JSON fallback rolls outputs.jsonl over past this

export class StoreError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'StoreError';
    this.code = code;
  }
}

export function checkSlot(slot) {
  if (typeof slot !== 'string' || !SLOT_PATTERN.test(slot)) {
    throw new StoreError('bad_slot', 'a slot name is 1-40 letters, digits, "-" or "_", starting with a letter or digit');
  }
  return slot;
}

// node:sqlite prints an ExperimentalWarning when it loads. Silence that one warning, for this import
// only: every other warning still goes through while the import is in flight.
let sqliteModule;
export async function loadSqlite() {
  if (sqliteModule !== undefined) return sqliteModule;
  const original = process.emitWarning;
  process.emitWarning = function emitWarning(warning, ...rest) {
    const type = typeof rest[0] === 'string' ? rest[0] : rest[0]?.type;
    const text = typeof warning === 'string' ? warning : warning?.message;
    const experimental = type === 'ExperimentalWarning' || warning?.name === 'ExperimentalWarning';
    if (experimental && /sqlite/i.test(String(text))) return undefined;
    return original.call(this, warning, ...rest);
  };
  try {
    sqliteModule = await import('node:sqlite');
  } catch {
    sqliteModule = null;
  } finally {
    process.emitWarning = original;
  }
  return sqliteModule;
}

const LOCK_FILE = '.knight-house.lock';

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

function acquireLock(dir) {
  const lockPath = path.join(dir, LOCK_FILE);
  const tryOpen = () => {
    const fd = fs.openSync(lockPath, 'wx');
    try { fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, at: now() }) + '\n'); } finally { fs.closeSync(fd); }
  };
  try {
    tryOpen();
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
    let holder = null;
    try { holder = JSON.parse(fs.readFileSync(lockPath, 'utf8')); } catch { /* corrupt lock */ }
    if (holder && isPidAlive(holder.pid)) {
      throw new StoreError('store_locked', `Saves folder "${dir}" is already in use by another Knight House server (pid ${holder.pid}). Stop that server or pass a different --saves folder.`);
    }
    try { fs.unlinkSync(lockPath); } catch { /* raced */ }
    tryOpen();
  }
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    process.removeListener('exit', release);
    try { fs.unlinkSync(lockPath); } catch { /* already gone */ }
  };
  process.once('exit', release);
  return release;
}

// backend: 'auto' (sqlite when it loads, else json), 'sqlite' (fails when it does not load) or 'json'.
export async function openStore(dir, { backend = 'auto' } = {}) {
  if (!['auto', 'sqlite', 'json'].includes(backend)) throw new StoreError('bad_backend', `unknown store backend "${backend}"`);
  fs.mkdirSync(dir, { recursive: true });
  const releaseLock = acquireLock(dir);
  try {
    if (backend !== 'json') {
      const sqlite = await loadSqlite();
      if (sqlite?.DatabaseSync) return sqliteStore(sqlite.DatabaseSync, dir, releaseLock);
      if (backend === 'sqlite') throw new StoreError('no_sqlite', 'node:sqlite is not available in this Node');
    }
    return jsonStore(dir, releaseLock);
  } catch (err) {
    releaseLock();
    throw err;
  }
}

const now = () => new Date().toISOString();

function initSqliteDb(DatabaseSync, file) {
  const db = new DatabaseSync(file);
  try {
    db.exec(`
      PRAGMA busy_timeout = 3000;
      PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS slots (
        slot TEXT PRIMARY KEY,
        state TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS outputs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at TEXT NOT NULL,
        call TEXT NOT NULL,
        args TEXT,
        outputs TEXT NOT NULL
      );
    `);
    // Append-only while the server runs; the oldest rows go when it opens, so the file stays small.
    db.prepare('DELETE FROM outputs WHERE id <= (SELECT MAX(id) FROM outputs) - ?').run(KEEP_OUTPUT_ROWS);
    return db;
  } catch (err) {
    try { db.close(); } catch { /* ignore */ }
    throw err;
  }
}

function sqliteStore(DatabaseSync, dir, releaseLock) {
  const file = path.join(dir, DB_FILE);
  let db;
  let recoveredFrom = null;
  try {
    db = initSqliteDb(DatabaseSync, file);
  } catch (err) {
    if (fs.existsSync(file)) {
      const backupName = `knight-house.corrupt-${Date.now()}.sqlite`;
      fs.renameSync(file, path.join(dir, backupName));
      recoveredFrom = backupName;
      db = initSqliteDb(DatabaseSync, file);
    } else {
      throw err;
    }
  }

  const put = db.prepare(`INSERT INTO slots (slot, state, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(slot) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at`);
  const get = db.prepare('SELECT slot, state, updated_at FROM slots WHERE slot = ?');
  const all = db.prepare('SELECT slot, updated_at, length(state) AS bytes FROM slots ORDER BY updated_at DESC, slot');
  const del = db.prepare('DELETE FROM slots WHERE slot = ?');
  const log = db.prepare('INSERT INTO outputs (at, call, args, outputs) VALUES (?, ?, ?, ?)');
  let open = true;

  return {
    kind: 'sqlite',
    file,
    recoveredFrom,
    save(slot, state) {
      put.run(checkSlot(slot), typeof state === 'string' ? state : JSON.stringify(state), now());
    },
    load(slot) {
      const row = get.get(checkSlot(slot));
      return row ? { slot: row.slot, state: JSON.parse(row.state), updatedAt: row.updated_at } : null;
    },
    list() {
      return all.all().map((row) => ({ slot: row.slot, updatedAt: row.updated_at, bytes: Number(row.bytes) }));
    },
    remove(slot) {
      return Number(del.run(checkSlot(slot)).changes) > 0;
    },
    logOutputs({ call, args = null, outputs = [] }) {
      log.run(now(), String(call), args == null ? null : JSON.stringify(args), JSON.stringify(outputs));
    },
    // For tests and tools: the newest rows of the outputs log, newest last.
    recentOutputs(limit = 20) {
      return db.prepare('SELECT id, at, call, args, outputs FROM outputs ORDER BY id DESC LIMIT ?').all(limit).reverse()
        .map((row) => ({ id: Number(row.id), at: row.at, call: row.call, args: row.args == null ? null : JSON.parse(row.args), outputs: JSON.parse(row.outputs) }));
    },
    close() {
      if (open) db.close();
      open = false;
      releaseLock();
    },
  };
}

function jsonStore(dir, releaseLock) {
  const slotsDir = path.join(dir, 'slots');
  const logFile = path.join(dir, 'outputs.jsonl');
  fs.mkdirSync(slotsDir, { recursive: true });
  try {
    if (fs.statSync(logFile).size > MAX_OUTPUT_LOG_BYTES) fs.renameSync(logFile, path.join(dir, 'outputs.old.jsonl'));
  } catch { /* no log yet */ }
  const fileOf = (slot) => path.join(slotsDir, `${checkSlot(slot)}.json`);

  // Write to a temporary file and rename it over the old one, so a crash never leaves half a save.
  const writeAtomic = (file, text) => {
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, file);
  };

  return {
    kind: 'json',
    file: slotsDir,
    save(slot, state) {
      const text = typeof state === 'string' ? state : JSON.stringify(state);
      writeAtomic(fileOf(slot), `{"slot":${JSON.stringify(slot)},"updatedAt":${JSON.stringify(now())},"state":${text}}\n`);
    },
    load(slot) {
      let text;
      try {
        text = fs.readFileSync(fileOf(slot), 'utf8');
      } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
      }
      const record = JSON.parse(text);
      return { slot, state: record.state, updatedAt: record.updatedAt };
    },
    list() {
      const rows = [];
      for (const name of fs.readdirSync(slotsDir)) {
        const slot = name.endsWith('.json') ? name.slice(0, -5) : null;
        if (!slot || !SLOT_PATTERN.test(slot)) continue;
        try {
          const stat = fs.statSync(path.join(slotsDir, name));
          const record = JSON.parse(fs.readFileSync(path.join(slotsDir, name), 'utf8'));
          rows.push({ slot, updatedAt: record.updatedAt ?? stat.mtime.toISOString(), bytes: stat.size });
        } catch { /* a half-written or foreign file is not a slot */ }
      }
      return rows.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : a.slot.localeCompare(b.slot)));
    },
    remove(slot) {
      try {
        fs.unlinkSync(fileOf(slot));
        return true;
      } catch (error) {
        if (error.code === 'ENOENT') return false;
        throw error;
      }
    },
    logOutputs({ call, args = null, outputs = [] }) {
      fs.appendFileSync(logFile, `${JSON.stringify({ at: now(), call: String(call), args, outputs })}\n`);
    },
    recentOutputs(limit = 20) {
      let text = '';
      try { text = fs.readFileSync(logFile, 'utf8'); } catch { return []; }
      return text.split('\n').filter(Boolean).slice(-limit).map((line) => JSON.parse(line));
    },
    close() { releaseLock(); },
  };
}
