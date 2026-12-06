// A beat: when it may fire, how likely it is, who it is about, and what playing it does.
import { chance, pickOne, rand, weightedIndex } from './rng.mjs';
import { asArray, inRange, sortedBy } from './util.mjs';
import { emit, logLine } from './run.mjs';
import { MIDNIGHT, ONE_AM } from './constants.mjs';
import { slotOf, todayTags } from './calendar.mjs';
import { humansPresent, petPresent, playerIs, propOf, structural, venueOf } from './people.mjs';
import { canKeep, castRoles, recallMemory } from './casting.mjs';
import { renderLine, renderText } from './text.mjs';
import { postChats, postFeeds, publicOption, saveContext } from './social.mjs';
import { applyProps, applyRest } from './effects.mjs';
import { phasesOf } from './index.mjs';

// `when`: every key present must hold. `chance` is rolled last, so it only costs a roll when it matters.
// `roll(p)` replaces the rng for callers that must not move it (the tonight() menu).
export function whenHolds(run, when, roll = null) {
  if (!when) return true;
  const { state } = run;
  const flags = state.scenario?.flags ?? {};
  for (const [stat, range] of Object.entries(when.world ?? {})) if (!inRange(state.world[stat], range)) return false;
  if (asArray(when.flags).some((flag) => !flags[flag])) return false;
  if (asArray(when.notFlags).some((flag) => flags[flag])) return false;
  const here = humansPresent(run).length;
  if (when.minPresent !== undefined && here < when.minPresent) return false;
  if (when.maxPresent !== undefined && here > when.maxPresent) return false;
  if (!asArray(when.playerIs).every((key) => playerIs(run, key))) return false;
  if (asArray(when.playerNot).some((key) => playerIs(run, key))) return false;
  if (when.clock && !inRange(state.clock.minutes, when.clock)) return false;
  if (when.slot !== undefined && !asArray(when.slot).includes(slotOf(state.clock.minutes))) return false;
  if (when.dayTags !== undefined && !asArray(when.dayTags).some((tag) => todayTags(run).includes(tag))) return false;
  if (when.after && !lastNightMatches(run, when.after)) return false;
  if (when.chance === undefined) return true;
  return roll ? roll(when.chance) : chance(state, when.chance);
}

// "Last night" is the night that ended this morning.
function lastNightMatches(run, after) {
  const last = run.state.lastNight;
  if (!last || last.day !== run.state.clock.day) return false;
  if (after.kinds && !asArray(after.kinds).includes(last.kind)) return false;
  return after.hosted === undefined || after.hosted === last.hosted;
}

// Everyone and everywhere a beat names without casting must exist, and must not be the player.
// A prop the text names on one of them ({host.costume}) must be set.
export function slotsOk(run, entry) {
  const named = entry.uses.every((name) => {
    if (name === 'venue') return Boolean(venueOf(run));
    if (name === 'spot') return Boolean(venueOf(run)?.spots?.length);
    const id = structural(run, name);
    return Boolean(id) && (name === 'pet' || id !== run.state.playerId);
  });
  const roles = entry.beat.roles ?? {};
  return named && Object.entries(entry.props ?? {}).every(([slot, keys]) => slot in roles
    || keys.every((key) => propOf(run, structural(run, slot), key) !== null));
}

// Rules that hold in a night and out of one.
function mayFire(run, entry) {
  const { beat } = entry;
  const { state } = run;
  if ((state.cooldowns[beat.id] ?? 0) > state.clock.day) return false;
  if (beat.tags?.includes('pet') && !petPresent(run)) return false;
  if (beat.choice && !state.scenario) return false;
  if (entry.house && !run.eng.cast.isResident(state.playerId)) return false; // the house chat is for the people who live there
  return slotsOk(run, entry);
}

// Rules of the night: times per night, and the beat that must have come first.
function mayFireTonight(run, entry) {
  const { fired } = run.state.scenario;
  const { beat } = entry;
  if ((fired[beat.id] ?? 0) >= (beat.max ?? 1)) return false;
  return !beat.after || Boolean(fired[beat.after]);
}

export function weightOf(run, entry) {
  const { world, clock } = run.state;
  const tags = entry.beat.tags ?? [];
  let weight = entry.beat.weight ?? 1;
  if (tags.includes('drama')) weight *= 0.6 + world.drama / 60;
  if (tags.includes('wholesome') && world.drama > 60) weight *= 1.5;
  if (tags.includes('chaos')) weight *= 0.5 + world.partyEnergy / 60;
  if (tags.includes('romance') && clock.minutes >= MIDNIGHT) weight *= 1.5;
  if (tags.includes('late') && clock.minutes >= ONE_AM) weight *= 2;
  return weight;
}

// Casts the roles and binds the memory. Null when the beat cannot be about anyone right now.
export function prepare(run, entry, prebound = null) {
  const { beat } = entry;
  const roles = castRoles(run, beat, prebound, entry.props);
  if (!roles) return null;
  const ctx = { beatId: entry.id, roles, venueId: venueOf(run)?.id ?? null, memory: null, spot: null };
  if (!beat.recall) return ctx;
  const memory = recallMemory(run, beat.recall, roles);
  return memory ? { ...ctx, memory: memory.text } : null;
}

// A weighted draw among beats that can actually be cast.
export function drawFrom(run, entries) {
  const pool = entries.slice();
  while (pool.length) {
    const i = weightedIndex(run.state, pool.map((entry) => weightOf(run, entry)));
    const ctx = prepare(run, pool[i]);
    if (ctx) return { entry: pool[i], ctx };
    pool.splice(i, 1);
  }
  return null;
}

// The best beat that can be cast: heaviest first. `about` ({ a, b }) are the people it should be about.
function bestOf(run, entries, about = null) {
  for (const entry of sortedBy(entries, (e) => weightOf(run, e))) {
    const ctx = prepare(run, entry, facing(run, entry, about));
    if (ctx) return { entry, ctx };
  }
  return null;
}

// Roles `a` and `b` of an answering beat keep the two people the ripple is about, whichever way round
// fits the beat's filters. When neither way fits, whoever of the two still fits a role keeps it and the
// rest is cast fresh (castRoles).
function facing(run, entry, about) {
  if (!about) return null;
  const swapped = { a: about.b, b: about.a };
  const keeps = (bound) => canKeep(run, entry.beat, bound, entry.props);
  return !keeps(about) && keeps(swapped) ? swapped : about;
}

export function narrate(run, variants, ctx, beatId = ctx.beatId) {
  const template = pickOne(run.state, asArray(variants));
  if (!template) return null;
  const text = renderLine(run, 'narration', template, ctx);
  emit(run, { type: 'narration', text, beatId });
  return text;
}

export function playBeat(run, entry, ctx) {
  const { beat } = entry;
  run.shown = true; // a beat is something the player is shown: what it changes, the player saw
  applyProps(run, beat.effects, ctx);
  const text = narrate(run, beat.narration, ctx);
  postChats(run, beat.chat, ctx);
  postFeeds(run, beat.feed, ctx);
  applyRest(run, beat.effects, ctx);
  run.shown = false;
  offerChoice(run, beat, ctx);
  markFired(run, beat);
  logLine(run, 'beat', text ?? beat.id);
}

function offerChoice(run, beat, ctx) {
  const sc = run.state.scenario;
  if (!beat.choice || !sc) return;
  const options = beat.choice.options
    .filter((option) => whenHolds(run, option.when))
    .map((option) => publicOption({ ...option, label: renderText(run, option.label, ctx) }));
  if (!options.length) return;
  sc.choice = { beatId: beat.id, prompt: renderLine(run, 'narration', beat.choice.prompt, ctx), options, ctx: saveContext(ctx) };
  emit(run, { type: 'choice', choice: publicChoice(sc.choice) });
}

export const publicChoice = ({ beatId, prompt, options }) => ({ beatId, prompt, options });

// Outside a night a beat rests at least a day, so the same morning does not repeat itself. Not the
// answer to a ripple: it has to be there whenever the event is raised, tonight included.
function markFired(run, beat) {
  const { state } = run;
  const sc = state.scenario;
  if (sc) sc.fired[beat.id] = (sc.fired[beat.id] ?? 0) + 1;
  const rest = sc || beat.ripple ? beat.cooldownDays ?? 0 : Math.max(1, beat.cooldownDays ?? 0);
  if (rest > 0) state.cooldowns[beat.id] = state.clock.day + rest;
}

// A pack's intro or outro: played once if it can be, with no draw.
export function playFixed(run, entry) {
  if (!entry || !slotsOk(run, entry) || !whenHolds(run, entry.beat.when)) return;
  const ctx = prepare(run, entry);
  if (ctx) playBeat(run, entry, ctx);
}

// --- a night's draw -------------------------------------------------------------------------------

function drawable(run, entries, phaseId) {
  return entries.filter((entry) => !entry.beat.ripple
    && (!phasesOf(entry.beat).length || phasesOf(entry.beat).includes(phaseId))
    && mayFireTonight(run, entry) && mayFire(run, entry) && whenHolds(run, entry.beat.when));
}

// One draw: an overlay pack's `share` is the chance the beat comes from it instead of the night's own.
export function drawScenarioBeat(run) {
  const sc = run.state.scenario;
  const { index } = run.eng;
  const info = index.scenarios[sc.id];
  const phaseId = info.pack.phases[sc.phaseIndex].id;
  const overlays = index.overlays.filter(({ pack }) => pack.into === 'any' || asArray(pack.into).includes(info.pack.kind));
  const chosen = pickOverlay(run, overlays);
  const sources = [chosen, info, ...overlays].filter(Boolean);
  for (const source of [...new Set(sources)]) {
    const hit = drawFrom(run, drawable(run, source.entries, phaseId));
    if (hit) return hit;
  }
  return null;
}

const MAX_OVERLAY_SHARE = 0.35;

function pickOverlay(run, overlays) {
  if (!overlays.length) return null;
  const total = overlays.reduce((sum, overlay) => sum + (overlay.pack.share ?? 0), 0);
  const scale = overlays.length > 1 && total > MAX_OVERLAY_SHARE ? MAX_OVERLAY_SHARE / total : 1;
  let roll = rand(run.state);
  for (const overlay of overlays) {
    roll -= (overlay.pack.share ?? 0) * scale;
    if (roll < 0) return overlay;
  }
  return null;
}

// A queued follow-up: it ignores phase, weight and times-per-night, but `when` still has to hold.
export function queuedBeat(run, queued) {
  const entry = run.eng.index.beats[queued.beatId];
  if (!entry || !mayFire(run, entry) || !whenHolds(run, entry.beat.when)) return null;
  const ctx = prepare(run, entry, queued.roles);
  return ctx ? { entry, ctx } : null;
}

// The beat that answers a ripple tonight: the night's own first, then the ripple packs.
export function rippleAnswer(run, { tag, about }) {
  const { index } = run.eng;
  const answers = (entries) => entries.filter((entry) => entry.beat.ripple === tag
    && mayFireTonight(run, entry) && mayFire(run, entry) && whenHolds(run, entry.beat.when));
  const own = index.scenarios[run.state.scenario.id].entries;
  return bestOf(run, answers(own), about) ?? bestOf(run, answers(index.ripple), about);
}

// --- between nights -------------------------------------------------------------------------------

// Plays up to `count` different ambient beats. `only` narrows the pool (the morning after a night).
// `lowWater` paces the draw: at most ceil(n / lowWater) of the n beats rested and allowed right now,
// so one while n <= lowWater and two while n <= 2 * lowWater: a quiet week is not used up in a morning.
export function playAmbient(run, count, only = () => true, lowWater = 0) {
  let pool = run.eng.index.ambient.filter((entry) => !entry.beat.ripple && only(entry) && mayFire(run, entry) && whenHolds(run, entry.beat.when));
  const limit = lowWater > 0 ? Math.min(count, Math.max(1, Math.ceil(pool.length / lowWater))) : count;
  for (let n = 0; n < limit && pool.length; n++) {
    const hit = drawFrom(run, pool);
    if (!hit) return;
    playBeat(run, hit.entry, hit.ctx);
    pool = pool.filter((entry) => entry !== hit.entry);
  }
}

// Ripples raised with no night running are answered from the ripple packs before the call returns:
// one answer per tag per call. An answer that raises its own tag again (or a tag that leads back to it)
// gets the `ripple` output and no second scene, so the call always ends.
export function answerPendingRipples(run) {
  const answered = (run.answered ??= new Set());
  while (run.ripples.length && !run.state.scenario) {
    const { tag, about } = run.ripples.shift();
    if (answered.has(tag)) continue;
    const entries = run.eng.index.ripple.filter((entry) => entry.beat.ripple === tag && mayFire(run, entry) && whenHolds(run, entry.beat.when));
    const hit = bestOf(run, entries, about);
    if (!hit) continue;
    answered.add(tag);
    playBeat(run, hit.entry, hit.ctx);
  }
}

// Dev and tests: play one beat by id, whatever its weight, phase or `when`. Returns false if it cannot be cast.
export function playBeatById(run, beatId, prebound = null) {
  const entry = run.eng.index.beats[beatId];
  const ctx = entry && prepare(run, entry, prebound);
  if (!ctx) return false;
  playBeat(run, entry, ctx);
  return true;
}
