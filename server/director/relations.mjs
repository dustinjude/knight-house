// Pairs: trust, tension, attraction and status between two people, with every guard in ground rules 3 and 4.
import { pairKey } from './cast.mjs';
import { hashInt } from './rng.mjs';
import { clamp, clamp100, clampAbs, unique } from './util.mjs';
import { emit, logLine, nextId, recapOf, trimStart } from './run.mjs';
import { LIMITS } from './constants.mjs';

const CLASH_RISE = 8;
const CRUSH_AT = 60;
const TALKING_FROM = ['none', 'crush', 'exes'];
const DATING_FROM = ['none', 'crush', 'talking', 'exes'];
const EXES_FROM = ['dating', 'talking'];
const NONE_FROM = ['talking', 'crush', 'exes'];

// Where a pair starts. A pure function of the seed and the two ids, so it never depends on call order.
export function baselinePair(eng, seed, a, b) {
  const { cast } = eng;
  const key = pairKey(a, b);
  const roll = (lo, hi, what) => hashInt(lo, hi, seed, 'pair', key, what);
  if (cast.isPet(a) || cast.isPet(b)) return { trust: roll(60, 85, 'trust') };
  const romance = cast.romanceAllowed(a, b);
  const attr = (id) => (romance ? roll(5, 35, `attr:${id}`) : 0);
  const pair = { trust: 0, tension: roll(0, 12, 'tension'), attr: { [a]: attr(a), [b]: attr(b) }, status: 'none', since: 0 };
  if (cast.isSeedPartner(a, b) || cast.isProtectedPair(a, b)) return { ...pair, trust: 88, attr: { [a]: 90, [b]: 90 }, status: 'dating' };
  if (cast.isSeedExes(a, b)) return { ...pair, trust: roll(68, 78, 'trust'), attr: { [a]: roll(55, 70, `attr:${a}`), [b]: roll(55, 70, `attr:${b}`) }, status: 'exes' };
  if (cast.isFamily(a, b)) return { ...pair, trust: roll(85, 92, 'trust'), tension: 0 };
  if (cast.isBond(a, b)) return { ...pair, trust: roll(80, 88, 'trust') };
  const housemates = cast.isResident(a) && cast.isResident(b) ? 8 : 0;
  const [lo, hi] = cast.isBridge(a) || cast.isBridge(b) ? [50, 66] : cast.sameGroup(a, b) ? [48, 66] : [28, 44];
  return { ...pair, trust: roll(lo, hi, 'trust') + housemates };
}

// Reading never creates a pair; writing does ("created on first touch").
export const readPair = (run, a, b) => run.state.pairs[pairKey(a, b)] ?? baselinePair(run.eng, run.state.seed, a, b);

export function touchPair(run, a, b) {
  const key = pairKey(a, b);
  return (run.state.pairs[key] ??= baselinePair(run.eng, run.state.seed, a, b));
}

export const trustOf = (run, a, b) => readPair(run, a, b).trust;
export const tensionOf = (run, a, b) => readPair(run, a, b).tension ?? 0;
export const attractionOf = (run, from, to) => readPair(run, from, to).attr?.[from] ?? 0;
export const statusOf = (run, a, b) => readPair(run, a, b).status ?? 'none';

// How `of` reads `toward`: the react() dispositions.
export function disposition(run, of, toward) {
  const pair = readPair(run, of, toward);
  const score = pair.trust - (pair.tension ?? 0) - 50;
  if (score >= 15) return 'warm';
  return score <= -15 ? 'cold' : 'neutral';
}

// Who `id` is dating, or null. Dating pairs are always stored, so the save is the whole truth.
export function partnerOf(run, id) {
  const map = (run.memo.dating ??= datingMap(run.state));
  return map[id] ?? null;
}

function datingMap(state) {
  const map = {};
  for (const [key, pair] of Object.entries(state.pairs)) {
    if (pair.status !== 'dating') continue;
    const [a, b] = key.split('|');
    map[a] = b;
    map[b] = a;
  }
  return map;
}

// Is `id` talking to anyone right now?
export function isTalking(run, id) {
  return Object.entries(run.state.pairs).some(([key, pair]) => pair.status === 'talking' && key.split('|').includes(id));
}

const freeFor = (run, id, other) => [null, other].includes(partnerOf(run, id));

// Ground rule 4 in full: the static rules, and nobody starts something while dating a third person.
export function canRomance(run, a, b) {
  return run.eng.cast.romanceAllowed(a, b) && freeFor(run, a, b) && freeFor(run, b, a);
}

// The `pair` effect. deltas: { trust, tension, attraction (a toward b), attractionBack (b toward a) }.
export function changePair(run, a, b, deltas, opts = {}) {
  const { cast } = run.eng;
  if (!cast.has(a) || !cast.has(b) || a === b) return;
  const limit = opts.limit ?? LIMITS.pair;
  const pair = touchPair(run, a, b);
  if (deltas.trust) pair.trust = clamp100(pair.trust + clampAbs(deltas.trust, limit));
  if (!pair.attr) return; // the pet: trust is all there is
  if (deltas.tension) changeTension(run, pair, a, b, clampAbs(deltas.tension, limit));
  if (deltas.attraction) changeAttraction(run, pair, a, b, clampAbs(deltas.attraction, limit), opts);
  if (deltas.attractionBack) changeAttraction(run, pair, b, a, clampAbs(deltas.attractionBack, limit), opts);
  sweepPair(run, a, b);
}

function changeTension(run, pair, a, b, delta) {
  const shielded = run.eng.cast.isProtectedPair(a, b);
  const before = pair.tension;
  const step = shielded ? Math.trunc(delta / 2) : delta;
  pair.tension = clamp(Math.round(before + step), 0, shielded ? 60 : 100);
  const rise = pair.tension - before;
  if (rise >= 5) bumpDrama(run, Math.floor(rise / 5));
  if (rise >= CLASH_RISE) noteClash(run, a, b);
}

// The player's own attraction only moves inside something the player picked.
function changeAttraction(run, pair, from, to, delta, opts) {
  if (!run.eng.cast.romanceAllowed(from, to)) return;
  if (from === run.state.playerId && !opts.byPlayer) return;
  pair.attr[from] = clamp100(pair.attr[from] + delta);
}

export function bumpDrama(run, amount) {
  run.state.world.drama = clamp100(run.state.world.drama + amount);
}

// A cross-group flare-up between two people who are both at tonight's scenario.
function noteClash(run, a, b) {
  const sc = run.state.scenario;
  if (!sc || run.eng.cast.sameGroup(a, b)) return;
  if (sc.present.includes(a) && sc.present.includes(b)) run.clash ??= { a, b };
}

// The `status` effect. Returns true when it took; a refused change does nothing.
export function setStatus(run, a, b, to, opts = {}) {
  if (!statusAllowed(run, a, b, to, opts)) return false;
  writeStatus(run, a, b, to);
  return true;
}

function statusAllowed(run, a, b, to, opts) {
  const { cast } = run.eng;
  if (!cast.isHuman(a) || !cast.isHuman(b) || a === b) return false;
  if (cast.isFamily(a, b) || cast.isProtectedPair(a, b)) return false;
  if ([a, b].includes(run.state.playerId) && !opts.byPlayer) return false;
  const from = statusOf(run, a, b);
  if (to === 'talking') return TALKING_FROM.includes(from) && canRomance(run, a, b);
  if (to === 'dating') return DATING_FROM.includes(from) && canRomance(run, a, b);
  if (to === 'exes') return EXES_FROM.includes(from);
  return to === 'none' && NONE_FROM.includes(from);
}

// The automatic half of the status machine, for one pair.
export function sweepPair(run, a, b) {
  const pair = run.state.pairs[pairKey(a, b)];
  if (!pair?.attr) return;
  const next = automaticStatus(run, pair, a, b);
  if (next) writeStatus(run, a, b, next);
}

function automaticStatus(run, pair, a, b) {
  const { status, tension, attr } = pair;
  if ((status === 'none' || status === 'crush') && tension >= 70) return 'beef';
  if (status === 'beef') return tension <= 35 ? 'none' : null;
  if (status === 'none' && Math.max(attr[a], attr[b]) >= CRUSH_AT && run.eng.cast.romanceAllowed(a, b)) return 'crush';
  if (status === 'crush' && attr[a] < 40 && attr[b] < 40) return 'none';
  return null;
}

export function sweepAll(run) {
  for (const key of Object.keys(run.state.pairs)) sweepPair(run, ...key.split('|'));
}

function writeStatus(run, a, b, to) {
  const pair = touchPair(run, a, b);
  const from = pair.status;
  if (from === to) return;
  pair.status = to;
  pair.since = run.state.clock.day;
  // `seen`: the change happened in front of the player (the view only lists couples the player knows about).
  if (witnessed(run, a, b)) pair.seen = true;
  else delete pair.seen;
  delete run.memo.dating;
  const change = { a, b, from, to };
  emit(run, { type: 'status', ...change });
  recapOf(run)?.statusChanges.push(change);
  const text = statusText(run, a, b, from, to);
  addMemory(run, { text, who: [a, b], tags: ['status', to], weight: to === 'crush' || to === 'none' ? 1 : 3 });
  logLine(run, 'status', text);
  if (to === 'beef') {
    bumpDrama(run, 5);
    noteClash(run, a, b);
  }
  if (to === 'exes') bumpDrama(run, 3);
}

// The player is in it, or it happened in a beat the player was shown (run.shown), or both were at the
// night the player is at. Rumour and drift move statuses out of sight.
function witnessed(run, a, b) {
  const { playerId, scenario } = run.state;
  if (a === playerId || b === playerId || run.shown === true) return true;
  return Boolean(scenario) && scenario.present.includes(a) && scenario.present.includes(b);
}

// Memory texts read after "that". The player is "you", like everywhere in narration.
function statusText(run, a, b, from, to) {
  const us = pairNames(run, a, b);
  // The player's own attraction only moves when the player picks something, so a crush that came from
  // the other side alone is told as theirs.
  const admirer = to === 'crush' && oneSidedFor(run, a, b);
  if (admirer) return `${run.eng.cast.firstName(admirer)} has a thing for you`;
  if (to === 'crush') return `there is a spark between ${us}`;
  if (to === 'talking') return `${us} are talking`;
  if (to === 'dating') return from === 'exes' ? `${us} got back together` : `${us} started dating`;
  if (to === 'exes') return `${us} broke up`;
  if (to === 'beef') return `${us} have beef`;
  if (from === 'beef') return `${us} squashed it`;
  if (from === 'crush') return `the spark between ${us} fizzled out`;
  return from === 'talking' ? `${us} stopped talking` : `${us} are cool again`;
}

// The other person, when the player is one of the two and the player's own attraction is short of a crush.
function oneSidedFor(run, a, b) {
  const player = run.state.playerId;
  if (a !== player && b !== player) return null;
  return readPair(run, a, b).attr[player] < CRUSH_AT ? (a === player ? b : a) : null;
}

export function pairNames(run, a, b) {
  const { cast } = run.eng;
  const player = run.state.playerId;
  if (a === player) return `you and ${cast.firstName(b)}`;
  if (b === player) return `you and ${cast.firstName(a)}`;
  return `${cast.firstName(a)} and ${cast.firstName(b)}`;
}

export function addMemory(run, { text, who = [], tags = [], weight = 1 }) {
  const { state } = run;
  const memory = { id: nextId(state, 'm'), day: state.clock.day, text, who: unique(who), tags: [...tags], weight: clamp(Math.round(weight), 1, 3) };
  state.memories.push(memory);
  trimStart(state.memories, LIMITS.memories);
  recapOf(run)?.highlights.push({ text, weight: memory.weight });
  return memory;
}

// One day passing: pairs settle back toward where they started, the house cools, everyone sobers up.
export function dailyDrift(run) {
  const { state, eng } = run;
  for (const key of Object.keys(state.pairs)) driftPair(run, key);
  const { world } = state;
  world.houseHeat = clamp100(world.houseHeat - 8);
  world.drama = clamp100(world.drama - 5);
  if (eng.cast.residentIds.some((id) => state.chars[id].traits.chill < 40)) world.mess = clamp100(world.mess - 5);
  for (const c of Object.values(state.chars)) morningReset(c);
  for (const [beatId, until] of Object.entries(state.cooldowns)) if (until <= state.clock.day) delete state.cooldowns[beatId];
}

function driftPair(run, key) {
  const { state, eng } = run;
  const [a, b] = key.split('|');
  const pair = state.pairs[key];
  const base = baselinePair(eng, state.seed, a, b);
  pair.trust += Math.sign(base.trust - pair.trust);
  if (!pair.attr) return;
  pair.tension = settle(pair.tension, base.tension, pair.status === 'beef' ? 1 : 3);
  if (pair.status !== 'dating' && pair.status !== 'talking') {
    for (const id of [a, b]) if (id !== state.playerId) pair.attr[id] = settle(pair.attr[id], base.attr[id], 1);
  }
  sweepPair(run, a, b);
}

// Falls by `step`, but never past the value the pair started with.
const settle = (value, floor, step) => (value <= floor ? value : Math.max(floor, value - step));

// Whoever overdid it wakes up 'tired': that is what a hangover looks like to content.
function morningReset(c) {
  c.mood = c.mood === 'wasted' || c.drunk >= 60 ? 'tired' : 'chill';
  c.drunk = 0;
  c.energy = 80;
}
