// Node only. Reads the cast seed and the scenario data from disk for the Consequence Director
// (server/DIRECTOR.md, "Files" and "Content"). The engine itself never touches the disk: it is
// handed what this returns.
//
//   const { cast, content } = await loadAll();          // or loadAllSync()
//   const director = createDirector({ cast, content });
//
// content = { venues: [...], calendar: {...}, reactions: {...}, lines: {...}, packs: [...] }
//
// Packs are every *.json directly inside data/scenarios/packs, in file-name order. A file whose name
// starts with "_" (or ".") is skipped, so a draft can sit next to the real ones as "_draft.json".
//
// A third key, sources, says which file each piece came from, for tools that report by file:
//   { root, cast, venues, calendar, reactions, lines, packs: [{ file, id }] }   (paths relative to root)
//
// Every problem is reported with the file it is in. When anything fails to load, one ContentLoadError
// is thrown listing all of them, so a broken comma in one file does not hide a missing file elsewhere.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const CONTENT_FILES = Object.freeze({
  cast: 'data/cast_seed.json',
  venues: 'data/scenarios/venues.json',
  calendar: 'data/scenarios/calendar.json',
  reactions: 'data/scenarios/reactions.json',
  lines: 'data/scenarios/lines.json'
});
export const PACKS_DIR = 'data/scenarios/packs';

export class ContentLoadError extends Error {
  constructor(problems) {
    super(problems.length === 1
      ? `${problems[0].file}: ${problems[0].message}`
      : `${problems.length} content files failed to load:\n${problems.map((p) => `  ${p.file}: ${p.message}`).join('\n')}`);
    this.name = 'ContentLoadError';
    this.code = 'CONTENT_LOAD';
    this.problems = problems; // [{ file, message }]
  }
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const toRoot = (rootDir) => path.resolve(rootDir instanceof URL ? fileURLToPath(rootDir) : String(rootDir));
const isPackFile = (name) => name.endsWith('.json') && !name.startsWith('_') && !name.startsWith('.');

// Returns { text } or { problem }. Both readers funnel through here so the messages match.
function readFailure(error) {
  if (error.code === 'ENOENT') return { problem: 'file not found' };
  if (error.code === 'EISDIR') return { problem: 'is a directory, expected a JSON file' };
  return { problem: `cannot read file (${error.code ?? error.message})` };
}

function readSync(file) {
  try { return { text: fs.readFileSync(file, 'utf8') }; } catch (error) { return readFailure(error); }
}

async function readAsync(file) {
  try { return { text: await fsp.readFile(file, 'utf8') }; } catch (error) { return readFailure(error); }
}

// JSON.parse says where it stopped as a character offset at best. Turn that into line and column.
function describeJsonError(error, text) {
  const message = String(error.message).replace(/\s+/g, ' ');
  if (/\(line \d+ column \d+\)/.test(message)) return message;
  const at = /position (\d+)/.exec(message);
  if (!at) return message;
  const before = text.slice(0, Number(at[1]));
  const line = before.split('\n').length;
  const column = before.length - before.lastIndexOf('\n');
  return `${message} (line ${line} column ${column})`;
}

function parseJson(text) {
  const clean = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  if (!clean.trim()) return { problem: 'file is empty' };
  try {
    return { value: JSON.parse(clean) };
  } catch (error) {
    return { problem: `invalid JSON: ${describeJsonError(error, clean)}` };
  }
}

// What each file has to be at the top level. Everything deeper is validateContent's job.
const SHAPES = {
  cast: (v) => (isObject(v) && Array.isArray(v.characters) ? null : 'expected an object with a "characters" array'),
  venues: (v) => (Array.isArray(v) ? null : 'expected a JSON array of venues'),
  calendar: (v) => (isObject(v) ? null : 'expected a JSON object'),
  reactions: (v) => (isObject(v) ? null : 'expected a JSON object'),
  lines: (v) => (isObject(v) ? null : 'expected a JSON object'),
  pack: (v) => (isObject(v) ? null : 'expected a JSON object (one pack per file)')
};

// raw = { cast: read, venues: read, ..., packs: [{ name, read }] } where read is { text } or { problem }.
function assemble(root, raw) {
  const problems = [];
  const decode = (file, read, shape) => {
    if (read.problem) { problems.push({ file, message: read.problem }); return undefined; }
    const parsed = parseJson(read.text);
    if (parsed.problem) { problems.push({ file, message: parsed.problem }); return undefined; }
    let value = parsed.value;
    // venues.json may also be written as { "venues": [...] } to leave room for notes.
    if (shape === 'venues' && isObject(value) && Array.isArray(value.venues)) value = value.venues;
    const wrong = SHAPES[shape](value);
    if (wrong) { problems.push({ file, message: wrong }); return undefined; }
    return value;
  };

  const loaded = {};
  for (const [key, file] of Object.entries(CONTENT_FILES)) loaded[key] = decode(file, raw[key], key);

  const packs = [];
  const packSources = [];
  const firstFileById = new Map();
  for (const { name, read } of raw.packs) {
    const file = `${PACKS_DIR}/${name}`;
    const pack = decode(file, read, 'pack');
    if (pack === undefined) continue;
    if (typeof pack.id === 'string') {
      if (firstFileById.has(pack.id)) {
        problems.push({ file, message: `pack id "${pack.id}" is already used by ${firstFileById.get(pack.id)}` });
        continue;
      }
      firstFileById.set(pack.id, file);
    }
    packs.push(pack);
    packSources.push({ file, id: typeof pack.id === 'string' ? pack.id : null });
  }

  if (problems.length) throw new ContentLoadError(problems);

  const { cast, venues, calendar, reactions, lines } = loaded;
  return {
    cast,
    content: { venues, calendar, reactions, lines, packs },
    sources: { root, ...CONTENT_FILES, packs: packSources }
  };
}

function packFileNames(entries) {
  return entries.filter((e) => e.isFile() && isPackFile(e.name)).map((e) => e.name).sort();
}

// A missing packs folder is an empty list of packs, not an error.
function listPacksSync(dir) {
  try {
    return packFileNames(fs.readdirSync(dir, { withFileTypes: true }));
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw new ContentLoadError([{ file: PACKS_DIR, message: `cannot list folder (${error.code ?? error.message})` }]);
  }
}

async function listPacksAsync(dir) {
  try {
    return packFileNames(await fsp.readdir(dir, { withFileTypes: true }));
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw new ContentLoadError([{ file: PACKS_DIR, message: `cannot list folder (${error.code ?? error.message})` }]);
  }
}

/**
 * Reads the cast seed and all scenario data under rootDir (default: the repo root).
 * @param {string | URL} [rootDir]
 * @returns {Promise<{ cast: object, content: { venues: object[], calendar: object, reactions: object, lines: object, packs: object[] }, sources: object }>}
 * @throws {ContentLoadError} naming every file that is missing, unreadable, not JSON, or the wrong shape.
 */
export async function loadAll(rootDir = REPO_ROOT) {
  const root = toRoot(rootDir);
  const keys = Object.keys(CONTENT_FILES);
  const names = await listPacksAsync(path.join(root, PACKS_DIR));
  const [fixed, packs] = await Promise.all([
    Promise.all(keys.map((key) => readAsync(path.join(root, CONTENT_FILES[key])))),
    Promise.all(names.map((name) => readAsync(path.join(root, PACKS_DIR, name))))
  ]);
  const raw = { packs: names.map((name, i) => ({ name, read: packs[i] })) };
  keys.forEach((key, i) => { raw[key] = fixed[i]; });
  return assemble(root, raw);
}

/** Same as loadAll, synchronously. */
export function loadAllSync(rootDir = REPO_ROOT) {
  const root = toRoot(rootDir);
  const raw = { packs: listPacksSync(path.join(root, PACKS_DIR)).map((name) => ({ name, read: readSync(path.join(root, PACKS_DIR, name)) })) };
  for (const [key, file] of Object.entries(CONTENT_FILES)) raw[key] = readSync(path.join(root, file));
  return assemble(root, raw);
}
