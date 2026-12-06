// validateContent: every rule in DIRECTOR.md that can be checked without playing a night.
// Errors are things that would break the engine or the ground rules; warnings are things that look wrong.
import {
  CAST_BASES, DISPOSITIONS, EFFECT_OPS, FEED_KINDS, GENDERED_WORDS, MINI_GAMES, MOMENT_RISKS, MOODS, OFFER_WHEN_KEYS, ORDINARY_WORD_NAMES,
  PACK_KINDS, PEOPLE_SLOTS, PICK_PAIR_STATS, PLAYER_KEYS, REACTION_DELTAS, REACTION_NEEDS, REACTION_TARGETS, REL_FLAGS, REL_RANGES,
  RESERVED_PROP_KEYS, RESERVED_SLOTS, RIDE_PROP, RIPPLE_TAGS, RIVAL_TAG, SCENARIO_KINDS, SCENARIO_ONLY_OPS, SETTABLE_STATUSES, SLOT_NAMES,
  SOBER_MAX, STATUSES, TAGS, TONES, TRAITS,
  VENUE_KINDS, WEEKDAYS, WHEN_KEYS, WHERE_KEYS, WHO_VALUES, WORLD_STATS,
} from './constants.mjs';
import { buildCast, castProblems } from './cast.mjs';
import { epochDay } from './calendar.mjs';
import { propNeeds } from './index.mjs';
import { asArray, isObject } from './util.mjs';

const ID = /^[a-z][a-z0-9_]*$/;
const SLOT = /\{([^{}]*)\}/g;
const PERSON = /^([a-z][a-z0-9_]*)(?:('s)|\.([a-z][a-z0-9_]*))?$/;
const GENDERED = new RegExp(`\\b(${GENDERED_WORDS.join('|')})\\b`, 'i');
const YOU = /\byou(r|rs|rself)?\b/i;

const isStr = (v) => typeof v === 'string' && v.trim() !== '';
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isInt = (v) => Number.isInteger(v);
const isBool = (v) => typeof v === 'boolean';
const isRange = (v) => Array.isArray(v) && v.length === 2 && isNum(v[0]) && isNum(v[1]) && v[0] <= v[1];
const isStrList = (v) => Array.isArray(v) && v.every(isStr);
const oneOf = (list) => `must be one of: ${list.join(', ')}`;

class Report {
  errors = [];
  warnings = [];
  err(path, message) { this.errors.push({ path, message }); }
  warn(path, message) { this.warnings.push({ path, message }); }
  // Records an error unless `ok`; returns `ok` so a caller can stop early.
  need(ok, path, message) {
    if (!ok) this.err(path, message);
    return Boolean(ok);
  }
  result() { return { ok: this.errors.length === 0, errors: this.errors, warnings: this.warnings }; }
}

export function validateContent(content, cast) {
  const r = new Report();
  const V = {
    r, cast: checkedCast(r, cast), venues: new Map(), dayTags: new Set(['any']), beats: new Map(),
    scenarios: new Set(), offered: new Set(), propKeys: new Set(), rippleEdges: [],
  };
  r.names = nameMatcher(V.cast);
  if (!isObject(content)) {
    r.err('content', 'must be an object: { venues, calendar, reactions, lines, packs }');
    return r.result();
  }
  checkVenues(V, content.venues);
  checkCalendar(V, content.calendar);
  checkLines(V, content.lines);
  checkReactions(V, content.reactions);
  checkPacks(V, content.packs);
  return r.result();
}

function checkedCast(r, seed) {
  const problems = castProblems(seed);
  for (const problem of problems) r.err('cast', problem);
  return problems.length ? null : buildCast(seed);
}

// Ground rule 1: nobody is written into text by name. Returns a function that finds the first cast
// name (a first name, a disambiguated full name, the pet's name, or an id) in a piece of text, or null,
// in any letter case. A name that is also an ordinary word only counts capitalised in the middle of a
// sentence.
function nameMatcher(cast) {
  if (!cast) return () => null;
  // An id that is only the first name in lowercase adds nothing (and would undo the ordinary-word rule).
  const idOf = (id) => (isStr(cast.firstName(id)) && id === cast.firstName(id).toLowerCase() ? null : id);
  const names = [...new Set(cast.ids.flatMap((id) => [cast.firstName(id), cast.fullName(id), idOf(id)]).filter(isStr))];
  const escaped = (name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const plain = names.filter((name) => !ORDINARY_WORD_NAMES.includes(name.toLowerCase()));
  const wordy = names.filter((name) => ORDINARY_WORD_NAMES.includes(name.toLowerCase()));
  const anywhere = plain.length ? new RegExp(`(?<![A-Za-z0-9_])(${plain.map(escaped).join('|')})(?![A-Za-z0-9_])`, 'i') : null;
  const midSentence = wordy.length ? new RegExp(`[a-z0-9,;:'"] (${wordy.map(escaped).join('|')})(?![A-Za-z0-9_])`) : null;
  return (text) => anywhere?.exec(text)?.[1] ?? midSentence?.exec(text)?.[1] ?? null;
}

// Keys starting with "_" are notes and never checked.
function checkKeys(r, path, object, allowed, level = 'err') {
  for (const key of Object.keys(object)) {
    if (!key.startsWith('_') && !allowed.includes(key)) r[level](`${path}.${key}`, `unknown key "${key}"`);
  }
}

// --- text -----------------------------------------------------------------------------------------

// What a piece of text may name. `people` take {x}, {x's}, {x.full} and, where `props` lists the
// keys some prop effect sets, {x.<key>}; `plain` are exact slots.
const beatEnv = (beat, props) => {
  const roles = new Map(isObject(beat.roles) ? Object.entries(beat.roles) : []);
  const playerRoles = new Set([...roles].filter(([, def]) => def?.who === 'player').map(([name]) => name));
  return { roles, playerRoles, props, people: PEOPLE_SLOTS, plain: ['venue', 'spot', 'pet.kind'], recall: isObject(beat.recall), usedMemory: false };
};
const SCENE_ENV = { roles: new Map(), playerRoles: new Set(), people: ['pet'], plain: ['venue', 'spot', 'pet.kind'] };
const OFFER_ENV = { ...SCENE_ENV, plain: ['venue', 'pet.kind'] };
const NO_SLOTS = { roles: new Map(), playerRoles: new Set(), people: [], plain: [] };
const LINE_ENV = { roles: new Map([['a', {}]]), playerRoles: new Set(), people: ['player', 'host'], plain: ['rumor', 'venue', 'date'] };
const QUICK_ENV = { roles: new Map(), playerRoles: new Set(), people: [], plain: [] };
const REACTION_ENV = { roles: new Map(), playerRoles: new Set(), people: ['actor', 'target', 'bystander', 'pet'], plain: ['venue'] };

const isPlayerRef = (env, name) => name === 'player' || env.playerRoles.has(name);
const isPetRef = (env, name) => name === 'pet' || env.roles.get(name)?.who === 'pet';
const knownRef = (env, name) => env.roles.has(name) || PEOPLE_SLOTS.includes(name);

// `spoken` text (chat, captions, labels, rumours) may name the player; narration says "you".
function checkText(r, path, text, env, { spoken = false } = {}) {
  if (!r.need(isStr(text), path, 'must be a non-empty string')) return;
  const bare = text.replace(SLOT, ' ');
  if (/[{}]/.test(bare)) r.err(path, 'unbalanced "{" or "}"');
  const word = GENDERED.exec(bare);
  if (word) r.err(path, `gendered word "${word[0]}": use the name, they/them/their, or "partner"`);
  // Text that can take a slot never spells a cast member's name out (a venue's name or a title may).
  const name = env === NO_SLOTS ? null : r.names?.(bare);
  if (name) r.err(path, `names "${name}" outright: nobody is written in by name, cast a role and use its slot`);
  for (const [, token] of text.matchAll(SLOT)) checkSlot(r, path, token, env, spoken);
}

function checkSlot(r, path, token, env, spoken) {
  if (env.plain.includes(token)) return;
  if (token === 'memory' && 'recall' in env) {
    env.usedMemory = true;
    r.need(env.recall, path, '{memory} needs a "recall" on the beat');
    return;
  }
  const m = PERSON.exec(token);
  if (!m || !(env.roles.has(m[1]) || env.people.includes(m[1]))) {
    r.err(path, `unknown slot {${token}}`);
    return;
  }
  if (m[3] && m[3] !== 'full') {
    r.need(env.props?.has(m[3]), path, `{${token}}: no "prop" effect anywhere sets "${m[3]}"`);
    return;
  }
  if (!spoken && isPlayerRef(env, m[1])) r.err(path, `{${token}} names the player: narration says "you"`);
}

function checkTexts(r, path, variants, env, opts) {
  const list = asArray(variants);
  if (!r.need(list.length > 0, path, 'needs at least one line')) return;
  list.forEach((text, i) => checkText(r, Array.isArray(variants) ? `${path}[${i}]` : path, text, env, opts));
}

// --- venues, calendar -----------------------------------------------------------------------------

function checkVenues(V, venues) {
  const { r } = V;
  if (!r.need(Array.isArray(venues) && venues.length > 0, 'venues', 'must be a non-empty array')) return;
  venues.forEach((venue, i) => {
    const path = `venues[${venue?.id ?? i}]`;
    if (!r.need(isObject(venue), path, 'must be an object')) return;
    if (!r.need(ID.test(venue.id ?? ''), `${path}.id`, 'must be a snake_case id')) return;
    r.need(!V.venues.has(venue.id), `${path}.id`, `duplicate venue id "${venue.id}"`);
    V.venues.set(venue.id, venue);
    checkText(r, `${path}.name`, venue.name, NO_SLOTS);
    r.need(VENUE_KINDS.includes(venue.kind), `${path}.kind`, oneOf(VENUE_KINDS));
    if (r.need(Array.isArray(venue.spots) && venue.spots.length > 0, `${path}.spots`, 'must be a non-empty array: {spot} picks from it')) {
      venue.spots.forEach((spot, j) => checkText(r, `${path}.spots[${j}]`, spot, NO_SLOTS));
    }
    if (venue.palette !== undefined) r.need(isStrList(venue.palette), `${path}.palette`, 'must be an array of colour strings');
    if (venue.emoji !== undefined) r.need(isStr(venue.emoji), `${path}.emoji`, 'must be a string');
  });
  if (![...V.venues.values()].some((v) => v.kind === 'house')) r.warn('venues', 'no venue of kind "house": ambient beats that use {venue} or {spot} will never fire');
}

function checkCalendar(V, calendar) {
  const { r } = V;
  if (!r.need(isObject(calendar), 'calendar', 'must be an object')) return;
  const start = epochDay(calendar.startDate);
  const end = epochDay(calendar.endDate);
  r.need(start !== null, 'calendar.startDate', 'must be a real YYYY-MM-DD date');
  r.need(end !== null, 'calendar.endDate', 'must be a real YYYY-MM-DD date');
  if (start !== null && end !== null) r.need(end >= start, 'calendar.endDate', 'must not be before startDate');
  const inYear = (day) => start === null || end === null || (day >= start && day <= end);
  eachEntry(r, 'calendar.weekly', calendar.weekly, (path, entry) => {
    r.need(WEEKDAYS.includes(entry.weekday), `${path}.weekday`, oneOf(WEEKDAYS));
    checkDayTags(V, path, entry);
  });
  eachEntry(r, 'calendar.dates', calendar.dates, (path, entry) => {
    const day = epochDay(entry.date);
    if (r.need(day !== null, `${path}.date`, 'must be a real YYYY-MM-DD date') && !inYear(day)) r.warn(`${path}.date`, 'is outside startDate..endDate');
    checkDayTags(V, path, entry);
  });
  eachEntry(r, 'calendar.ranges', calendar.ranges, (path, entry) => {
    const [from, to] = [epochDay(entry.from), epochDay(entry.to)];
    r.need(from !== null, `${path}.from`, 'must be a real YYYY-MM-DD date');
    r.need(to !== null, `${path}.to`, 'must be a real YYYY-MM-DD date');
    if (from !== null && to !== null) r.need(to >= from, `${path}.to`, 'must not be before "from"');
    checkDayTags(V, path, entry);
  });
}

function eachEntry(r, path, list, check) {
  if (list === undefined) return;
  if (!r.need(Array.isArray(list), path, 'must be an array')) return;
  list.forEach((entry, i) => {
    if (r.need(isObject(entry), `${path}[${i}]`, 'must be an object')) check(`${path}[${i}]`, entry);
  });
}

function checkDayTags(V, path, entry) {
  const { r } = V;
  if (r.need(isStrList(entry.tags) && entry.tags.length > 0, `${path}.tags`, 'must be a non-empty array of tags')) for (const tag of entry.tags) V.dayTags.add(tag);
  if (entry.label !== undefined) checkText(r, `${path}.label`, entry.label, NO_SLOTS);
}

// --- lines.json -----------------------------------------------------------------------------------

const LINE_TABLES = [
  'gossip.share', 'gossip.afterKeepQuiet', 'gossip.afterPassItOn', 'gossip.afterTellThem',
  'rsvp.yes', 'rsvp.maybe', 'rsvp.no',
  'rsvp.yesBecause.partner', 'rsvp.yesBecause.family', 'rsvp.yesBecause.friend', 'rsvp.yesBecause.special',
  'rsvp.noBecause.beef', 'rsvp.noBecause.exes', 'rsvp.noBecause.busy', 'rsvp.noBecause.otherGroup',
  'owner.fine', 'owner.wary', 'owner.no',
  'freeText.question', 'freeText.positive', 'freeText.negative', 'freeText.hype', 'freeText.other',
  'feed.npc',
];
const LINE_STRINGS = [
  'gossip.replies.keep_quiet', 'gossip.replies.pass_it_on', 'gossip.replies.tell_them',
  'system.joined', 'system.left',
];
// The quick comments every feed must offer. Any other key under lines.feed.comments is a quick comment
// too (it is shown and can be posted), and is checked the same way.
const QUICK_COMMENTS = ['hype', 'tease', 'support'];
const dig = (object, dotted) => dotted.split('.').reduce((node, key) => (isObject(node) ? node[key] : undefined), object);

function checkLines(V, lines) {
  const { r } = V;
  if (!r.need(isObject(lines), 'lines', 'must be an object')) return;
  for (const key of LINE_TABLES) {
    const path = `lines.${key}`;
    const table = dig(lines, key);
    if (!r.need(Array.isArray(table) && table.length > 0, path, 'must be a non-empty array of lines')) continue;
    if (table.length < 3) r.warn(path, `has ${table.length} variant${table.length === 1 ? '' : 's'}: every table needs at least three`);
    table.forEach((line, i) => checkText(r, `${path}[${i}]`, line, LINE_ENV, { spoken: true }));
    if (key === 'gossip.share' && table.some((line) => isStr(line) && !line.includes('{rumor}'))) r.warn(path, 'a line without {rumor} never says what the rumour is');
  }
  for (const key of LINE_STRINGS) checkText(r, `lines.${key}`, dig(lines, key), LINE_ENV, { spoken: true });
  checkQuickComments(r, lines);
}

// Every quick comment, whatever its key: a label that is posted as written (so it takes no slots) and
// a table of answers.
function checkQuickComments(r, lines) {
  const quicks = dig(lines, 'feed.comments');
  if (!r.need(isObject(quicks), 'lines.feed.comments', 'must be an object of quick comments: { label, says }')) return;
  for (const id of QUICK_COMMENTS) r.need(Object.hasOwn(quicks, id), `lines.feed.comments.${id}`, 'is required: { label, says }');
  for (const [id, quick] of Object.entries(quicks)) {
    const path = `lines.feed.comments.${id}`;
    if (id.startsWith('_') || !r.need(isObject(quick), path, 'must be an object: { label, says }')) continue;
    checkKeys(r, path, quick, ['label', 'says']);
    checkText(r, `${path}.label`, quick.label, QUICK_ENV, { spoken: true });
    if (!r.need(Array.isArray(quick.says) && quick.says.length > 0, `${path}.says`, 'must be a non-empty array of lines')) continue;
    if (quick.says.length < 3) r.warn(`${path}.says`, `has ${quick.says.length} variant${quick.says.length === 1 ? '' : 's'}: every table needs at least three`);
    quick.says.forEach((line, i) => checkText(r, `${path}.says[${i}]`, line, LINE_ENV, { spoken: true }));
  }
}

// --- reactions.json -------------------------------------------------------------------------------

function checkReactions(V, reactions) {
  const { r } = V;
  if (!r.need(isObject(reactions), 'reactions', 'must be an object')) return;
  for (const [name, list] of Object.entries(isObject(reactions.freeTextKeywords) ? reactions.freeTextKeywords : {})) {
    r.need(isStrList(list), `reactions.freeTextKeywords.${name}`, 'must be an array of strings');
  }
  if (!r.need(isObject(reactions.events), 'reactions.events', 'must be an object of event rules')) return;
  for (const [type, rule] of Object.entries(reactions.events)) if (!type.startsWith('_')) checkReaction(V, `reactions.events.${type}`, rule);
}

function checkReaction(V, path, rule) {
  const { r } = V;
  if (!r.need(isObject(rule), path, 'must be an object')) return;
  checkKeys(r, path, rule, ['target', 'needs', 'otherwise', 'drunk', 'deltas', 'byDisposition', 'bystander', 'ripple', 'memory'], 'warn');
  if (rule.drunk !== undefined) r.need(isNum(rule.drunk) && rule.drunk > 0 && rule.drunk <= 30, `${path}.drunk`, 'must be a number 1-30: what doing it adds to the actor\'s drunk');
  checkNeeds(V, path, rule);
  r.need(REACTION_TARGETS.includes(rule.target), `${path}.target`, oneOf(REACTION_TARGETS));
  if (rule.deltas !== undefined) checkDeltas(r, `${path}.deltas`, rule.deltas, []);
  for (const mood of DISPOSITIONS) {
    const by = rule.byDisposition?.[mood];
    const p = `${path}.byDisposition.${mood}`;
    if (!r.need(isObject(by), p, 'is required: { dialogue, thought, mood }')) continue;
    checkTexts(r, `${p}.dialogue`, by.dialogue ?? [], REACTION_ENV, { spoken: true });
    checkTexts(r, `${p}.thought`, by.thought ?? [], REACTION_ENV, { spoken: true });
    if (by.mood !== undefined) r.need(MOODS.includes(by.mood), `${p}.mood`, oneOf(MOODS));
    checkDeltas(r, p, by, ['dialogue', 'thought', 'mood']);
    checkTexts(r, `${path}.bystander.${mood}`, rule.bystander?.[mood] ?? [], REACTION_ENV, { spoken: true });
  }
  if (rule.ripple !== undefined && r.need(isObject(rule.ripple), `${path}.ripple`, 'must be an object: { tag, when? }')) {
    r.need(RIPPLE_TAGS.includes(rule.ripple.tag), `${path}.ripple.tag`, oneOf(RIPPLE_TAGS));
    checkWhen(V, `${path}.ripple.when`, rule.ripple.when, null);
  }
  if (rule.memory !== undefined) checkText(r, `${path}.memory`, rule.memory, REACTION_ENV, { spoken: true });
}

// `needs` is what must hold for the rule to be answered as written; `otherwise` is the answer when it
// does not. A rule that leaves anyone flirty is romantic, and must say so (ground rule 4).
function checkNeeds(V, path, rule) {
  const { r } = V;
  const needs = rule.needs;
  const flirty = DISPOSITIONS.some((mood) => rule.byDisposition?.[mood]?.mood === 'flirty');
  if (needs === undefined) {
    r.need(!flirty, `${path}.needs`, 'a reaction that leaves someone flirty needs "needs": { "romance": true } and an "otherwise"');
    r.need(rule.otherwise === undefined, `${path}.otherwise`, 'is only read when the rule has "needs"');
    return;
  }
  if (!r.need(isObject(needs) && Object.keys(needs).some((key) => REACTION_NEEDS.includes(key)), `${path}.needs`, `must be an object with at least one of: ${REACTION_NEEDS.join(', ')}`)) return;
  checkKeys(r, `${path}.needs`, needs, REACTION_NEEDS);
  if (needs.romance !== undefined) {
    r.need(needs.romance === true, `${path}.needs.romance`, 'must be true');
    r.need(rule.target === 'explicit', `${path}.target`, 'a romantic reaction is answered by the person it names: target must be "explicit"');
  } else r.need(!flirty, `${path}.needs.romance`, 'a reaction that leaves someone flirty needs "romance": true');
  if (needs.actor !== undefined) checkWhere(V, `${path}.needs.actor`, needs.actor);
  const other = rule.otherwise;
  const p = `${path}.otherwise`;
  if (!r.need(isObject(other), p, 'is required with "needs": { dialogue, thought, mood, bystander }')) return;
  checkTexts(r, `${p}.dialogue`, other.dialogue ?? [], REACTION_ENV, { spoken: true });
  checkTexts(r, `${p}.thought`, other.thought ?? [], REACTION_ENV, { spoken: true });
  if (other.mood !== undefined) {
    r.need(MOODS.includes(other.mood), `${p}.mood`, oneOf(MOODS));
    r.need(other.mood !== 'flirty', `${p}.mood`, 'the answer to a refused event is never flirty');
  }
  if (other.bystander !== undefined) checkTexts(r, `${p}.bystander`, other.bystander, REACTION_ENV, { spoken: true });
  checkDeltas(r, p, other, ['dialogue', 'thought', 'mood', 'bystander']);
}

function checkDeltas(r, path, deltas, skip) {
  if (!r.need(isObject(deltas), path, 'must be an object')) return;
  for (const [stat, value] of Object.entries(deltas)) {
    if (skip.includes(stat) || stat.startsWith('_')) continue;
    if (!r.need(stat in REACTION_DELTAS, `${path}.${stat}`, `unknown delta "${stat}": ${oneOf(Object.keys(REACTION_DELTAS))}`)) continue;
    if (r.need(isNum(value), `${path}.${stat}`, 'must be a number') && Math.abs(value) > REACTION_DELTAS[stat]) r.warn(`${path}.${stat}`, `is beyond ±${REACTION_DELTAS[stat]} and will be clamped`);
  }
}

// --- packs ----------------------------------------------------------------------------------------

const PACK_KEYS = ['id', 'title', 'kind', 'venue', 'offer', 'hosted', 'chatName', 'cast', 'start', 'energyStart', 'phases', 'intro', 'outro', 'beats', 'into', 'share'];
const BEAT_KEYS = ['id', 'phase', 'weight', 'tags', 'max', 'cooldownDays', 'after', 'ripple', 'when', 'roles', 'recall', 'narration', 'chat', 'feed', 'effects', 'choice'];
const packPath = (pack, i) => `packs[${isObject(pack) && isStr(pack.id) ? pack.id : i}]`;
const beatPath = (path, beat, i) => `${path}.beats[${isObject(beat) && isStr(beat.id) ? beat.id : i}]`;

function checkPacks(V, packs) {
  const { r } = V;
  if (!r.need(Array.isArray(packs), 'packs', 'must be an array')) return;
  const seen = new Set();
  packs.forEach((pack, i) => {
    if (!isObject(pack)) return;
    if (isStr(pack.id)) r.need(!seen.has(pack.id), `${packPath(pack, i)}.id`, `duplicate pack id "${pack.id}"`);
    seen.add(pack.id);
    if (SCENARIO_KINDS.includes(pack.kind) && isStr(pack.id)) V.scenarios.add(pack.id);
    registerBeats(V, packPath(pack, i), pack);
    registerEffects(V, pack);
  });
  packs.forEach((pack, i) => {
    if (r.need(isObject(pack), packPath(pack, i), 'must be an object')) checkPack(V, packPath(pack, i), pack);
  });
  checkRippleLoops(V);
}

// Outside a night a ripple is answered once per tag per call. An answer in a ripple pack that raises
// its own tag again, or a tag whose answers lead back to it, would ask for a scene it can never get.
function checkRippleLoops(V) {
  const next = new Map();
  for (const { from, to } of V.rippleEdges) next.set(from, (next.get(from) ?? new Set()).add(to));
  const reaches = (start, goal, seen = new Set()) => {
    if (start === goal) return true;
    if (seen.has(start)) return false;
    seen.add(start);
    return [...(next.get(start) ?? [])].some((tag) => reaches(tag, goal, seen));
  };
  for (const { from, to, path } of V.rippleEdges) {
    if (reaches(to, from)) V.r.err(path, to === from ? `raises ${to}, the event this beat answers: an answer cannot raise its own tag` : `raises ${to}, whose answers lead back to ${from}: ripple answers must not go round in a circle`);
  }
}

// First pass: every beat id, so `after` and `queue` can point anywhere.
function registerBeats(V, path, pack) {
  const note = (beat, where) => {
    if (!isObject(beat) || !isStr(beat.id)) return;
    if (V.beats.has(beat.id)) V.r.err(`${where}.id`, `duplicate beat id "${beat.id}" (also at ${V.beats.get(beat.id)})`);
    else V.beats.set(beat.id, where);
  };
  asArray(pack.beats).forEach((beat, i) => note(beat, beatPath(path, beat, i)));
  note(pack.intro, `${path}.intro`);
  note(pack.outro, `${path}.outro`);
}

// Also first pass: which scenarios some `offer` effect puts on the menu, and every prop key that is ever set.
function registerEffects(V, pack) {
  const visit = (node) => {
    if (Array.isArray(node)) node.forEach(visit);
    if (!isObject(node)) return;
    if (node.op === 'offer' && isStr(node.scenario)) V.offered.add(node.scenario);
    if (node.op === 'prop' && isStr(node.key)) V.propKeys.add(node.key);
    Object.values(node).forEach(visit);
  };
  visit([pack.beats, pack.intro, pack.outro]);
}

function checkPack(V, path, pack) {
  const { r } = V;
  r.need(ID.test(pack.id ?? ''), `${path}.id`, 'must be a snake_case id');
  if (!r.need(PACK_KINDS.includes(pack.kind), `${path}.kind`, oneOf(PACK_KINDS))) return;
  checkKeys(r, path, pack, PACK_KEYS, 'warn');
  const P = { pack, scenario: SCENARIO_KINDS.includes(pack.kind), phaseIds: [] };
  if (P.scenario) checkScenarioPack(V, path, P);
  if (pack.kind === 'overlay') checkOverlay(r, path, pack);
  if (!r.need(Array.isArray(pack.beats) && pack.beats.length > 0, `${path}.beats`, 'must be a non-empty array')) return;
  pack.beats.forEach((beat, i) => checkBeat(V, beatPath(path, beat, i), beat, P));
}

function checkOverlay(r, path, pack) {
  const into = pack.into;
  r.need(into === 'any' || (Array.isArray(into) && into.length > 0 && into.every((kind) => SCENARIO_KINDS.includes(kind))), `${path}.into`, `must be "any" or a list of: ${SCENARIO_KINDS.join(', ')}`);
  r.need(isNum(pack.share) && pack.share >= 0 && pack.share <= 1, `${path}.share`, 'must be a number 0-1');
}

function checkScenarioPack(V, path, P) {
  const { r } = V;
  const { pack } = P;
  checkText(r, `${path}.title`, pack.title, NO_SLOTS);
  if (pack.chatName !== undefined) checkText(r, `${path}.chatName`, pack.chatName, NO_SLOTS);
  const venue = V.venues.get(pack.venue);
  r.need(venue, `${path}.venue`, `unknown venue "${pack.venue}"`);
  if (pack.hosted !== undefined) r.need(isBool(pack.hosted), `${path}.hosted`, 'must be true or false');
  if (pack.hosted === true && venue && venue.kind !== 'house') r.warn(`${path}.hosted`, 'a hosted pack should be at a venue of kind "house"');
  if (pack.start !== undefined) r.need(isNum(pack.start) && pack.start >= 0 && pack.start < 2880, `${path}.start`, 'must be minutes since midnight');
  if (pack.energyStart !== undefined) r.need(isNum(pack.energyStart) && pack.energyStart >= 0 && pack.energyStart <= 100, `${path}.energyStart`, 'must be 0-100');
  checkOffer(V, `${path}.offer`, pack);
  checkAttendance(V, `${path}.cast`, pack.cast);
  checkPhases(V, `${path}.phases`, P);
  if (pack.intro !== undefined) checkBeat(V, `${path}.intro`, pack.intro, P, 'intro');
  if (pack.outro !== undefined) checkBeat(V, `${path}.outro`, pack.outro, P, 'outro');
}

function checkOffer(V, path, pack) {
  const { r } = V;
  const { offer } = pack;
  if (!r.need(isObject(offer), path, 'is required: { tags, weight, blurbs }')) return;
  checkKeys(r, path, offer, ['tags', 'weight', 'blurbs', 'when'], 'warn');
  if (r.need(isStrList(offer.tags), `${path}.tags`, 'must be an array of calendar tags (empty when only an "offer" effect puts it on the menu)')) {
    for (const tag of offer.tags) if (!V.dayTags.has(tag)) r.warn(`${path}.tags`, `no day in the calendar has the tag "${tag}"`);
    if (!offer.tags.length && pack.hosted !== true && !V.offered.has(pack.id)) r.warn(`${path}.tags`, 'is empty and no "offer" effect names this scenario, so it is never on the menu');
  }
  if (offer.weight !== undefined) r.need(isNum(offer.weight) && offer.weight > 0, `${path}.weight`, 'must be a number above 0');
  if (r.need(Array.isArray(offer.blurbs) && offer.blurbs.length > 0, `${path}.blurbs`, 'must be a non-empty array')) checkTexts(r, `${path}.blurbs`, offer.blurbs, OFFER_ENV);
  checkOfferWhen(V, `${path}.when`, offer.when);
}

// An offer's `when` is a beat's `when`, minus the keys that need a night to be running.
function checkOfferWhen(V, path, when) {
  for (const key of Object.keys(isObject(when) ? when : {})) {
    if (WHEN_KEYS.includes(key)) V.r.need(OFFER_WHEN_KEYS.includes(key), `${path}.${key}`, `"${key}" cannot be asked before the night starts: an offer's "when" takes ${OFFER_WHEN_KEYS.join(', ')}`);
  }
  checkWhen(V, path, when, null);
}

function checkAttendance(V, path, spec) {
  const { r } = V;
  if (!r.need(isObject(spec), path, 'is required: { base, size, crossGroup, pet }')) return;
  checkKeys(r, path, spec, ['base', 'size', 'crossGroup', 'pet'], 'warn');
  r.need(CAST_BASES.includes(spec.base), `${path}.base`, oneOf(CAST_BASES));
  if (spec.size !== undefined) r.need(isRange(spec.size) && spec.size.every(isInt) && spec.size[0] >= 1, `${path}.size`, 'must be [min, max] whole numbers');
  if (spec.crossGroup !== undefined) r.need(isNum(spec.crossGroup) && spec.crossGroup >= 0 && spec.crossGroup <= 1, `${path}.crossGroup`, 'must be a number 0-1');
  if (spec.pet !== undefined) r.need(isBool(spec.pet), `${path}.pet`, 'must be true or false');
}

function checkPhases(V, path, P) {
  const { r } = V;
  const { phases } = P.pack;
  if (!r.need(Array.isArray(phases) && phases.length > 0, path, 'must be a non-empty array')) return;
  phases.forEach((phase, i) => {
    const p = `${path}[${phase?.id ?? i}]`;
    if (!r.need(isObject(phase), p, 'must be an object')) return;
    checkKeys(r, p, phase, ['id', 'label', 'beats', 'minutesPerBeat', 'narration', 'at', 'venue'], 'warn');
    if (r.need(ID.test(phase.id ?? ''), `${p}.id`, 'must be a snake_case id')) {
      r.need(!P.phaseIds.includes(phase.id), `${p}.id`, `duplicate phase id "${phase.id}"`);
      P.phaseIds.push(phase.id);
    }
    checkText(r, `${p}.label`, phase.label, NO_SLOTS);
    const count = phase.beats;
    r.need((isInt(count) && count >= 0) || (isRange(count) && count.every(isInt) && count[0] >= 0), `${p}.beats`, 'must be [min, max] whole numbers');
    if (phase.minutesPerBeat !== undefined) r.need(isNum(phase.minutesPerBeat) && phase.minutesPerBeat > 0, `${p}.minutesPerBeat`, 'must be a number above 0');
    if (phase.narration !== undefined) checkTexts(r, `${p}.narration`, phase.narration, SCENE_ENV);
    if (phase.venue !== undefined) r.need(V.venues.has(phase.venue), `${p}.venue`, `unknown venue "${phase.venue}"`);
    if (phase.at !== undefined) checkAt(r, `${p}.at`, phase.at);
  });
}

function checkAt(r, path, at) {
  if (!r.need(isObject(at), path, 'must be an object: { dayOffset, minutes }')) return;
  if (at.dayOffset !== undefined) r.need(isInt(at.dayOffset) && at.dayOffset >= 0, `${path}.dayOffset`, 'must be a whole number of days, 0 or more');
  if (at.minutes !== undefined) r.need(isNum(at.minutes) && at.minutes >= 0 && at.minutes < 2880, `${path}.minutes`, 'must be minutes since midnight');
}

// --- beats ----------------------------------------------------------------------------------------

// `fixed` is 'intro' or 'outro' for a pack's fixed beats.
function checkBeat(V, path, beat, P, fixed = null) {
  const { r } = V;
  if (!r.need(isObject(beat), path, 'must be an object')) return;
  const env = beatEnv(beat, V.propKeys);
  const B = { ...P, env, beat, fixed };
  checkKeys(r, path, beat, BEAT_KEYS, 'warn');
  if (!fixed || beat.id !== undefined) r.need(ID.test(beat.id ?? ''), `${path}.id`, 'must be a snake_case id');
  checkDraw(V, path, B);
  checkWhen(V, `${path}.when`, beat.when, P.pack);
  checkRoles(V, `${path}.roles`, B);
  checkRecall(r, `${path}.recall`, B);
  r.need(['narration', 'chat', 'feed'].some((key) => asArray(beat[key]).length > 0), path, 'needs at least one of narration, chat, feed');
  if (beat.narration !== undefined) {
    checkTexts(r, `${path}.narration`, beat.narration, env);
    if (!env.playerRoles.size && asArray(beat.narration).some((text) => isStr(text) && YOU.test(text))) r.warn(`${path}.narration`, 'says "you" but the beat has no player role');
  }
  checkChat(V, `${path}.chat`, beat.chat, B);
  checkFeed(V, `${path}.feed`, beat.feed, B);
  checkEffects(V, `${path}.effects`, beat.effects, B, false);
  checkChoice(V, `${path}.choice`, B);
  if (env.recall && !env.usedMemory) r.warn(`${path}.recall`, 'nothing in the beat uses {memory}');
  checkDrinkers(V, path, beat, env);
  if (asArray(beat.tags).includes(RIVAL_TAG)) {
    const rival = Object.values(isObject(beat.roles) ? beat.roles : {}).some((def) => asArray(def?.rel).some((cond) => cond?.rival === true));
    r.need(rival, `${path}.roles`, `a beat tagged "${RIVAL_TAG}" needs a role with rel { with, rival: true }: only someone who could be a rival is cast as one`);
  }
  if (P.pack.kind === 'ambient' && Object.keys(propNeeds(beat)).length) r.warn(path, 'names a prop, but props only last for the night: between nights this beat can never fire');
}

// Ground rule 5 again: a role that goes to whoever is drunkest, or that the beat hands a drink, should
// not be able to land on tonight's sober driver (the engine would take the keys away from them).
function checkDrinkers(V, path, beat, env) {
  if (!V.propKeys.has(RIDE_PROP)) return;
  const drinks = new Set();
  const visit = (node) => {
    if (Array.isArray(node)) node.forEach(visit);
    if (!isObject(node)) return;
    if (node.op === 'char' && isNum(node.drunk) && node.drunk > 0 && isStr(node.who)) drinks.add(node.who);
    for (const [key, value] of Object.entries(node)) if (!key.startsWith('_')) visit(value);
  };
  visit([beat.effects, beat.choice, beat.chat]);
  for (const [name, def] of env.roles) {
    if (!isObject(def) || def.who === 'player' || def.who === 'pet' || def.who === 'absent') continue;
    const drunkest = isObject(def.pick) && def.pick.by === 'drunk' && def.pick.order !== 'min';
    if (!drunkest && !drinks.has(name)) continue;
    const where = isObject(def.where) ? def.where : {};
    const safe = asArray(where.noProp).includes(RIDE_PROP) || (isRange(where.drunk) && where.drunk[0] > SOBER_MAX);
    if (!safe) V.r.warn(`${path}.roles.${name}`, `${drunkest ? 'goes to whoever is drunkest' : 'is handed a drink'}: add where { "noProp": "${RIDE_PROP}" } so it is never tonight's sober driver`);
  }
}

// The fields that decide when a beat is drawn.
function checkDraw(V, path, { beat, pack, scenario, phaseIds, fixed }) {
  const { r } = V;
  for (const phase of fixed ? [] : asArray(beat.phase)) {
    if (!r.need(isStr(phase), `${path}.phase`, 'must be a phase id or a list of them')) continue;
    if (scenario) r.need(phaseIds.includes(phase), `${path}.phase`, `unknown phase "${phase}" in this pack`);
  }
  if (beat.weight !== undefined) r.need(isNum(beat.weight) && beat.weight > 0, `${path}.weight`, 'must be a number above 0');
  if (beat.max !== undefined) r.need(isInt(beat.max) && beat.max >= 1, `${path}.max`, 'must be a whole number, 1 or more');
  if (beat.cooldownDays !== undefined) r.need(isInt(beat.cooldownDays) && beat.cooldownDays >= 0, `${path}.cooldownDays`, 'must be a whole number of days');
  if (beat.after !== undefined) r.need(V.beats.has(beat.after) && beat.after !== beat.id, `${path}.after`, `unknown beat "${beat.after}"`);
  if (beat.ripple !== undefined) r.need(RIPPLE_TAGS.includes(beat.ripple), `${path}.ripple`, oneOf(RIPPLE_TAGS));
  if (pack.kind === 'ripple') r.need(beat.ripple !== undefined, `${path}.ripple`, 'every beat in a ripple pack answers a ripple tag');
  if (beat.tags !== undefined && r.need(isStrList(beat.tags), `${path}.tags`, 'must be an array of strings')) {
    if (beat.tags.includes('pet') && V.cast && !V.cast.petId) r.warn(`${path}.tags`, 'tagged "pet" but the cast has no pet');
  }
}

function checkWhen(V, path, when, pack) {
  const { r } = V;
  if (when === undefined) return;
  if (!r.need(isObject(when), path, 'must be an object')) return;
  checkKeys(r, path, when, WHEN_KEYS);
  const ambient = !pack || pack.kind === 'ambient' || pack.kind === 'ripple';
  if (when.world !== undefined && r.need(isObject(when.world), `${path}.world`, 'must be { stat: [lo, hi] }')) {
    for (const [stat, range] of Object.entries(when.world)) {
      r.need(WORLD_STATS.includes(stat), `${path}.world.${stat}`, `unknown world stat: ${oneOf(WORLD_STATS)}`);
      r.need(isRange(range), `${path}.world.${stat}`, 'must be [lo, hi]');
    }
  }
  for (const key of ['flags', 'notFlags']) if (when[key] !== undefined) r.need(isStrList(asArray(when[key])), `${path}.${key}`, 'must be a list of flag names');
  for (const key of ['minPresent', 'maxPresent']) if (when[key] !== undefined) r.need(isInt(when[key]) && when[key] >= 0, `${path}.${key}`, 'must be a whole number');
  for (const key of ['playerIs', 'playerNot']) for (const value of asArray(when[key])) r.need(PLAYER_KEYS.includes(value), `${path}.${key}`, oneOf(PLAYER_KEYS));
  if (when.clock !== undefined) r.need(isRange(when.clock), `${path}.clock`, 'must be [fromMinutes, toMinutes]');
  for (const slot of asArray(when.slot)) r.need(SLOT_NAMES.includes(slot), `${path}.slot`, oneOf(SLOT_NAMES));
  if (when.slot !== undefined && !ambient) r.warn(`${path}.slot`, '"slot" is for ambient beats');
  if (when.dayTags !== undefined && r.need(isStrList(asArray(when.dayTags)), `${path}.dayTags`, 'must be a list of calendar tags')) {
    for (const tag of asArray(when.dayTags)) if (!V.dayTags.has(tag)) r.warn(`${path}.dayTags`, `no day in the calendar has the tag "${tag}"`);
  }
  if (when.after !== undefined) checkAfter(r, `${path}.after`, when.after, ambient);
  if (when.chance !== undefined) r.need(isNum(when.chance) && when.chance >= 0 && when.chance <= 1, `${path}.chance`, 'must be a number 0-1');
}

function checkAfter(r, path, after, ambient) {
  if (!r.need(isObject(after), path, 'must be an object: { kinds, hosted }')) return;
  checkKeys(r, path, after, ['kinds', 'hosted']);
  if (after.kinds !== undefined) r.need(Array.isArray(after.kinds) && after.kinds.every((kind) => SCENARIO_KINDS.includes(kind)), `${path}.kinds`, `must be a list of: ${SCENARIO_KINDS.join(', ')}`);
  if (after.hosted !== undefined) r.need(isBool(after.hosted), `${path}.hosted`, 'must be true or false');
  if (!ambient) r.warn(path, '"after" is for ambient beats');
}

// --- roles ----------------------------------------------------------------------------------------

function checkRoles(V, path, B) {
  const { r } = V;
  const { roles } = B.beat;
  if (roles === undefined) return;
  if (!r.need(isObject(roles), path, 'must be an object of slot name to role')) return;
  const earlier = [];
  for (const [name, def] of Object.entries(roles)) {
    const p = `${path}.${name}`;
    r.need(ID.test(name) && !RESERVED_SLOTS.includes(name), p, `"${name}" cannot be a slot name: use a lowercase word that is not one of ${RESERVED_SLOTS.join(', ')}`);
    if (r.need(isObject(def), p, 'must be an object: { who, where, rel, pick }')) checkRole(V, p, def, earlier);
    earlier.push(name);
  }
}

function checkRole(V, path, def, earlier) {
  const { r } = V;
  checkKeys(r, path, def, ['who', 'where', 'rel', 'pick']);
  const whoOk = def.who === undefined || checkWho(V, `${path}.who`, def.who);
  if (def.where !== undefined) checkWhere(V, `${path}.where`, def.where);
  asArray(def.rel).forEach((cond, i) => checkRel(r, `${path}.rel[${i}]`, cond, earlier));
  if (def.pick !== undefined) checkPick(r, `${path}.pick`, def.pick, earlier);
  if (whoOk && V.cast && (def.where === undefined || isObject(def.where)) && !staticCandidates(V.cast, def).length) {
    r.warn(path, 'nobody in the cast can ever fill this role, so the beat can never be cast');
  }
}

function checkWho(V, path, who) {
  const { r } = V;
  if (WHO_VALUES.includes(who)) return true;
  const group = typeof who === 'string' && who.startsWith('group:') ? who.slice(6) : null;
  if (group === null) return r.need(false, path, `${oneOf(WHO_VALUES)}, or group:<id>`);
  return r.need(!V.cast || V.cast.groupIds.includes(group), path, `unknown group "${group}"`);
}

function checkWhere(V, path, where) {
  const { r } = V;
  if (!r.need(isObject(where), path, 'must be an object')) return;
  checkKeys(r, path, where, WHERE_KEYS);
  if (where.tag !== undefined) checkTag(V, `${path}.tag`, where.tag);
  if (where.notTag !== undefined) checkTag(V, `${path}.notTag`, where.notTag);
  if (where.tagsAny !== undefined && r.need(Array.isArray(where.tagsAny) && where.tagsAny.length > 0, `${path}.tagsAny`, 'must be a non-empty list of tags')) {
    for (const tag of where.tagsAny) checkTag(V, `${path}.tagsAny`, tag);
  }
  if (where.trait !== undefined && r.need(isObject(where.trait), `${path}.trait`, 'must be { name: [lo, hi] }')) {
    for (const [name, range] of Object.entries(where.trait)) r.need(TRAITS.includes(name) && isRange(range), `${path}.trait.${name}`, `must be a trait (${TRAITS.join(', ')}) with [lo, hi]`);
  }
  for (const key of ['drunk', 'energy']) if (where[key] !== undefined) r.need(isRange(where[key]), `${path}.${key}`, 'must be [lo, hi]');
  for (const mood of asArray(where.mood)) r.need(MOODS.includes(mood), `${path}.mood`, oneOf(MOODS));
  for (const key of ['resident', 'single', 'protected', 'present', 'wasThere']) if (where[key] !== undefined) r.need(isBool(where[key]), `${path}.${key}`, 'must be true or false');
  if (where.group !== undefined) r.need(!V.cast || V.cast.groupIds.includes(where.group), `${path}.group`, `unknown group "${where.group}"`);
  for (const name of asArray(where.not)) r.need(['host', 'owner', 'bridge'].includes(name), `${path}.not`, 'must be host, owner or bridge');
  for (const key of ['hasProp', 'noProp']) {
    for (const prop of asArray(where[key])) {
      if (r.need(isStr(prop), `${path}.${key}`, 'must be a prop key') && !V.propKeys.has(prop)) r.warn(`${path}.${key}`, `no "prop" effect anywhere sets "${prop}"`);
    }
  }
}

// A documented tag nobody has yet is a warning (the beat cannot fire); any other unknown tag is a typo.
function checkTag(V, path, tag) {
  const { r } = V;
  if (!r.need(isStr(tag), path, 'must be a tag')) return;
  if (!V.cast || V.cast.allTags.has(tag)) return;
  if (TAGS.includes(tag)) r.warn(path, `nobody in the cast has the tag "${tag}", so this never matches`);
  else r.err(path, `unknown tag "${tag}": nobody in the cast has it and it is not in the documented list`);
}

const REL_KEYS = ['with', ...REL_RANGES, 'status', ...REL_FLAGS];
const relTarget = (earlier, name) => earlier.includes(name) || PEOPLE_SLOTS.includes(name);

function checkRel(r, path, cond, earlier) {
  if (!r.need(isObject(cond), path, 'must be an object: { with, ... }')) return;
  checkKeys(r, path, cond, REL_KEYS);
  r.need(relTarget(earlier, cond.with), `${path}.with`, `"${cond.with}" must be a role written earlier in the beat (or player, host, owner, bridge, pet)`);
  // A pair with the pet keeps trust and nothing else (and the pet is never part of a romance).
  if (cond.with === 'pet') {
    for (const key of REL_KEYS) if (!['with', 'trust'].includes(key) && cond[key] !== undefined) r.err(`${path}.${key}`, 'a pair with the pet only has trust');
  }
  for (const key of REL_RANGES) if (cond[key] !== undefined) r.need(isRange(cond[key]), `${path}.${key}`, 'must be [lo, hi]');
  if (cond.status !== undefined) r.need(asArray(cond.status).length > 0 && asArray(cond.status).every((s) => STATUSES.includes(s)), `${path}.status`, `must be a list of: ${STATUSES.join(', ')}`);
  for (const key of REL_FLAGS) if (cond[key] !== undefined) r.need(isBool(cond[key]), `${path}.${key}`, 'must be true or false');
}

function checkPick(r, path, pick, earlier) {
  if (pick === 'random') return;
  if (!r.need(isObject(pick), path, 'must be "random" or { by, order }')) return;
  checkKeys(r, path, pick, ['by', 'order']);
  r.need(pickStatOk(pick.by, earlier), `${path}.by`, 'must be trait.<name>, drunk, or trust:/tension:/attraction: with an earlier role (only trust:pet with the pet)');
  if (pick.order !== undefined) r.need(['max', 'min'].includes(pick.order), `${path}.order`, 'must be max or min');
}

function pickStatOk(by, earlier) {
  if (by === 'drunk') return true;
  if (typeof by !== 'string') return false;
  if (by.startsWith('trait.')) return TRAITS.includes(by.slice(6));
  const [stat, slot] = by.split(':');
  if (slot === 'pet') return stat === 'trust'; // a pair with the pet only has trust
  return PICK_PAIR_STATS.includes(stat) && relTarget(earlier, slot);
}

// Who could ever fill a role, going only by what never changes: the cast seed.
function staticCandidates(cast, def) {
  const who = def.who ?? 'present';
  const where = def.where ?? {};
  const barred = asArray(where.not).map((name) => (name === 'bridge' ? cast.bridgeId : cast.ownerId));
  return staticPool(cast, who).filter((id) => (where.tag === undefined || cast.hasTag(id, where.tag))
    && (!Array.isArray(where.tagsAny) || where.tagsAny.some((tag) => cast.hasTag(id, tag)))
    && (where.notTag === undefined || !cast.hasTag(id, where.notTag))
    && (!isBool(where.resident) || cast.isResident(id) === where.resident)
    && (where.group === undefined || cast.groupOf(id) === where.group)
    && (!isBool(where.protected) || cast.isProtected(id) === where.protected)
    && !(barred.includes(id) && who !== 'player'));
}

function staticPool(cast, who) {
  if (who === 'player') return cast.eligiblePlayerIds();
  if (who === 'pet') return cast.petId ? [cast.petId] : [];
  if (who === 'owner') return [cast.ownerId];
  if (who === 'bridge') return cast.bridgeId ? [cast.bridgeId] : [];
  if (who === 'host') return [cast.ownerId, cast.seedPartnerOf(cast.ownerId)].filter(Boolean);
  if (who === 'resident') return cast.residentIds;
  if (who === 'namesake') return cast.humanIds.filter((id) => cast.namesakesOf(id).length > 0);
  return who.startsWith('group:') ? cast.humanIds.filter((id) => cast.groupOf(id) === who.slice(6)) : cast.humanIds;
}

function checkRecall(r, path, { beat, env }) {
  const { recall } = beat;
  if (recall === undefined) return;
  if (!r.need(isObject(recall), path, 'must be an object: { role, tags, minAgeDays, maxAgeDays }')) return;
  checkKeys(r, path, recall, ['role', 'tags', 'minAgeDays', 'maxAgeDays']);
  if (recall.role !== undefined) r.need(env.roles.has(recall.role), `${path}.role`, `unknown role "${recall.role}"`);
  if (recall.tags !== undefined) r.need(isStrList(recall.tags), `${path}.tags`, 'must be an array of strings');
  for (const key of ['minAgeDays', 'maxAgeDays']) if (recall[key] !== undefined) r.need(isInt(recall[key]) && recall[key] >= 0, `${path}.${key}`, 'must be a whole number of days');
  if (isInt(recall.minAgeDays) && isInt(recall.maxAgeDays)) r.need(recall.maxAgeDays >= recall.minAgeDays, `${path}.maxAgeDays`, 'must not be less than minAgeDays');
}

// --- chat, feed, choice ---------------------------------------------------------------------------

// A label is shown before its option or reply is picked, so a prop that option sets is not there yet.
function checkLabelProps(r, path, label, effects) {
  if (!isStr(label)) return;
  const own = new Set(asArray(effects).filter((fx) => isObject(fx) && fx.op === 'prop').map((fx) => `${fx.who}.${fx.key}`));
  for (const [, token] of label.matchAll(SLOT)) {
    const m = PERSON.exec(token);
    if (m?.[3] && own.has(`${m[1]}.${m[3]}`)) r.warn(path, `{${token}} is set by this very option, and a label is shown before it is picked: the beat only plays once "${m[3]}" is already set`);
  }
}

// Someone who can post or text: a role or a named person, never the player and never the pet.
function checkSender(r, path, name, env, what) {
  if (!r.need(knownRef(env, name), path, `unknown slot "${name}"`)) return;
  r.need(!isPlayerRef(env, name), path, `the player never ${what} on their own`);
  r.need(!isPetRef(env, name), path, `the pet cannot ${what === 'posts' ? 'post' : 'text'}`);
}

function checkChat(V, path, entries, B) {
  const { r } = V;
  if (entries === undefined) return;
  if (!r.need(Array.isArray(entries), path, 'must be an array')) return;
  entries.forEach((entry, i) => checkChatEntry(V, `${path}[${i}]`, entry, B));
}

function checkChatEntry(V, path, entry, B) {
  const { r } = V;
  const { env } = B;
  if (!r.need(isObject(entry), path, 'must be an object: { thread, from, text }')) return;
  checkKeys(r, path, entry, ['thread', 'from', 'text', 'replies']);
  checkSender(r, `${path}.from`, entry.from, env, 'texts');
  checkThread(r, `${path}.thread`, entry, B);
  checkText(r, `${path}.text`, entry.text, env, { spoken: true });
  if (entry.replies === undefined) return;
  if (!r.need(Array.isArray(entry.replies) && entry.replies.length > 0, `${path}.replies`, 'must be a non-empty array')) return;
  const seen = new Set();
  entry.replies.forEach((reply, i) => {
    const p = `${path}.replies[${reply?.id ?? i}]`;
    if (!r.need(isObject(reply), p, 'must be an object: { id, label, tone }')) return;
    checkKeys(r, p, reply, ['id', 'label', 'tone', 'effects', 'then']);
    r.need(isStr(reply.id) && !seen.has(reply.id), `${p}.id`, 'must be an id, unique among the replies');
    seen.add(reply.id);
    checkText(r, `${p}.label`, reply.label, env, { spoken: true });
    checkLabelProps(r, `${p}.label`, reply.label, reply.effects);
    r.need(TONES.includes(reply.tone), `${p}.tone`, oneOf(TONES));
    checkEffects(V, `${p}.effects`, reply.effects, B, true);
    checkChat(V, `${p}.then`, reply.then, B);
  });
}

function checkThread(r, path, entry, { env, pack }) {
  const { thread } = entry;
  if (thread === 'house' || thread === 'crew') return;
  if (thread === 'event') {
    if (pack.kind === 'ambient') r.warn(path, 'there is no event thread outside a night out: this becomes a DM');
    return;
  }
  const slot = typeof thread === 'string' && thread.startsWith('dm:') ? thread.slice(3) : null;
  if (!r.need(slot !== null, path, 'must be house, crew, event or dm:<slot>')) return;
  if (!r.need(knownRef(env, slot) && !isPlayerRef(env, slot) && !isPetRef(env, slot), path, `dm:${slot} must name a role other than the player or the pet`)) return;
  if (slot !== entry.from) r.warn(path, `a DM with ${slot} can only be sent by ${slot}: this is rerouted`);
}

function checkFeed(V, path, entries, { env }) {
  const { r } = V;
  if (entries === undefined) return;
  if (!r.need(Array.isArray(entries), path, 'must be an array')) return;
  entries.forEach((entry, i) => {
    const p = `${path}[${i}]`;
    if (!r.need(isObject(entry), p, 'must be an object: { from, kind, caption }')) return;
    checkKeys(r, p, entry, ['from', 'kind', 'caption', 'tags', 'with']);
    checkSender(r, `${p}.from`, entry.from, env, 'posts');
    r.need(FEED_KINDS.includes(entry.kind), `${p}.kind`, oneOf(FEED_KINDS));
    checkText(r, `${p}.caption`, entry.caption, env, { spoken: true });
    if (entry.tags !== undefined) r.need(isStrList(entry.tags), `${p}.tags`, 'must be an array of strings');
    if (entry.with !== undefined) checkRefs(r, `${p}.with`, entry.with, env);
  });
}

function checkChoice(V, path, B) {
  const { r } = V;
  const { beat, env, pack, fixed } = B;
  const { choice } = beat;
  if (choice === undefined) return;
  if (!r.need(isObject(choice), path, 'must be an object: { prompt, options }')) return;
  checkKeys(r, path, choice, ['prompt', 'options']);
  r.need(env.playerRoles.size > 0, path, 'a choice needs a role with who: "player" in the beat');
  r.need(pack.kind !== 'ambient', path, 'ambient beats cannot hold a choice: ask with chat replies instead');
  r.need(fixed !== 'outro', path, 'the outro cannot hold a choice: the night is over');
  checkText(r, `${path}.prompt`, choice.prompt, env);
  if (!r.need(Array.isArray(choice.options) && choice.options.length >= 2 && choice.options.length <= 4, `${path}.options`, 'must have two to four options')) return;
  const seen = new Set();
  choice.options.forEach((option, i) => {
    const p = `${path}.options[${option?.id ?? i}]`;
    if (!r.need(isObject(option), p, 'must be an object: { id, label, tone }')) return;
    checkKeys(r, p, option, ['id', 'label', 'tone', 'narration', 'chat', 'feed', 'effects', 'when']);
    r.need(isStr(option.id) && !seen.has(option.id), `${p}.id`, 'must be an id, unique among the options');
    seen.add(option.id);
    checkText(r, `${p}.label`, option.label, env, { spoken: true });
    checkLabelProps(r, `${p}.label`, option.label, option.effects);
    r.need(TONES.includes(option.tone), `${p}.tone`, oneOf(TONES));
    if (option.narration !== undefined) checkTexts(r, `${p}.narration`, option.narration, env);
    checkChat(V, `${p}.chat`, option.chat, B);
    checkFeed(V, `${p}.feed`, option.feed, B);
    checkEffects(V, `${p}.effects`, option.effects, B, true);
    checkWhen(V, `${p}.when`, option.when, pack);
  });
}

// --- effects --------------------------------------------------------------------------------------

function checkRef(r, path, name, env) {
  return r.need(typeof name === 'string' && knownRef(env, name), path, `unknown slot "${name}"`);
}

function checkRefs(r, path, names, env) {
  if (!r.need(Array.isArray(names), path, 'must be a list of slot names')) return;
  names.forEach((name, i) => checkRef(r, `${path}[${i}]`, name, env));
}

// `picked` marks effects the player chose (a choice option or a chat reply).
function checkEffects(V, path, effects, B, picked) {
  const { r } = V;
  if (effects === undefined) return;
  if (!r.need(Array.isArray(effects), path, 'must be an array')) return;
  effects.forEach((fx, i) => {
    const p = `${path}[${i}]`;
    if (!r.need(isObject(fx), p, 'must be an object with an "op"')) return;
    if (!r.need(EFFECT_OPS.includes(fx.op), `${p}.op`, `unknown op "${fx.op}": ${oneOf(EFFECT_OPS)}`)) return;
    checkKeys(r, p, fx, ['op', ...EFFECT_FIELDS[fx.op]]);
    EFFECT_CHECKS[fx.op](V, p, fx, B, picked);
    if (B.pack.kind === 'ambient' && SCENARIO_ONLY_OPS.includes(fx.op)) r.warn(p, `"${fx.op}" does nothing outside a night out`);
  });
}

const EFFECT_FIELDS = {
  pair: ['a', 'b', 'trust', 'tension', 'attraction', 'attractionBack'],
  status: ['a', 'b', 'set'],
  char: ['who', 'drunk', 'energy', 'mood', 'trait'],
  world: WORLD_STATS,
  memory: ['text', 'who', 'tags', 'weight'],
  rumor: ['text', 'about', 'valence', 'juicy', 'witnesses'],
  flag: ['set', 'clear'],
  ripple: ['tag'],
  leave: ['who'],
  arrive: ['who'],
  moment: ['caption', 'about', 'risk'],
  mini: ['game', 'with'],
  queue: ['beat', 'in'],
  offer: ['scenario', 'days'],
  prop: ['who', 'key', 'value', 'oneOf'],
  end: [],
};

function checkDelta(r, path, value, limit) {
  if (value === undefined) return;
  if (r.need(isNum(value), path, 'must be a number') && Math.abs(value) > limit) r.warn(path, `is beyond ±${limit} and will be clamped`);
}

function checkTwo(r, path, fx, env) {
  const ok = [checkRef(r, `${path}.a`, fx.a, env), checkRef(r, `${path}.b`, fx.b, env)].every(Boolean);
  return ok && r.need(fx.a !== fx.b, path, '"a" and "b" must be different people');
}

const EFFECT_CHECKS = {
  pair({ r }, path, fx, { env }, picked) {
    const deltas = ['trust', 'tension', 'attraction', 'attractionBack'];
    for (const key of deltas) checkDelta(r, `${path}.${key}`, fx[key], 15);
    r.need(deltas.some((key) => fx[key] !== undefined), path, 'needs at least one of trust, tension, attraction, attractionBack');
    if (!checkTwo(r, path, fx, env)) return;
    const romance = fx.attraction !== undefined || fx.attractionBack !== undefined;
    if (romance) r.need(!isPetRef(env, fx.a) && !isPetRef(env, fx.b), path, 'nobody is attracted to the pet');
    if (picked) return;
    if (fx.attraction !== undefined) r.need(!isPlayerRef(env, fx.a), `${path}.attraction`, 'the player\'s attraction only changes inside a choice option or a reply');
    if (fx.attractionBack !== undefined) r.need(!isPlayerRef(env, fx.b), `${path}.attractionBack`, 'the player\'s attraction only changes inside a choice option or a reply');
  },
  status({ r }, path, fx, { env }, picked) {
    r.need(SETTABLE_STATUSES.includes(fx.set), `${path}.set`, oneOf(SETTABLE_STATUSES));
    if (!checkTwo(r, path, fx, env)) return;
    r.need(!isPetRef(env, fx.a) && !isPetRef(env, fx.b), path, 'the pet has no relationship status');
    if (!picked) r.need(!isPlayerRef(env, fx.a) && !isPlayerRef(env, fx.b), path, 'the player\'s relationship status only changes inside a choice option or a reply');
  },
  char({ r }, path, fx, { env }) {
    checkRef(r, `${path}.who`, fx.who, env);
    checkDelta(r, `${path}.drunk`, fx.drunk, 30);
    checkDelta(r, `${path}.energy`, fx.energy, 30);
    if (fx.mood !== undefined) r.need(MOODS.includes(fx.mood), `${path}.mood`, oneOf(MOODS));
    if (fx.trait !== undefined && r.need(isObject(fx.trait), `${path}.trait`, 'must be { name: delta }')) {
      for (const [name, delta] of Object.entries(fx.trait)) {
        r.need(TRAITS.includes(name), `${path}.trait.${name}`, oneOf(TRAITS));
        checkDelta(r, `${path}.trait.${name}`, delta, 5);
      }
    }
  },
  world({ r }, path, fx) {
    for (const stat of WORLD_STATS) checkDelta(r, `${path}.${stat}`, fx[stat], 20);
    r.need(WORLD_STATS.some((stat) => fx[stat] !== undefined), path, `needs at least one of ${WORLD_STATS.join(', ')}`);
  },
  memory({ r }, path, fx, { env }) {
    checkText(r, `${path}.text`, fx.text, env);
    checkRefs(r, `${path}.who`, fx.who ?? [], env);
    if (fx.tags !== undefined) r.need(isStrList(fx.tags), `${path}.tags`, 'must be an array of strings');
    if (fx.weight !== undefined) r.need(isNum(fx.weight) && fx.weight >= 1 && fx.weight <= 3, `${path}.weight`, 'must be 1-3');
  },
  rumor({ r }, path, fx, { env }) {
    checkText(r, `${path}.text`, fx.text, env, { spoken: true });
    if (r.need(Array.isArray(fx.about) && fx.about.length > 0, `${path}.about`, 'must name at least one slot')) checkRefs(r, `${path}.about`, fx.about, env);
    if (fx.valence !== undefined) r.need(isNum(fx.valence) && fx.valence >= -1 && fx.valence <= 1, `${path}.valence`, 'must be between -1 and 1');
    if (fx.juicy !== undefined) r.need(isNum(fx.juicy) && fx.juicy >= 1 && fx.juicy <= 3, `${path}.juicy`, 'must be 1-3');
    if (fx.witnesses !== undefined) checkRefs(r, `${path}.witnesses`, fx.witnesses, env);
  },
  flag({ r }, path, fx) {
    r.need(isStr(fx.set) !== isStr(fx.clear), path, 'needs exactly one of "set" or "clear": a flag name');
  },
  ripple(V, path, fx, { pack, beat }) {
    if (!V.r.need(RIPPLE_TAGS.includes(fx.tag), `${path}.tag`, oneOf(RIPPLE_TAGS))) return;
    if (pack.kind === 'ripple' && RIPPLE_TAGS.includes(beat.ripple)) V.rippleEdges.push({ from: beat.ripple, to: fx.tag, path: `${path}.tag` });
  },
  leave({ r }, path, fx, { env }) {
    if (checkRef(r, `${path}.who`, fx.who, env)) r.need(!isPlayerRef(env, fx.who), `${path}.who`, 'the player does not leave on their own: use "end" in an option');
  },
  arrive({ r }, path, fx, { env }) {
    if (!checkRef(r, `${path}.who`, fx.who, env)) return;
    if (env.roles.has(fx.who) && env.roles.get(fx.who)?.who !== 'absent') r.warn(`${path}.who`, 'only a role cast with who: "absent" can arrive');
  },
  moment({ r }, path, fx, { env }) {
    checkText(r, `${path}.caption`, fx.caption, env, { spoken: true });
    checkRefs(r, `${path}.about`, fx.about ?? [], env);
    r.need(MOMENT_RISKS.includes(fx.risk), `${path}.risk`, oneOf(MOMENT_RISKS));
  },
  mini({ r }, path, fx, { env }) {
    r.need(MINI_GAMES.includes(fx.game), `${path}.game`, oneOf(MINI_GAMES));
    if (fx.with !== undefined) checkRefs(r, `${path}.with`, fx.with, env);
  },
  queue(V, path, fx) {
    V.r.need(V.beats.has(fx.beat), `${path}.beat`, `unknown beat "${fx.beat}"`);
    if (fx.in !== undefined) V.r.need(isInt(fx.in) && fx.in >= 1, `${path}.in`, 'must be a whole number of beats, 1 or more');
  },
  offer(V, path, fx) {
    V.r.need(V.scenarios.has(fx.scenario), `${path}.scenario`, `unknown scenario "${fx.scenario}": must be the id of a night-out pack`);
    if (fx.days !== undefined) V.r.need(isInt(fx.days) && fx.days >= 1, `${path}.days`, 'must be a whole number of days, 1 or more');
  },
  prop({ r }, path, fx, { env }, picked) {
    if (checkRef(r, `${path}.who`, fx.who, env) && !picked) r.need(!isPlayerRef(env, fx.who), `${path}.who`, 'the player\'s props are only set inside a choice option or a reply');
    // The sober driver is sober: the role that gets `ride` has to be cast from people who are.
    if (fx.key === RIDE_PROP && env.roles.has(fx.who) && !isPlayerRef(env, fx.who)) {
      const range = env.roles.get(fx.who)?.where?.drunk;
      r.need(isRange(range) && range[1] <= SOBER_MAX, `${path}.who`, `"${RIDE_PROP}" marks tonight's sober driver: role "${fx.who}" needs where { drunk: [0, ${SOBER_MAX}] } or less`);
    }
    r.need(ID.test(fx.key ?? '') && !RESERVED_PROP_KEYS.includes(fx.key), `${path}.key`, `must be a snake_case key other than ${RESERVED_PROP_KEYS.join(', ')}`);
    const one = fx.value !== undefined;
    const many = fx.oneOf !== undefined;
    if (!r.need(one !== many, path, 'needs exactly one of "value" or "oneOf"')) return;
    if (one) checkText(r, `${path}.value`, fx.value, NO_SLOTS);
    else if (r.need(Array.isArray(fx.oneOf) && fx.oneOf.length > 0, `${path}.oneOf`, 'must be a non-empty list')) fx.oneOf.forEach((value, i) => checkText(r, `${path}.oneOf[${i}]`, value, NO_SLOTS));
  },
  end() {},
};
