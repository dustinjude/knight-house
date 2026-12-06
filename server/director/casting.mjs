// Filling a beat's roles from who is around, and binding a memory for {memory}.
import { pickOne, weightedIndex } from './rng.mjs';
import { asArray, inRange, sortedBy } from './util.mjs';
import { attractionOf, canRomance, partnerOf, statusOf, tensionOf, trustOf } from './relations.mjs';
import { hostId, presentSet, propOf, resolveRef, structural } from './people.mjs';
import { PEOPLE_SLOTS } from './constants.mjs';

const TRIES = 12;
const TOP = 3;

// Returns { slot: id } or null. `prebound` ({ slot: id }) are people to keep: the cast of the beat that
// queued this one, or the two a ripple is about. Someone is kept only while they still fit the role
// (its `who` pool, `where`, `rel`, and the props its text names); otherwise the role is cast fresh.
// `needs` ({ slot: [prop keys] }) are the props the beat's text names: a role is only given to someone who has them.
export function castRoles(run, beat, prebound = null, needs = null) {
  const talkers = sendersOf(beat);
  const defs = Object.entries(beat.roles ?? {}).map(([slot, def]) => [slot, withProps(def, needs?.[slot], talkers.has(slot))]);
  for (let attempt = 0; attempt < TRIES; attempt++) {
    const result = tryCast(run, defs, prebound);
    if (result.roles) return result.roles;
    if (result.failedAt === 0) return null; // nothing random came before the first role
  }
  return null;
}

const withProps = (def, keys, talks = false) => {
  const out = keys?.length ? { ...def, where: { ...def.where, hasProp: [...asArray(def.where?.hasProp), ...keys] } } : def;
  return talks ? { ...out, talks: true } : out;
};

// The roles that send a chat line somewhere in the beat (its own chat, an option's, a reply's `then`).
const SENDERS = new WeakMap();
export function sendersOf(beat) {
  if (SENDERS.has(beat)) return SENDERS.get(beat);
  const found = new Set();
  const walk = (chats) => {
    for (const entry of asArray(chats)) {
      if (typeof entry?.from === 'string') found.add(entry.from);
      for (const reply of asArray(entry?.replies)) walk(reply?.then);
    }
  };
  walk(beat.chat);
  for (const option of asArray(beat.choice?.options)) walk(option?.chat);
  SENDERS.set(beat, found);
  return found;
}

function tryCast(run, defs, prebound) {
  const roles = {};
  for (let i = 0; i < defs.length; i++) {
    const [slot, def] = defs[i];
    const kept = prebound?.[slot];
    // Someone kept for a later role is not handed to an earlier one: they are held back for their own
    // role for as long as they still fit it (who no longer fits is anybody's again).
    const held = defs.slice(i + 1).map(([later, laterDef]) => [prebound?.[later], laterDef])
      .filter(([id, laterDef]) => id && id !== kept && pool(run, laterDef).includes(id) && fits(run, id, laterDef, roles, true))
      .map(([id]) => id);
    const taken = Object.values(roles);
    const open = pool(run, def).filter((id) => !taken.includes(id));
    const keep = open.includes(kept) && fits(run, kept, def, roles);
    const free = open.filter((id) => !held.includes(id));
    const id = keep ? kept : choose(run, free.filter((c) => fits(run, c, def, roles)), def.pick, roles, def.talks);
    if (!id) return { failedAt: hopeless(run, def) ? 0 : i };
    roles[slot] = id;
  }
  return { roles };
}

// A role nobody around could fill whoever else was picked: retrying cannot help.
const hopeless = (run, def) => !asArray(def.rel).length && !pool(run, def).some((id) => matchesWhere(run, id, def.where));

function pool(run, def) {
  const { cast } = run.eng;
  const player = run.state.playerId;
  const here = presentSet(run);
  const who = def.who ?? 'present';
  const others = cast.humanIds.filter((id) => id !== player);
  const present = others.filter((id) => here.has(id));
  if (who === 'present') return present;
  if (who === 'player') return [player];
  if (who === 'absent') return others.filter((id) => !here.has(id));
  if (who === 'anyone') return others;
  if (who === 'resident') return present.filter(cast.isResident);
  if (who === 'namesake') return present.filter((id) => cast.namesakesOf(id).length > 0);
  if (who === 'host') return [hostId(run)].filter(Boolean);
  if (who === 'owner' || who === 'bridge') return [structural(run, who)].filter((id) => id && id !== player);
  if (who === 'pet') return cast.petId && here.has(cast.petId) ? [cast.petId] : [];
  return who.startsWith('group:') ? present.filter((id) => cast.groupOf(id) === who.slice(6)) : [];
}

// Could this person be in the role's `who` pool at all (before `where` and `rel`)?
export const inPool = (run, def, id) => pool(run, def).includes(id);

// Would every person in `bound` ({ slot: id }) be kept if the beat were cast now? No dice are rolled.
// A `rel` against a role that is neither bound nor the player cannot be judged yet and is let through.
export function canKeep(run, beat, bound, needs = null) {
  const roles = {};
  for (const [slot, raw] of Object.entries(beat.roles ?? {})) {
    const def = withProps(raw, needs?.[slot]);
    const id = bound[slot] ?? (def.who === 'player' ? run.state.playerId : undefined);
    if (id === undefined) continue;
    if (Object.values(roles).includes(id) || !pool(run, def).includes(id) || !fits(run, id, def, roles, true)) return false;
    roles[slot] = id;
  }
  return Object.keys(bound).every((slot) => roles[slot] === bound[slot]);
}

// `open`: roles later in the beat may not be cast yet, so a `rel` against one of them is not held against anyone.
function fits(run, id, def, roles, open = false) {
  return matchesWhere(run, id, def.where) && asArray(def.rel).every((cond) => matchesRel(run, id, cond, roles, open));
}

const WHERE = {
  tag: (run, id, tag) => run.eng.cast.hasTag(id, tag),
  tagsAny: (run, id, tags) => tags.some((tag) => run.eng.cast.hasTag(id, tag)),
  notTag: (run, id, tag) => !run.eng.cast.hasTag(id, tag),
  trait: (run, id, ranges) => Object.entries(ranges).every(([name, range]) => inRange(run.state.chars[id].traits[name], range)),
  drunk: (run, id, range) => inRange(run.state.chars[id].drunk, range),
  energy: (run, id, range) => inRange(run.state.chars[id].energy, range),
  mood: (run, id, moods) => asArray(moods).includes(run.state.chars[id].mood),
  resident: (run, id, want) => run.eng.cast.isResident(id) === want,
  group: (run, id, group) => run.eng.cast.groupOf(id) === group,
  single: (run, id, want) => (partnerOf(run, id) === null) === want,
  protected: (run, id, want) => run.eng.cast.isProtected(id) === want,
  not: (run, id, names) => asArray(names).every((name) => structural(run, name) !== id),
  present: (run, id, want) => presentSet(run).has(id) === want,
  wasThere: (run, id, want) => Boolean((run.state.lastNight?.attended ?? run.state.lastNight?.present)?.includes(id)) === want,
  hasProp: (run, id, keys) => asArray(keys).every((key) => propOf(run, id, key) !== null),
  noProp: (run, id, keys) => asArray(keys).every((key) => propOf(run, id, key) === null),
};

export function matchesWhere(run, id, where) {
  return Object.entries(where ?? {}).every(([key, value]) => (WHERE[key] ? WHERE[key](run, id, value) : true));
}

const REL = {
  trust: (run, id, other, range) => inRange(trustOf(run, id, other), range),
  tension: (run, id, other, range) => inRange(tensionOf(run, id, other), range),
  attraction: (run, id, other, range) => inRange(attractionOf(run, id, other), range),
  attractionBack: (run, id, other, range) => inRange(attractionOf(run, other, id), range),
  status: (run, id, other, statuses) => asArray(statuses).includes(statusOf(run, id, other)),
  sameGroup: (run, id, other, want) => run.eng.cast.sameGroup(id, other) === want,
  family: (run, id, other, want) => run.eng.cast.isFamily(id, other) === want,
  bond: (run, id, other, want) => run.eng.cast.isBond(id, other) === want,
  canRomance: (run, id, other, want) => canRomance(run, id, other) === want,
  rival: (run, id, other, want) => run.eng.cast.romanceAllowed(id, other) === want,
  namesakeOf: (run, id, other, want) => run.eng.cast.namesakesOf(id).includes(other) === want,
};

function matchesRel(run, id, cond, roles, open = false) {
  if (open && !Object.hasOwn(roles, cond.with) && !PEOPLE_SLOTS.includes(cond.with)) return true;
  const other = resolveRef(run, { roles }, cond.with);
  if (!other || other === id) return false;
  return Object.entries(cond).every(([key, value]) => (REL[key] ? REL[key](run, id, other, value) : true));
}

// "random", or the top three by a stat, one of them at random. A role that sends a chat line is drawn
// at random by weight 10 + chatty: the talkative text more.
function choose(run, candidates, pick, roles, talks = false) {
  if (!candidates.length) return null;
  if ((!pick || pick === 'random') && talks && candidates.length > 1) {
    return candidates[weightedIndex(run.state, candidates.map((id) => 10 + run.state.chars[id].traits.chatty))];
  }
  if (!pick || pick === 'random') return pickOne(run.state, candidates);
  const ranked = sortedBy(candidates, (id) => pickScore(run, id, pick.by, roles), pick.order);
  return pickOne(run.state, ranked.slice(0, TOP));
}

function pickScore(run, id, by, roles) {
  const c = run.state.chars[id];
  if (by === 'drunk') return c.drunk;
  if (by.startsWith('trait.')) return c.traits[by.slice(6)] ?? 0;
  const [stat, slot] = by.split(':');
  const other = resolveRef(run, { roles }, slot);
  if (!other) return 0;
  if (stat === 'trust') return trustOf(run, id, other);
  return stat === 'tension' ? tensionOf(run, id, other) : attractionOf(run, id, other);
}

// recall: { role?, tags?, minAgeDays?, maxAgeDays? }. Heavier memories come back more often. No memory, no beat.
export function recallMemory(run, recall, roles) {
  const { state } = run;
  const who = recall.role ? roles[recall.role] : null;
  const oldest = state.clock.day - (recall.minAgeDays ?? 0);
  const newest = recall.maxAgeDays === undefined ? -Infinity : state.clock.day - recall.maxAgeDays;
  const found = state.memories.filter((m) => m.day <= oldest && m.day >= newest
    && (!recall.role || m.who.includes(who))
    && (!recall.tags?.length || recall.tags.some((tag) => m.tags.includes(tag))));
  return found.length ? found[weightedIndex(state, found.map((m) => m.weight))] : null;
}
