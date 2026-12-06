#!/usr/bin/env node
// Checks everything the Consequence Director reads: the cast seed and data/scenarios/**.
// It loads the files with server/content-loader.mjs and hands them to validateContent from
// server/director-core.mjs, which is where every rule lives (server/DIRECTOR.md is the contract).
//
//   node tools/director/validate-content.mjs [--quiet] [--pack <id>] [--simulate N [--samples K] [--strip-tags]] [--root <dir>]
//
//   --quiet        print only errors and the one-line result
//   --pack <id>    report on one pack: its counts, its errors and warnings (and any that name no file).
//                  The exit code then follows that pack alone, so one writer's pack can be clean while
//                  another's is still broken
//   --simulate N   play every scenario pack N times and report what happened (see simulate() below):
//                  beats per night, the most common beats, the beats that never fired and why, thrown
//                  errors, text that did not render, gendered words, ripples raised and answered
//   --samples K    with --simulate: print K random rendered lines per pack, to read for tone
//   --strip-tags   with --simulate: play with every tag removed from the cast (in memory only), to check
//                  that a night is full without the beats that lean on a tag
//   --root <dir>   read another checkout instead of this one
//
// Exit code: 0 clean (warnings allowed), 1 content errors (a file that does not load counts) or a
// simulation that threw or rendered bad text, 2 the tool could not run (bad arguments, no engine yet).
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadAll, ContentLoadError, REPO_ROOT, CONTENT_FILES } from '../../server/content-loader.mjs';

const ENGINE_FILE = 'server/director-core.mjs';
const ENGINE_URL = new URL('../../server/director-core.mjs', import.meta.url);

const HELP = `Usage: node tools/director/validate-content.mjs [options]

Validates data/cast_seed.json and data/scenarios/** against server/DIRECTOR.md.

  --quiet        only errors and the one-line result
  --pack <id>    report on one pack; the exit code follows that pack alone
  --simulate N   play every scenario pack N times: beats per night, most common beats,
                 beats that never fired and why, thrown errors, bad text, ripples
  --samples K    with --simulate: print K random rendered lines per pack
  --strip-tags   with --simulate: play with every cast tag removed (in memory only)
  --root <dir>   repo root to read (default: this checkout)
  --help         this text

Exit code: 0 clean, 1 content errors or a failed simulation, 2 could not run.`;

export class UsageError extends Error {}

export function parseArgs(argv) {
  const opts = { quiet: false, pack: null, simulate: null, samples: 0, stripTags: false, root: REPO_ROOT, help: false };
  const value = (flag, i) => {
    if (i >= argv.length || argv[i].startsWith('--')) throw new UsageError(`${flag} needs a value`);
    return argv[i];
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--quiet' || arg === '-q') opts.quiet = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--pack') opts.pack = value('--pack', ++i);
    else if (arg.startsWith('--pack=')) opts.pack = arg.slice('--pack='.length);
    else if (arg === '--root') opts.root = path.resolve(value('--root', ++i));
    else if (arg.startsWith('--root=')) opts.root = path.resolve(arg.slice('--root='.length));
    else if (arg === '--simulate' || arg.startsWith('--simulate=')) {
      const raw = arg === '--simulate' ? value('--simulate', ++i) : arg.slice('--simulate='.length);
      if (!/^[1-9]\d*$/.test(raw)) throw new UsageError(`--simulate needs a whole number of runs, got "${raw}"`);
      opts.simulate = Number(raw);
    } else if (arg === '--samples' || arg.startsWith('--samples=')) {
      const raw = arg === '--samples' ? value('--samples', ++i) : arg.slice('--samples='.length);
      if (!/^\d+$/.test(raw)) throw new UsageError(`--samples needs a whole number of lines, got "${raw}"`);
      opts.samples = Number(raw);
    } else if (arg === '--strip-tags') opts.stripTags = true;
    else throw new UsageError(`unknown argument "${arg}"`);
  }
  if (opts.pack === '') throw new UsageError('--pack needs a pack id');
  if (opts.simulate === null && (opts.samples || opts.stripTags)) throw new UsageError('--samples and --strip-tags only mean something with --simulate N');
  return opts;
}

// ---------------------------------------------------------------- counting

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const list = (v) => (Array.isArray(v) ? v : []);
const variants = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string').length : typeof v === 'string' ? 1 : 0);

function chatLines(entries) {
  let n = 0;
  for (const entry of list(entries)) {
    if (!isObject(entry)) continue;
    n += variants(entry.text);
    for (const reply of list(entry.replies)) {
      if (!isObject(reply)) continue;
      n += variants(reply.label) + chatLines(reply.then) + effectLines(reply.effects);
    }
  }
  return n;
}

const feedLines = (entries) => list(entries).reduce((n, entry) => n + (isObject(entry) ? variants(entry.caption) : 0), 0);

// Text that effects carry: a memory, a rumour, a moment's caption.
function effectLines(effects) {
  let n = 0;
  for (const effect of list(effects)) {
    if (!isObject(effect)) continue;
    if (effect.op === 'memory' || effect.op === 'rumor') n += variants(effect.text);
    if (effect.op === 'moment') n += variants(effect.caption);
  }
  return n;
}

// A beat, an intro or an outro: { beats, choices, options, lines }.
function countBeat(beat) {
  const c = { beats: 0, choices: 0, options: 0, lines: 0 };
  if (!isObject(beat)) return c;
  c.beats = 1;
  c.lines += variants(beat.narration) + chatLines(beat.chat) + feedLines(beat.feed) + effectLines(beat.effects);
  if (isObject(beat.choice)) {
    c.choices = 1;
    c.lines += variants(beat.choice.prompt);
    for (const option of list(beat.choice.options)) {
      if (!isObject(option)) continue;
      c.options += 1;
      c.lines += variants(option.label) + variants(option.narration) + chatLines(option.chat) + feedLines(option.feed) + effectLines(option.effects);
    }
  }
  return c;
}

// One pack. "beats" counts the beats array plus intro and outro when present; "lines" is every piece
// of written text in the pack (narration variants, chat, reply labels, captions, prompts, option
// labels, memories, rumours, moment captions, offer blurbs, phase narration).
export function countPack(pack) {
  const total = { beats: 0, choices: 0, options: 0, lines: 0 };
  if (!isObject(pack)) return total;
  const add = (c) => { for (const key of Object.keys(total)) total[key] += c[key]; };
  for (const beat of list(pack.beats)) add(countBeat(beat));
  for (const edge of ['intro', 'outro']) add(countBeat(pack[edge]));
  total.lines += variants(pack.offer?.blurbs);
  for (const phase of list(pack.phases)) total.lines += isObject(phase) ? variants(phase.narration) : 0;
  return total;
}

// Every string in an array, anywhere under a value: the line tables in lines.json.
function tableStats(value) {
  const stats = { tables: 0, lines: 0 };
  const walk = (v) => {
    if (Array.isArray(v)) {
      const n = variants(v);
      if (n) { stats.tables += 1; stats.lines += n; }
      for (const x of v) if (isObject(x) || Array.isArray(x)) walk(x);
    } else if (isObject(v)) for (const [k, x] of Object.entries(v)) if (!k.startsWith('_')) walk(x);
  };
  walk(value);
  return stats;
}

function reactionStats(reactions) {
  // A key that starts with "_" is a note for writers, not an event.
  const events = isObject(reactions?.events) ? Object.entries(reactions.events).filter(([type]) => !type.startsWith('_')).map(([, rule]) => rule) : [];
  let lines = 0;
  for (const rule of events) {
    if (!isObject(rule)) continue;
    for (const disposition of Object.values(isObject(rule.byDisposition) ? rule.byDisposition : {})) {
      if (isObject(disposition)) lines += variants(disposition.dialogue) + variants(disposition.thought);
    }
    for (const said of Object.values(isObject(rule.bystander) ? rule.bystander : {})) lines += variants(said);
    lines += variants(rule.memory);
  }
  return { events: events.length, lines };
}

export function countContent(cast, content, sources) {
  const packs = list(content.packs).map((pack, i) => ({
    id: typeof pack?.id === 'string' ? pack.id : `(pack ${i})`,
    kind: typeof pack?.kind === 'string' ? pack.kind : '?',
    file: sources?.packs?.[i]?.file ?? null,
    ...countPack(pack)
  }));
  const sum = (key) => packs.reduce((n, p) => n + p[key], 0);
  const calendar = isObject(content.calendar) ? content.calendar : {};
  return {
    characters: list(cast?.characters).length,
    venues: list(content.venues).length,
    calendar: { weekly: list(calendar.weekly).length, dates: list(calendar.dates).length, ranges: list(calendar.ranges).length },
    reactions: reactionStats(content.reactions),
    lineTables: tableStats(content.lines),
    packs,
    totals: { packs: packs.length, beats: sum('beats'), choices: sum('choices'), options: sum('options'), lines: sum('lines') }
  };
}

// ---------------------------------------------------------------- grouping issues by file

const GENERAL = '(general)';
const HEADS = {
  cast: 'cast', characters: 'cast', seed: 'cast',
  venues: 'venues', venue: 'venues',
  calendar: 'calendar',
  reactions: 'reactions', reaction: 'reactions',
  lines: 'lines'
};

// validateContent reports { path, message } where path says where in the content the problem is
// ("packs.house_party.beats.hp_aux_war.roles.b", "venues[3].spots", "lines.rsvp.yes[2]"). This finds
// the file that path lives in, without depending on the exact spelling: a file name anywhere in the
// path wins, then the first word, then any pack id or beat id that appears in it.
export function makeLocator(content, sources) {
  const packFiles = list(sources?.packs).map((p) => p.file);
  const fileByPackId = new Map();
  const fileByBeatId = new Map();
  list(content?.packs).forEach((pack, i) => {
    const file = packFiles[i] ?? null;
    if (!file || !isObject(pack)) return;
    if (typeof pack.id === 'string') fileByPackId.set(pack.id, file);
    for (const beat of [...list(pack.beats), pack.intro, pack.outro]) {
      if (isObject(beat) && typeof beat.id === 'string' && !fileByBeatId.has(beat.id)) fileByBeatId.set(beat.id, file);
    }
  });
  const fixedFiles = Object.keys(CONTENT_FILES).map((key) => sources?.[key] ?? CONTENT_FILES[key]);
  const named = [...fixedFiles, ...packFiles].map((file) => ({ file, base: path.posix.basename(file) }));

  return function fileFor(issuePath) {
    const text = String(issuePath ?? '');
    const byName = named.find(({ file }) => text.includes(file)) ?? named.find(({ base }) => text.includes(base));
    if (byName) return byName.file;
    const tokens = text.split(/[^A-Za-z0-9_-]+/).filter(Boolean);
    const head = tokens[0];
    if (head === 'packs' || head === 'pack') {
      const next = tokens[1];
      if (next !== undefined && fileByPackId.has(next)) return fileByPackId.get(next);
      if (next !== undefined && /^\d+$/.test(next) && packFiles[Number(next)]) return packFiles[Number(next)];
    } else if (head !== undefined && HEADS[head]) {
      const key = HEADS[head];
      return sources?.[key] ?? CONTENT_FILES[key];
    }
    for (const token of tokens) if (fileByPackId.has(token)) return fileByPackId.get(token);
    for (const token of tokens) if (fileByBeatId.has(token)) return fileByBeatId.get(token);
    return GENERAL;
  };
}

// -> [{ file, issues: [{ path, message }] }], files in loading order, the unplaced ones last.
export function groupIssues(issues, fileFor, order = []) {
  const groups = new Map();
  for (const issue of list(issues)) {
    const entry = isObject(issue) ? { path: String(issue.path ?? ''), message: String(issue.message ?? '') } : { path: '', message: String(issue) };
    const file = fileFor(entry.path);
    if (!groups.has(file)) groups.set(file, []);
    groups.get(file).push(entry);
  }
  const rank = (file) => (file === GENERAL ? Infinity : order.indexOf(file) === -1 ? order.length : order.indexOf(file));
  return [...groups.entries()]
    .map(([file, entries]) => ({ file, issues: entries }))
    .sort((a, b) => rank(a.file) - rank(b.file) || a.file.localeCompare(b.file));
}

// ---------------------------------------------------------------- printing

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function printGroups(log, title, label, groups) {
  const total = groups.reduce((n, g) => n + g.issues.length, 0);
  if (!total) return;
  log.gap();
  log(`${title} (${total})`);
  for (const group of groups) {
    log(`  ${group.file}`);
    for (const issue of group.issues) log(`    ${label} ${issue.path ? `${issue.path}: ` : ''}${issue.message}`);
  }
}

function printCounts(log, counts, sources, only) {
  const row = (name, file, what) => log(`  ${name.padEnd(10)}${String(file).padEnd(36)}${what}`);
  if (!only) {
    log('Content');
    row('cast', sources.cast, plural(counts.characters, 'character'));
    row('venues', sources.venues, plural(counts.venues, 'venue'));
    row('calendar', sources.calendar, `${plural(counts.calendar.dates, 'date')}, ${plural(counts.calendar.ranges, 'range')}, ${counts.calendar.weekly} weekly`);
    row('reactions', sources.reactions, `${plural(counts.reactions.events, 'event')}, ${plural(counts.reactions.lines, 'line')}`);
    row('lines', sources.lines, `${plural(counts.lineTables.tables, 'table')}, ${plural(counts.lineTables.lines, 'line')}`);
    log.gap();
  }
  const packs = only ? counts.packs.filter((p) => p.id === only) : counts.packs;
  if (!packs.length) { log('Packs: none yet (data/scenarios/packs has no pack files)'); return; }
  const idWidth = Math.max(4, ...packs.map((p) => p.id.length));
  const kindWidth = Math.max(4, ...packs.map((p) => p.kind.length));
  const line = (id, kind, beats, choices, options, lines, file) =>
    log(`  ${id.padEnd(idWidth)}  ${kind.padEnd(kindWidth)}  ${String(beats).padStart(5)}  ${String(choices).padStart(7)}  ${String(options).padStart(7)}  ${String(lines).padStart(5)}  ${file}`);
  log('Packs');
  line('pack', 'kind', 'beats', 'choices', 'options', 'lines', 'file');
  for (const p of packs) line(p.id, p.kind, p.beats, p.choices, p.options, p.lines, p.file ?? '');
  if (!only) line('total', '', counts.totals.beats, counts.totals.choices, counts.totals.options, counts.totals.lines, plural(counts.totals.packs, 'pack'));
}

// ---------------------------------------------------------------- --simulate

// Plays the content for real and reports what happened. Nothing here is a rule: the engine decides
// what fires. The simulator only drives the public API the way a player would and keeps count.
//
// For every scenario pack it plays `runs` nights, grouped into seasons: one save per eligible player
// in turn, a different seed each, several nights in a row so memories, cooldowns and relationships
// carry over. Half the nights are ordinary ones (the offer tag with the most days); the rest visit
// every other offer tag and every day tag the pack's beats ask for, jumping to the date with jumpTo.
// Between nights the days pass with passTime and nextDay. Then one or two saves walk the whole
// calendar, a slot at a time with a night out most weeks, which is what exercises the ambient pack,
// the overlays and the long arcs.
//
// Choices and quick replies are answered at random from a seeded generator, so the same arguments
// give the same report. Purely even picks almost never walk a long arc (three particular answers in a
// row is one chance in 27), so each save also has a habit: half the time it takes the first option, or
// the last, and otherwise any. A third of the saves have no habit at all.
const SIM_LIMITS = { callsPerNight: 600, replyChance: 0.75, samplePool: 500, tourGapDays: 5, shownIssues: 12, fullProbes: 40, probeEvery: 8, habitChance: 0.5 };
const HABITS = ['first', 'any', 'last'];
const TEXT_KEYS = ['text', 'caption', 'prompt', 'label', 'blurb'];
const BROKEN_TEXT = [[/[{}]/, 'a brace'], [/\bundefined\b/, '"undefined"'], [/\bNaN\b/, '"NaN"'], [/\[object /, '"[object"']];

const sumOf = (counts) => Object.values(counts).reduce((n, x) => n + x, 0);
const bump = (counts, key, by = 1) => { counts[key] = (counts[key] ?? 0) + by; };
const average = (values) => (values.length ? values.reduce((n, x) => n + x, 0) / values.length : 0);
const fixed1 = (n) => (Math.round(n * 10) / 10).toFixed(1);
const topKeys = (counts, n = 3) => Object.entries(counts).sort((x, y) => y[1] - x[1]).slice(0, n).map(([key, count]) => `${key} ${count}x`).join(', ');

function walkStrings(node, visit, key = null) {
  if (typeof node === 'string') visit(key, node);
  else if (Array.isArray(node)) for (const item of node) walkStrings(item, visit, key);
  else if (isObject(node)) for (const [k, value] of Object.entries(node)) walkStrings(value, visit, k);
}

/**
 * Plays every scenario pack `runs` times and returns the report. With `log` it also prints it.
 *   only       a pack id: print that pack alone, and take `ok` from that pack alone
 *   stripTags  play with every tag removed from the cast (in memory), to show a night is full without them
 *   samples    print this many random rendered lines per pack
 * Returns { ok, implemented: true, runs, packs: { id: stats }, neverFired: [{ id, pack, reason }],
 *           errors: [...], badText: [...], ripples: { tag: { raised, answered } }, seconds }.
 */
export function simulate({ runs, only = null, cast, content, engine, log = null, stripTags = false, samples = 0, seed = 1 }) {
  const say = log ?? (() => {});
  const gap = () => log?.gap?.();
  const startedAt = Date.now();
  const playCast = stripTags ? { ...cast, characters: cast.characters.map((c) => ({ ...c, tags: [] })) } : cast;

  // What the engine tells us while it plays: every rendered line (with the beat it came from) and
  // every slot it could not fill.
  const call = { beats: [], last: null };
  const issues = [];
  let director;
  try {
    director = engine.createDirector({
      cast: playCast, content,
      rewrite: (kind, text, context) => { heard(kind, text, context); return text; },
      onIssue: (issue) => { issues.push(issue); },
    });
  } catch (error) {
    gap();
    say(`--simulate ${runs}: cannot play, ${error?.message ?? error}`);
    return { ok: false, implemented: true, runs, packs: {}, neverFired: [], errors: [{ pack: null, message: String(error?.message ?? error) }], badText: [], ripples: {}, seconds: 0 };
  }
  const eng = director.engine;
  const { index } = eng;
  const players = eng.cast.eligiblePlayerIds();
  const lastDay = index.calendar.end - index.calendar.start;
  const dayTags = (day) => engine.dayInfo(eng, day).tags;
  const isoOfDay = (day) => engine.dayInfo(eng, day).iso;

  // A small generator of our own, so the simulator's picks never touch a save's rng.
  let simRng = engine.hash32('simulate', seed, runs);
  const roll = () => { const [next, value] = engine.mulberry32(simRng); simRng = next; return value; };
  const pickFrom = (items) => items[Math.floor(roll() * items.length)];
  const pickOption = (options) => {
    if (where.habit !== 'any' && roll() < SIM_LIMITS.habitChance) return where.habit === 'first' ? options[0] : options[options.length - 1];
    return pickFrom(options);
  };

  // ---- what is being counted
  const stats = Object.fromEntries(content.packs.map((pack) => [pack.id, {
    id: pack.id, kind: pack.kind, beats: (pack.beats ?? []).length, fired: {}, total: 0,
    nights: [], runs: 0, tourNights: 0, players: new Set(), seeds: new Set(), tags: {}, notOffered: 0,
    ripples: {}, minis: {}, days: 0, slots: 0,
  }]));
  const ripples = Object.fromEntries(engine.RIPPLE_TAGS.map((tag) => [tag, { raised: 0, answered: 0, by: {} }]));
  const unfired = new Set(Object.keys(index.beats));
  const diag = new Map();
  const errors = [];
  const bad = new Map();
  const pools = new Map();
  const questions = [];
  const where = { pack: null, seed: null, player: null, state: null, night: null, habit: 'any' };
  const gendered = new RegExp(`\\b(${engine.GENDERED_WORDS.join('|')})\\b`, 'i');
  const nightPackOf = (entry) => (['overlay', 'ripple'].includes(entry.pack.kind) || entry.pack.id === where.pack);

  function heard(kind, text, context) {
    const entry = context?.beatId ? index.beats[context.beatId] : null;
    if (!entry) return;
    if (!call.beats.includes(entry.id)) call.beats.push(entry.id);
    call.last = entry.id;
    const pool = pools.get(entry.pack.id) ?? pools.set(entry.pack.id, { seen: 0, lines: [] }).get(entry.pack.id);
    const line = { beatId: entry.id, kind, text, from: context.from ? eng.cast.firstName(context.from) : null };
    pool.seen += 1; // reservoir sampling: every line has the same chance of being kept
    if (pool.lines.length < SIM_LIMITS.samplePool) pool.lines.push(line);
    else if (roll() < SIM_LIMITS.samplePool / pool.seen) pool.lines[Math.floor(roll() * SIM_LIMITS.samplePool)] = line;
  }

  function noteFired(id) {
    const entry = index.beats[id];
    const mine = stats[entry.pack.id];
    bump(mine.fired, id);
    mine.total += 1;
    unfired.delete(id);
    if (entry.beat.ripple && ripples[entry.beat.ripple]) {
      ripples[entry.beat.ripple].answered += 1;
      bump(ripples[entry.beat.ripple].by, id);
    }
    const night = where.night;
    const info = where.pack ? index.scenarios[where.pack] : null;
    if (!night || !nightPackOf(entry) || id === info?.intro?.id || id === info?.outro?.id) return;
    night.beats += 1;
    bump(night.from, entry.pack.kind === 'overlay' || entry.pack.kind === 'ripple' ? entry.pack.id : 'own');
  }

  function noteBad(beatId, why, text) {
    const entry = beatId ? index.beats[beatId] : null;
    const pack = entry?.pack.id ?? where.pack ?? null;
    const key = `${pack}|${beatId}|${why}`;
    const found = bad.get(key);
    if (found) found.count += 1;
    else bad.set(key, { pack, beatId: beatId ?? null, why, text, count: 1, seed: where.seed, player: where.player });
  }

  function checkText(key, text, beatId) {
    for (const [pattern, what] of BROKEN_TEXT) if (pattern.test(text)) noteBad(beatId, what, text);
    if (!TEXT_KEYS.includes(key)) return;
    if (!text.trim()) noteBad(beatId, 'an empty line', text);
    const word = gendered.exec(text);
    if (word) noteBad(beatId, `the gendered word "${word[1]}"`, text);
  }

  // After every call into the director: count the beats it played and read everything it said.
  // `origin` is the beat whose choice or reply the call answered: its lines are not a new beat.
  function settle(outputs, origin = null) {
    for (const id of call.beats) if (id !== origin) noteFired(id);
    for (const out of outputs ?? []) {
      const beatId = (typeof out.beatId === 'string' && index.beats[out.beatId] ? out.beatId : null) ?? out.choice?.beatId ?? call.last;
      if (out.type === 'ripple' && ripples[out.tag]) {
        ripples[out.tag].raised += 1;
        if (where.pack) bump(stats[where.pack].ripples, out.tag);
      }
      if (out.type === 'mini' && where.pack) bump(stats[where.pack].minis, out.game);
      if (out.type === 'choice' && where.night) where.night.choices += 1;
      if (out.type === 'chat' && out.message?.replies?.length && !out.message.answered) {
        questions.push({ threadId: out.threadId, messageId: out.message.id, replies: out.message.replies });
      }
      walkStrings(out, (key, text) => checkText(key, text, beatId));
    }
    for (const issue of issues.splice(0)) noteBad(issue.beatId ?? call.last, `${issue.kind} (${issue.slot ?? issue.name})`, '');
    checkDriver(call.last);
    call.beats = [];
    call.last = null;
  }

  // Ground rule 5, watched while the nights play: whoever holds the prop that marks tonight's sober
  // driver is sober, after every call, so no beat about getting in their car can be about a drunk one.
  function checkDriver(beatId) {
    const state = where.state;
    for (const [id, props] of Object.entries(state?.scenario?.props ?? {})) {
      if (props[engine.RIDE_PROP] === undefined || !(state.chars[id].drunk > engine.SOBER_MAX)) continue;
      noteBad(beatId, 'a sober driver who has been drinking', `${eng.cast.firstName(id)} holds "${engine.RIDE_PROP}" with drunk ${state.chars[id].drunk}`);
    }
  }

  // A thrown error ends the save it happened in: it is reported with enough to replay it.
  function attempt(what, work) {
    try {
      work();
      return true;
    } catch (error) {
      const state = where.state;
      errors.push({
        pack: where.pack, during: what, seed: where.seed, player: where.player,
        day: state ? isoOfDay(Math.min(state.clock.day, lastDay)) : null,
        message: `${error?.code ? `${error.code}: ` : ''}${error?.message ?? error}`,
        at: String(error?.stack ?? '').split('\n')[1]?.trim() ?? '',
      });
      call.beats = [];
      call.last = null;
      issues.length = 0;
      questions.length = 0;
      return false;
    }
  }

  // The player answers most questions in their chats, at random.
  function answerQuestions(state) {
    while (questions.length) {
      const question = questions.shift();
      if (roll() >= SIM_LIMITS.replyChance) continue;
      const message = state.threads[question.threadId]?.messages.find((m) => m.id === question.messageId);
      if (!message || message.answered) continue;
      const reply = pickOption(question.replies);
      settle(director.sendChat(state, { threadId: question.threadId, replyId: reply.id, messageId: question.messageId }), message.ctx?.beatId ?? null);
    }
  }

  // ---- why a beat did not fire: the engine's own checks, asked one at a time, on a save that is put back afterwards
  const diagOf = (id) => diag.get(id) ?? diag.set(id, { chances: 0, seen: 0, phase: 0, after: 0, pet: 0, cooldown: 0, named: {}, when: {}, roles: {}, recall: 0, ok: 0 }).get(id);

  function failedWhen(run, when) {
    const failed = [];
    for (const [key, value] of Object.entries(when ?? {})) {
      if (key.startsWith('_') || engine.whenHolds(run, { [key]: value }, () => true)) continue;
      if (key === 'world') for (const stat of Object.keys(value)) { if (!engine.whenHolds(run, { world: { [stat]: value[stat] } })) failed.push(`world.${stat}`); }
      else if (key === 'flags' || key === 'notFlags') for (const flag of [].concat(value)) { if (!engine.whenHolds(run, { [key]: [flag] })) failed.push(`${key}.${flag}`); }
      else failed.push(key);
    }
    return failed;
  }

  // The whole beat could not be cast: the first role that cannot be filled after the ones before it.
  function firstUncastRole(run, entry, prebound) {
    const names = Object.keys(entry.beat.roles ?? {});
    for (let n = 1; n < names.length; n += 1) {
      const roles = Object.fromEntries(names.slice(0, n).map((name) => [name, entry.beat.roles[name]]));
      if (!engine.castRoles(run, { roles }, prebound, entry.props)) return names[n - 1];
    }
    return names.at(-1) ?? '(none)';
  }

  function probe(run, entry, { phaseId = null, night = false, prebound = null } = {}) {
    const { beat } = entry;
    const { state } = run;
    const d = diagOf(entry.id);
    // Casting is the slow part of the engine, so a beat that keeps failing is only asked now and then.
    d.chances += 1;
    if (d.seen >= SIM_LIMITS.fullProbes && d.chances % SIM_LIMITS.probeEvery) return;
    d.seen += 1;
    if (night) {
      const phases = [].concat(beat.phase ?? []);
      if (phaseId !== null && phases.length && !phases.includes(phaseId)) { d.phase += 1; return; }
      if (beat.after && !state.scenario.fired[beat.after]) { d.after += 1; return; }
    }
    if ((state.cooldowns[beat.id] ?? 0) > state.clock.day) { d.cooldown += 1; return; }
    if (beat.tags?.includes('pet') && !engine.petPresent(run)) { d.pet += 1; return; }
    if (!engine.slotsOk(run, entry)) { for (const name of entry.uses.length ? entry.uses : ['a prop']) bump(d.named, name); return; }
    const failed = failedWhen(run, beat.when);
    if (failed.length) { for (const key of failed) bump(d.when, key); return; }
    const rng = state.rng;
    const roles = engine.castRoles(run, beat, prebound, entry.props);
    if (!roles) bump(d.roles, firstUncastRole(run, entry, prebound));
    else if (beat.recall && !engine.recallMemory(run, beat.recall, roles)) d.recall += 1;
    else d.ok += 1;
    state.rng = rng;
  }

  const joins = (overlay, kind) => overlay.into === 'any' || [].concat(overlay.into ?? []).includes(kind);

  // Before a beat is drawn: could each beat that has never fired be drawn right now?
  function probeNight(state, pack) {
    if (!unfired.size) return;
    const sc = state.scenario;
    let phaseIndex = sc.phaseIndex;
    if (sc.beatsLeft <= 0) {
      if (phaseIndex >= pack.phases.length - 1) return;
      phaseIndex += 1;
    }
    const phase = pack.phases[phaseIndex];
    const minutes = state.clock.minutes;
    state.clock.minutes += phase.minutesPerBeat ?? 20; // the clock the next draw will see
    const run = engine.beginRun(eng, state);
    const pending = new Map(sc.ripples.map((ripple) => [ripple.tag, ripple.about ?? null]));
    const look = (entry) => {
      if (!unfired.has(entry.id)) return;
      if (!entry.beat.ripple) probe(run, entry, { phaseId: phase.id, night: true });
      else if (pending.has(entry.beat.ripple)) probe(run, entry, { night: true, prebound: pending.get(entry.beat.ripple) });
    };
    try {
      for (const entry of index.scenarios[pack.id].entries) look(entry);
      for (const overlay of index.overlays) if (joins(overlay.pack, pack.kind)) for (const entry of overlay.entries) look(entry);
      if (pending.size) for (const entry of index.ripple) look(entry);
    } finally {
      state.clock.minutes = minutes;
    }
  }

  function probeAmbient(state) {
    if (!unfired.size || state.scenario) return;
    const run = engine.beginRun(eng, state);
    for (const entry of index.ambient) if (unfired.has(entry.id) && !entry.beat.ripple) probe(run, entry);
  }

  // ---- playing
  function playNight(state, pack, { tour = false, tag = null } = {}) {
    const mine = stats[pack.id];
    const night = { beats: 0, from: {}, choices: 0, slots: 0, planned: 0, shutdown: false, world: null, heatPeak: 0, energyPeak: 0, tags: dayTags(state.clock.day) };
    Object.assign(where, { pack: pack.id, night });
    if (tour) mine.tourNights += 1; else mine.runs += 1;
    mine.players.add(where.player);
    mine.seeds.add(where.seed);
    if (tag) bump(mine.tags, tag);
    if (!director.tonight(state).some((offer) => offer.scenarioId === pack.id)) mine.notOffered += 1;
    const ok = attempt(`a night of ${pack.id}`, () => {
      settle(director.startScenario(state, pack.id));
      night.planned = state.scenario.phaseBeats.reduce((n, x) => n + x, 0);
      for (let calls = 0; state.scenario; calls += 1) {
        if (calls > SIM_LIMITS.callsPerNight) throw new Error(`the night had not ended after ${SIM_LIMITS.callsPerNight} calls`);
        answerQuestions(state);
        const sc = state.scenario;
        night.slots = Math.max(night.slots, sc.beatCount);
        night.shutdown ||= Boolean(sc.flags.shutdown);
        night.heatPeak = Math.max(night.heatPeak, state.world.houseHeat);
        if (sc.choice) {
          const origin = sc.choice.beatId;
          settle(director.choose(state, pickOption(sc.choice.options).id), origin);
        } else {
          probeNight(state, pack);
          settle(director.advance(state));
        }
      }
      answerQuestions(state);
      probeAmbient(state); // the morning after
      night.world = state.lastNight?.world ?? null;
      night.energyPeak = state.lastNight?.energyPeak ?? 0;
    });
    if (ok) mine.nights.push(night);
    for (const s of Object.values(stats)) if (s.kind === 'ambient') s.days += 1; // the night ends on the next morning
    Object.assign(where, { pack: null, night: null });
    return ok;
  }

  // One slot of the day, between nights.
  function passSlot(state, method = 'passTime') {
    const before = state.clock.day;
    const ok = attempt(method, () => {
      settle(director[method](state));
      answerQuestions(state);
      probeAmbient(state);
    });
    const ambient = Object.values(stats).filter((s) => s.kind === 'ambient');
    for (const s of ambient) {
      s.slots += method === 'nextDay' ? 4 : 1;
      s.days += state.clock.day - before;
    }
    return ok;
  }

  // From this morning to the evening of `target`: the days in between pass, or are jumped when far off.
  function goToEvening(state, target) {
    if (target > lastDay) return false;
    const away = target - state.clock.day;
    if (away > 0 && away <= 2) { for (let i = 0; i < away; i += 1) if (!passSlot(state, 'nextDay')) return false; }
    if (away > 2) {
      if (!passSlot(state, 'nextDay')) return false;
      if (state.clock.day < target && !attempt('jumpTo', () => settle(director.jumpTo(state, isoOfDay(target))))) return false;
    }
    while (state.clock.day === target && state.clock.minutes < 1080) if (!passSlot(state)) return false;
    return state.clock.day === target;
  }

  function newSave(playerId, saveSeed, habit = 'any') {
    const state = director.newGame({ playerId, seed: saveSeed });
    Object.assign(where, { state, seed: saveSeed, player: playerId, pack: null, night: null, habit });
    return state;
  }

  // Everything a save remembers is text too.
  function checkSave(state) {
    for (const memory of state.memories) checkText('text', memory.text, null);
    for (const rumor of state.rumors) checkText('text', rumor.text, rumor.beatId ?? null);
  }

  // The tags a pack's nights should be seen on, and the days each one can be played.
  function targetsOf(pack) {
    const offerOnly = !pack.offer.tags.length;
    const offered = (day) => offerOnly || pack.offer.tags.some((tag) => dayTags(day).includes(tag));
    const days = [];
    for (let day = 0; day <= lastDay; day += 1) if (offered(day)) days.push(day);
    const asked = [pack.intro, pack.outro, ...(pack.beats ?? [])].flatMap((beat) => [].concat(beat?.when?.dayTags ?? []));
    const tags = [...new Set([...(offerOnly ? ['any'] : pack.offer.tags), ...asked])];
    const byTag = Object.fromEntries(tags.map((tag) => [tag, days.filter((day) => dayTags(day).includes(tag))]));
    const reachable = tags.filter((tag) => byTag[tag].length).sort((x, y) => byTag[y].length - byTag[x].length);
    return { offerOnly, days, byTag, ordinary: reachable[0] ?? null, special: reachable.slice(1), unreachable: tags.filter((tag) => !byTag[tag].length) };
  }

  function playSeasons(pack, packIndex) {
    const mine = stats[pack.id];
    const targets = targetsOf(pack);
    mine.unreachable = targets.unreachable;
    if (!targets.days.length) { mine.note = 'none of its offer tags is on the calendar: it was never played'; return; }
    // Count how many non-overlapping plays fit in one school year (multi-day packs advance via phase.at).
    const maxAt = Math.max(0, ...(pack.phases ?? []).map((p) => p.at ?? 0));
    const span = Math.max(1, pack.days ?? 1, Math.floor(maxAt / 1440) + 1);
    let maxPerSeason = 0;
    let nextFreeDay = -1;
    for (const d of targets.days) {
      if (d >= nextFreeDay) { maxPerSeason += 1; nextFreeDay = d + span + 1; }
    }
    const minSeasons = Math.ceil(runs / Math.max(1, maxPerSeason));
    const seasons = Math.min(runs, Math.max(players.length, minSeasons));
    let special = 0;
    for (let s = 0; mine.runs < runs && s < runs * 2; s += 1) {
      const remaining = runs - mine.runs;
      const leftSeasons = Math.max(1, seasons - s);
      const nights = s < seasons ? Math.min(remaining, Math.ceil(remaining / leftSeasons)) : Math.min(remaining, Math.max(1, maxPerSeason));
      const wanted = [];
      for (let n = 0; n < nights; n += 1) {
        const useSpecial = targets.special.length && (mine.runs + wanted.length) % 2 === 1;
        wanted.push(useSpecial ? targets.special[special++ % targets.special.length] : targets.ordinary);
      }
      const state = newSave(players[(s + packIndex) % players.length], seed + packIndex * 100 + s, HABITS[s % HABITS.length]);
      const beforeRuns = mine.runs;
      while (wanted.length) {
        // The next night is whichever wanted tag comes up first on the calendar.
        const today = state.clock.day;
        let next = null;
        wanted.forEach((tag, i) => {
          const day = targets.byTag[tag].find((d) => d >= today);
          if (day !== undefined && (!next || day < next.day)) next = { i, tag, day };
        });
        if (!next) {
          const day = targets.days.find((d) => d >= today);
          if (day === undefined) { if (s >= seasons) mine.note = 'the calendar ran out before every run was played'; break; }
          next = { i: 0, tag: targets.ordinary, day };
        }
        wanted.splice(next.i, 1);
        if (!goToEvening(state, next.day)) break;
        if (!playNight(state, pack, { tag: next.tag })) break;
      }
      checkSave(state);
      if (mine.runs === beforeRuns) break;
    }
  }

  // One save, the whole calendar: every slot of every day, and a night out most weeks.
  function playTour(playerId, saveSeed, habits) {
    const state = newSave(playerId, saveSeed, habits[0]);
    let lastNight = -SIM_LIMITS.tourGapDays;
    while (state.clock.day <= lastDay) {
      const today = state.clock.day;
      where.habit = habits[Math.min(habits.length - 1, Math.floor((today / (lastDay + 1)) * habits.length))];
      while (state.clock.day === today && state.clock.minutes < 1080) if (!passSlot(state)) return;
      if (state.clock.day !== today) continue;
      const offers = director.tonight(state);
      const due = offers.length && (today - lastNight >= SIM_LIMITS.tourGapDays || offers.some((offer) => offer.special));
      if (due) {
        const offer = offers.find((o) => o.special) ?? pickFrom(offers);
        lastNight = today;
        if (!playNight(state, index.scenarios[offer.scenarioId].pack, { tour: true })) return;
      } else if (!passSlot(state, roll() < 0.3 ? 'nextDay' : 'passTime')) return;
      while (state.clock.day === today) if (!passSlot(state)) return;
    }
    checkSave(state);
  }

  const scenarioPacks = index.scenarioPacks;
  const played = only && scenarioPacks.some((pack) => pack.id === only) ? scenarioPacks.filter((pack) => pack.id === only) : scenarioPacks;
  played.forEach((pack) => playSeasons(pack, scenarioPacks.indexOf(pack)));
  const tours = scenarioPacks.length ? (runs >= 20 ? 2 : 1) : 0;
  // The tours are for the long arcs, so they are played by people who start the year single, and the
  // second one changes its habit halfway: it says yes to everything, then no.
  const unattached = players.filter((id) => !eng.cast.isProtected(id));
  const tourPlayers = unattached.length ? unattached : players;
  const TOUR_HABITS = [['first', 'any'], ['first', 'last']];
  for (let t = 0; t < tours; t += 1) playTour(tourPlayers[(t * 2) % tourPlayers.length], seed + 9000 + t, TOUR_HABITS[t % TOUR_HABITS.length]);

  // ---- the report
  const packPhases = (pack) => (pack.phases ?? []).map((phase) => phase.id);
  function reasonFor(entry) {
    const { beat, pack } = entry;
    const d = diag.get(entry.id);
    if (!d?.seen) {
      if (beat.ripple) return ripples[beat.ripple]?.raised ? `${beat.ripple} was raised, but never while this beat was being watched` : `${beat.ripple} was never raised`;
      if (pack.kind === 'overlay') return 'no night of a kind it draws into was played';
      return 'its pack was never played';
    }
    const detail = [
      d.phase && `phase ${d.phase}`, d.after && `after ${d.after}`, d.cooldown && `cooldown ${d.cooldown}`, d.pet && `pet ${d.pet}`,
      sumOf(d.named) && `named ${sumOf(d.named)}`, sumOf(d.when) && `when ${sumOf(d.when)}`, sumOf(d.roles) && `roles ${sumOf(d.roles)}`,
      d.recall && `recall ${d.recall}`, d.ok && `castable ${d.ok}`,
    ].filter(Boolean).join(', ');
    const tail = ` [checked ${d.seen} of ${d.chances} chances: ${detail}]`;
    if (d.ok) return `could be cast ${d.ok}x and was never drawn${beat.ripple ? ': a heavier answer won every time' : `: weight ${beat.weight ?? 1} is low for its phase`}${tail}`;
    const blockers = [
      ['roles', sumOf(d.roles)], ['when', sumOf(d.when)], ['recall', d.recall], ['after', d.after], ['named', sumOf(d.named)], ['pet', d.pet], ['cooldown', d.cooldown],
    ].sort((x, y) => y[1] - x[1]);
    const [top, count] = blockers[0];
    if (!count) {
      const phases = [].concat(beat.phase ?? []);
      const known = pack.kind === 'overlay' ? scenarioPacks.filter((p) => joins(pack, p.kind)).flatMap(packPhases) : packPhases(pack);
      const missing = phases.filter((id) => !known.includes(id));
      return `${missing.length ? `phase missing: no phase "${missing.join('", "')}" in ${pack.kind === 'overlay' ? 'the nights it joins' : 'its pack'}` : `phase missing: the night never reached ${phases.join(' or ')} with it still unplayed`}${tail}`;
    }
    const why = {
      roles: () => `roles could not be cast: ${topKeys(d.roles)}`,
      when: () => `when never true: ${topKeys(d.when)}`,
      recall: () => 'roles were cast but there was no memory to recall',
      after: () => `needs ${beat.after} first, and that had not happened`,
      named: () => `someone it names was missing or was the player: ${topKeys(d.named)}`,
      pet: () => 'the pet was not there',
      cooldown: () => 'always on cooldown',
    }[top]();
    return `${why}${tail}`;
  }

  const neverFired = [...unfired].map((id) => index.beats[id]).map((entry) => ({ id: entry.id, pack: entry.pack.id, reason: reasonFor(entry) }));
  const badText = [...bad.values()];
  const shownPacks = content.packs.filter((pack) => !only || pack.id === only);
  const mineOnly = (found) => found.filter((item) => !only || item.pack === only || item.pack === null);
  const failing = { errors: mineOnly(errors), badText: mineOnly(badText) };
  const seconds = (Date.now() - startedAt) / 1000;
  const report = {
    ok: !failing.errors.length && !failing.badText.length, implemented: true, runs, tours, stripTags,
    packs: stats, neverFired, errors, badText, ripples, seconds,
  };
  if (!log) return report;

  const pct = (n, of) => (of ? `${Math.round((100 * n) / of)}%` : '0%');
  const lines = (title, rows) => { if (rows.length) { say(`  ${title}`); for (const row of rows) say(`    ${row}`); } };
  const topBeats = (mine, of, unit) => Object.entries(mine.fired).sort((x, y) => y[1] - x[1]).slice(0, 10)
    .map(([id, n]) => `${String(n).padStart(5)}  ${id}${of ? `  (${pct(n, of)} of ${unit})` : ''}`);
  const neverOf = (packId) => neverFired.filter((item) => item.pack === packId).map((item) => `${item.id}: ${item.reason}`);
  const rippleRow = (tag, raised) => `${tag}: raised ${raised}x${ripples[tag].answered ? `, answered ${ripples[tag].answered}x in all (${topKeys(ripples[tag].by, 4)})` : ', never answered'}`;

  gap();
  say(`Simulation: ${plural(runs, 'run')} of each scenario pack over ${plural(Math.min(runs, players.length), 'save')}, then ${plural(tours, 'calendar tour')}${stripTags ? ' (every cast tag stripped)' : ''}${only ? `; showing ${only}` : ''}`);

  for (const pack of shownPacks) {
    const mine = stats[pack.id];
    const never = neverOf(pack.id);
    gap();
    if (index.scenarios[pack.id]) {
      const nights = mine.nights;
      const beats = nights.map((n) => n.beats);
      say(`${pack.id} (${pack.kind}): ${plural(mine.runs, 'run')}${mine.tourNights ? ` + ${mine.tourNights} on the calendar tours` : ''}, ${plural(mine.players.size, 'player')}, ${plural(mine.seeds.size, 'seed')}`);
      if (mine.note) say(`  note: ${mine.note}`);
      if (nights.length) {
        const from = {};
        for (const night of nights) for (const [key, n] of Object.entries(night.from)) bump(from, key, n);
        const others = Object.entries(from).filter(([key]) => key !== 'own').map(([key, n]) => `${key} ${fixed1(n / nights.length)}`).join(', ');
        const world = (stat) => Math.round(average(nights.filter((n) => n.world).map((n) => n.world[stat])));
        const peak = (key) => `${Math.round(average(nights.map((n) => n[key])))} (max ${Math.max(...nights.map((n) => n[key]))})`;
        say(`  beats per night   avg ${fixed1(average(beats))} (min ${Math.min(...beats)}, max ${Math.max(...beats)}); slots planned avg ${fixed1(average(nights.map((n) => n.planned)))}, played avg ${fixed1(average(nights.map((n) => n.slots)))}`);
        say(`  where they came from   this pack ${fixed1((from.own ?? 0) / nights.length)}${others ? `, ${others}` : ''}`);
        say(`  choices per night avg ${fixed1(average(nights.map((n) => n.choices)))}`);
        say(`  the room          houseHeat peak avg ${peak('heatPeak')}, partyEnergy peak avg ${peak('energyPeak')}; shut down early ${nights.filter((n) => n.shutdown).length} of ${nights.length}`);
        say(`  world at the end  houseHeat avg ${world('houseHeat')}, partyEnergy avg ${world('partyEnergy')}, mess avg ${world('mess')}, drama avg ${world('drama')}`);
        const everyTag = [...new Set([...Object.keys(mine.tags), ...(mine.unreachable ?? [])])];
        const seenOn = (tag) => nights.filter((n) => n.tags.includes(tag)).length;
        say(`  day tags played   ${everyTag.map((tag) => `${tag} ${seenOn(tag)}`).join(', ')}${mine.unreachable?.length ? `  (never on a day it is offered: ${mine.unreachable.join(', ')})` : ''}`);
        if (mine.notOffered) say(`  not on the tonight() menu on ${mine.notOffered} of the days it was played (offer.when)`);
        if (Object.keys(mine.minis).length) say(`  mini-games offered   ${Object.entries(mine.minis).map(([game, n]) => `${game} ${n}`).join(', ')}`);
        lines('ripples on its nights', engine.RIPPLE_TAGS.map((tag) => rippleRow(tag, mine.ripples[tag] ?? 0)));
        lines('ten most common beats', topBeats(mine, nights.length, 'nights'));
      }
    } else if (pack.kind === 'overlay') {
      const joined = Object.values(stats).flatMap((s) => (index.scenarios[s.id] && joins(pack, s.kind) ? s.nights : []));
      const got = joined.map((n) => n.from[pack.id] ?? 0);
      say(`${pack.id} (overlay): joined ${plural(joined.length, 'night')}, share ${pack.share ?? 0}`);
      if (joined.length) say(`  beats per night   avg ${fixed1(average(got))} (max ${Math.max(...got)}), ${pct(got.reduce((n, x) => n + x, 0), joined.reduce((n, x) => n + x.beats, 0))} of all beats on those nights`);
      lines('ten most common beats', topBeats(mine, joined.length, 'nights'));
    } else if (pack.kind === 'ambient') {
      say(`${pack.id} (ambient): ${plural(mine.days, 'day')} passed, ${mine.total} beats played${mine.days ? `, avg ${fixed1(mine.total / mine.days)} a day` : ''}`);
      lines('ten most common beats', topBeats(mine, 0, ''));
    } else {
      say(`${pack.id} (ripple): ${mine.total} answers played`);
      lines('ripples', engine.RIPPLE_TAGS.map((tag) => rippleRow(tag, ripples[tag].raised)));
      lines('ten most common beats', topBeats(mine, 0, ''));
    }
    lines(`never fired (${never.length} of ${mine.beats + (pack.intro ? 1 : 0) + (pack.outro ? 1 : 0)})`, never);
    if (!never.length) say('  never fired: none');
    const myErrors = errors.filter((e) => e.pack === pack.id);
    const myBad = badText.filter((b) => b.pack === pack.id);
    say(`  thrown errors: ${myErrors.length || 'none'}`);
    for (const e of myErrors.slice(0, SIM_LIMITS.shownIssues)) say(`    seed ${e.seed}, player ${e.player}, ${e.day}, during ${e.during}: ${e.message}${e.at ? ` (${e.at})` : ''}`);
    say(`  bad text: ${myBad.length || 'none'}`);
    for (const b of myBad.slice(0, SIM_LIMITS.shownIssues)) say(`    ${b.beatId ?? '(no beat)'}: ${b.why}, ${b.count}x, first with seed ${b.seed}, player ${b.player}${b.text ? `: "${b.text}"` : ''}`);
    const pool = pools.get(pack.id);
    if (samples > 0 && pool?.lines.length) {
      const pickable = pool.lines.slice();
      say(`  ${Math.min(samples, pickable.length)} rendered lines`);
      for (let n = 0; n < samples && pickable.length; n += 1) {
        const line = pickable.splice(Math.floor(roll() * pickable.length), 1)[0];
        say(`    [${line.beatId}] ${line.kind === 'chat' ? `${line.from}: ` : line.kind === 'feed' ? `(feed, ${line.from}) ` : ''}${line.text}`);
      }
    }
  }

  const loose = { errors: errors.filter((e) => e.pack === null), bad: badText.filter((b) => b.pack === null) };
  if (loose.errors.length || loose.bad.length) {
    gap();
    say('Between nights, or in no pack');
    for (const e of loose.errors.slice(0, SIM_LIMITS.shownIssues)) say(`  ERROR seed ${e.seed}, player ${e.player}, ${e.day}, during ${e.during}: ${e.message}${e.at ? ` (${e.at})` : ''}`);
    for (const b of loose.bad.slice(0, SIM_LIMITS.shownIssues)) say(`  bad text: ${b.why}, ${b.count}x, first with seed ${b.seed}, player ${b.player}${b.text ? `: "${b.text}"` : ''}`);
  }

  gap();
  const allNights = Object.values(stats).reduce((n, s) => n + s.nights.length, 0);
  const allBeats = Object.values(stats).reduce((n, s) => n + s.total, 0);
  const shownNever = neverFired.filter((item) => !only || item.pack === only).length;
  say(`simulate${report.ok ? ' OK' : ' FAILED'}: ${plural(allNights, 'night')}, ${plural(allBeats, 'beat')} played, ${shownNever} never fired, ${plural(failing.errors.length, 'thrown error')}, ${plural(failing.badText.length, 'bad line')}, ${fixed1(seconds)}s`);
  return report;
}

// ---------------------------------------------------------------- main

async function importEngine() {
  try {
    return { engine: await import(ENGINE_URL.href) };
  } catch (error) {
    const missing = error?.code === 'ERR_MODULE_NOT_FOUND' && String(error.message).includes('director-core.mjs');
    return { problem: missing ? `${ENGINE_FILE} does not exist yet` : `${ENGINE_FILE} failed to load: ${error?.message ?? error}` };
  }
}

/**
 * Runs the tool. Returns the exit code.
 * deps lets a test stand in for the disk and the engine: { load, validateContent, log, logError }.
 */
export async function run(argv, deps = {}) {
  const write = deps.log ?? ((text) => console.log(text));
  const logError = deps.logError ?? ((text) => console.error(text));
  // log.gap() puts one blank line between sections, and none before the first thing printed.
  let printed = false;
  let gapDue = false;
  const log = (text) => {
    if (gapDue && printed) write('');
    gapDue = false;
    printed = true;
    write(text);
  };
  log.gap = () => { gapDue = true; };

  let opts;
  try {
    opts = parseArgs(argv);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    logError(`${error.message}\n\n${HELP}`);
    return 2;
  }
  if (opts.help) { log(HELP); return 0; }

  let loaded;
  try {
    loaded = await (deps.load ?? loadAll)(opts.root);
  } catch (error) {
    if (!(error instanceof ContentLoadError)) throw error;
    log(`Errors (${error.problems.length})`);
    for (const problem of error.problems) log(`  ${problem.file}\n    ERROR ${problem.message}`);
    log.gap();
    log(`content: ${plural(error.problems.length, 'file')} did not load; nothing else was checked`);
    return 1;
  }
  const { cast, content } = loaded;
  const sources = loaded.sources ?? { ...CONTENT_FILES, packs: [] };
  const counts = countContent(cast, content, sources);

  if (opts.pack && !counts.packs.some((p) => p.id === opts.pack)) {
    logError(`--pack ${opts.pack}: no such pack. ${counts.packs.length ? `Packs: ${counts.packs.map((p) => p.id).join(', ')}` : 'There are no packs yet.'}`);
    return 2;
  }

  let validateContent = deps.validateContent;
  let engine = null;
  if (!validateContent) {
    const imported = await importEngine();
    if (imported.problem) {
      if (!opts.quiet) { printCounts(log, counts, sources, opts.pack); write(''); }
      logError(`cannot validate: ${imported.problem}. The files above loaded and parsed; no rule was checked.`);
      return 2;
    }
    engine = imported.engine;
    validateContent = engine.validateContent;
    if (typeof validateContent !== 'function') {
      logError(`cannot validate: ${ENGINE_FILE} does not export validateContent`);
      return 2;
    }
  }

  let result;
  try {
    result = validateContent(content, cast);
  } catch (error) {
    logError(`cannot validate: validateContent threw: ${error?.stack ?? error}`);
    return 2;
  }

  const fileFor = makeLocator(content, sources);
  const order = [...Object.keys(CONTENT_FILES).map((key) => sources[key] ?? CONTENT_FILES[key]), ...list(sources.packs).map((p) => p.file)];
  let errors = groupIssues(result?.errors, fileFor, order);
  let warnings = groupIssues(result?.warnings, fileFor, order);
  const size = (groups) => groups.reduce((n, g) => n + g.issues.length, 0);
  const allErrors = size(errors);
  const allWarnings = size(warnings);

  // One pack: its own file, plus anything that could not be placed in a file (it may be about this
  // pack, and showing too much is the safer mistake).
  let scope = 'content';
  if (opts.pack) {
    const file = counts.packs.find((p) => p.id === opts.pack).file;
    errors = errors.filter((g) => g.file === file || g.file === GENERAL);
    warnings = warnings.filter((g) => g.file === file || g.file === GENERAL);
    scope = `pack ${opts.pack}`;
  }
  const errorCount = size(errors);
  const warningCount = size(warnings);

  if (!opts.quiet) printCounts(log, counts, sources, opts.pack);
  printGroups(log, 'Errors', 'ERROR', errors);
  if (!opts.quiet) printGroups(log, 'Warnings', 'warn ', warnings);

  let simulated = { ok: true };
  if (opts.simulate !== null) {
    if (!engine) logError('cannot simulate: the engine was not loaded');
    else simulated = simulate({ runs: opts.simulate, only: opts.pack, cast, content, engine, log, stripTags: opts.stripTags, samples: opts.samples });
  }

  const elsewhere = opts.pack && (allErrors > errorCount || allWarnings > warningCount)
    ? ` (elsewhere: ${plural(allErrors - errorCount, 'error')}, ${plural(allWarnings - warningCount, 'warning')}; run without --pack to see them)`
    : '';
  const shown = opts.pack ? counts.packs.find((p) => p.id === opts.pack) : counts.totals;
  const tally = opts.pack
    ? `${plural(shown.beats, 'beat')}, ${plural(shown.choices, 'choice')}, ${plural(shown.lines, 'line')}`
    : `${plural(shown.packs, 'pack')}, ${plural(shown.beats, 'beat')}, ${plural(shown.choices, 'choice')}, ${plural(shown.lines, 'line')}`;
  // A validator that says "not ok" without listing an error is still a failure.
  const silentFailure = !errorCount && !opts.pack && result?.ok === false;
  log.gap();
  if (errorCount) log(`${scope}: ${plural(errorCount, 'error')}, ${plural(warningCount, 'warning')}${elsewhere}`);
  else if (silentFailure) log(`${scope}: validateContent returned ok: false without listing an error`);
  else log(`${scope} OK: ${tally}, ${plural(warningCount, 'warning')}${elsewhere}`);

  const failed = errorCount > 0 || silentFailure || !simulated.ok;
  return failed ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await run(process.argv.slice(2));
}
