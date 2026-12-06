// A night out: who is offered what, who comes, and the loop of beats from intro to the morning after.
import { chance, hashFloat, hashInt, hashPick, randInt } from './rng.mjs';
import { clamp100, sortedBy, unique } from './util.mjs';
import { emit, logLine, nextId, worldDeltas } from './run.mjs';
import { DirectorError } from './errors.mjs';
import { DEFAULT_SIZE, DRINKING_KINDS, RIDE_PROP, RIPPLE, SLOT_MINUTES } from './constants.mjs';
import { dayInfo } from './calendar.mjs';
import { baselinePair, pairNames, sweepAll, trustOf } from './relations.mjs';
import { humansPresent, petPresent, propOf } from './people.mjs';
import { renderText } from './text.mjs';
import { bumpTone, openEventThread, postChats, postFeeds } from './social.mjs';
import { applyProps, applyRest, wastedCheck } from './effects.mjs';
import { gossipRound } from './gossip.mjs';
import { raiseOnce } from './ripples.mjs';
import { drawScenarioBeat, narrate, playAmbient, playBeat, playFixed, publicChoice, queuedBeat, rippleAnswer, whenHolds } from './beats.mjs';
import { toMorning } from './time.mjs';

const MINUTES_PER_BEAT = 20;
// Extra beats a night may run past its last one, each to answer a ripple that was still waiting.
const ENCORES = 3;
const QUIET_STEPS = 60;
const HIGHLIGHTS = 6;

// --- offers and attendance ------------------------------------------------------------------------

// Today's offers. Reads only: the blurb and who is going come from hashes of the day, not the rng.
export function tonight(run) {
  const info = dayInfo(run.eng, run.state.clock.day);
  const offers = [];
  for (const pack of run.eng.index.scenarioPacks) {
    const oneOff = isPending(run, pack.id);
    if (!oneOff && !onCalendar(run, pack, info)) continue;
    if (!offerWhenHolds(run, pack, oneOff)) continue;
    offers.push({ weight: pack.offer.weight ?? 1, offer: offerFor(run, pack, info, oneOff) });
  }
  return sortedBy(offers, ({ weight, offer }) => (offer.special ? 1000 : 0) + weight).map(({ offer }) => offer);
}

// Offers an `offer` effect put on the menu, still live today.
export const pendingOffers = (state) => (state.offers ?? []).filter((offer) => offer.untilDay >= state.clock.day);
const isPending = (run, scenarioId) => pendingOffers(run.state).some((offer) => offer.scenarioId === scenarioId);
const onCalendar = (run, pack, info) => pack.offer.tags.some((tag) => info.tags.includes(tag));

// `offer.when` hides an offer. Its `chance` is a hash of the day (the menu must not move the rng),
// and a one-off offer skips it: someone already asked.
function offerWhenHolds(run, pack, oneOff) {
  const { seed, clock } = run.state;
  const roll = (p) => oneOff || hashFloat(seed, 'offer', clock.day, pack.id) < p;
  return whenHolds(run, pack.offer.when, roll);
}

function offerFor(run, pack, info, oneOff) {
  const { state, eng } = run;
  const venue = eng.index.venues[pack.venue];
  const special = info.specials.find((s) => s.tags.some((tag) => pack.offer.tags.includes(tag)));
  const blurb = hashPick(pack.offer.blurbs, state.seed, 'blurb', state.clock.day, pack.id);
  return {
    scenarioId: pack.id, title: pack.title, blurb: renderText(run, blurb, { venueId: venue.id }),
    venue: { id: venue.id, name: venue.name }, kind: pack.kind, hosted: pack.hosted === true,
    special: oneOff || Boolean(special), label: special?.label ?? null,
    going: attendance(run, pack),
  };
}

// Who comes. A pure function of the save and the day, so the preview in tonight() is what startScenario uses.
export function attendance(run, pack) {
  const { state, eng: { cast } } = run;
  const spec = pack.cast ?? {};
  const base = spec.base ?? 'residents';
  const [lo, hi] = spec.size ?? DEFAULT_SIZE[base];
  const key = [state.seed, 'going', state.clock.day, pack.id];
  const going = new Set([state.playerId]);
  const others = cast.humanIds.filter((id) => id !== state.playerId);
  const target = hashInt(lo, hi, ...key, 'size');
  const eager = (id) => 0.6 * hashFloat(...key, id) + 0.4 * (state.chars[id].traits.social / 100);
  const dayTrust = (id) => state.dayTrust?.[id] ?? (state.clock.day === 0 ? baselinePair(run.eng, state.seed, state.playerId, id).trust : trustOf(run, state.playerId, id));
  if (base === 'small') addUntil(going, sortedBy(others, dayTrust), target);
  else {
    if (base === 'residents') for (const id of cast.residentIds) going.add(id);
    const home = cast.primaryGroupId;
    addUntil(going, sortedBy(others.filter((id) => cast.groupOf(id) === home), eager), target);
    // The other group comes more readily when the bridge is going.
    const pull = (spec.crossGroup ?? (base === 'everyone' ? 1 : 0)) * (going.has(cast.bridgeId) ? 1.4 : 0.6);
    const visitors = others.filter((id) => cast.groupOf(id) !== home && hashFloat(...key, 'cross', id) < pull);
    addUntil(going, sortedBy(visitors, eager), hi);
  }
  if (spec.pet && cast.petId) going.add(cast.petId);
  return cast.ids.filter((id) => going.has(id));
}

function addUntil(set, ids, size) {
  for (const id of ids) {
    if (set.size >= size) return;
    set.add(id);
  }
}

// `present` is a list of ids. Anything else is refused rather than read as a list (a string would
// otherwise be spread into letters and start a night with nobody but the player).
function checkedPresent(run, ids) {
  const { cast } = run.eng;
  if (!Array.isArray(ids)) throw new DirectorError('bad_present', '"present" must be a list of character ids');
  const unknown = ids.find((id) => !cast.has(id));
  if (unknown !== undefined) throw new DirectorError('unknown_character', `no character "${unknown}"`);
  const set = new Set([run.state.playerId, ...ids]);
  return cast.ids.filter((id) => set.has(id));
}

// --- start ----------------------------------------------------------------------------------------

function needScenario(run) {
  if (!run.state.scenario) throw new DirectorError('no_scenario', 'no night out is running');
  return run.state.scenario;
}

const packOf = (run) => run.eng.index.scenarios[run.state.scenario.id];
const beatRange = (phase) => (Array.isArray(phase.beats) ? phase.beats : [phase.beats, phase.beats]);

// opts.present overrides who came; opts.playerHost marks a night the player is throwing.
export function startScenario(run, scenarioId, opts) {
  const { state, eng } = run;
  if (state.scenario) throw new DirectorError('scenario_running', 'a night out is already running');
  // An own key only: a name like "constructor" is not a scenario just because every object has one.
  const known = typeof scenarioId === 'string' && Object.hasOwn(eng.index.scenarios, scenarioId);
  if (!known) throw new DirectorError('unknown_scenario', `no scenario "${String(scenarioId)}"`);
  const info = eng.index.scenarios[scenarioId];
  const { pack } = info;
  const options = opts ?? {};
  const present = options.present != null ? checkedPresent(run, options.present) : attendance(run, pack);
  state.offers = (state.offers ?? []).filter((offer) => offer.scenarioId !== scenarioId); // taken
  const runId = nextId(state, 'run');
  const thread = openEventThread(run, runId, pack.chatName ?? pack.title, present.filter(eng.cast.isHuman));
  state.clock.minutes = Math.max(state.clock.minutes, pack.start ?? SLOT_MINUTES.night);
  state.world.partyEnergy = clamp100(pack.energyStart ?? 40);
  state.scenario = {
    runId, id: pack.id, venueId: pack.venue, present, attended: [...present],
    phaseIndex: 0, beatsLeft: 0, beatCount: 0,
    phaseBeats: pack.phases.map((phase) => randInt(state, ...beatRange(phase))),
    fired: {}, flags: {}, props: {}, queue: [], ripples: [], choice: null, minis: [],
    energyPeak: state.world.partyEnergy, startDay: state.clock.day,
    threadId: thread.id, once: {}, ending: false, encores: 0, playerHost: options.playerHost === true,
    worldAtStart: { ...state.world },
    recap: { highlights: [], statusChanges: [], rumorIds: [] },
  };
  settlePhase(run, 0);
  emit(run, scenarioOutput(run, 'start'));
  logLine(run, 'scenario', `${pack.title} started`);
  playFixed(run, info.intro);
  announcePhase(run);
}

function scenarioOutput(run, event) {
  const sc = run.state.scenario;
  const { pack } = packOf(run);
  const venue = run.eng.index.venues[sc.venueId];
  return { type: 'scenario', event, scenarioId: sc.id, title: pack.title, venue: { id: venue.id, name: venue.name } };
}

// --- phases ---------------------------------------------------------------------------------------

function settlePhase(run, index) {
  const sc = run.state.scenario;
  const phase = packOf(run).pack.phases[index];
  sc.phaseIndex = index;
  sc.beatsLeft = sc.phaseBeats[index];
  if (phase.venue) sc.venueId = phase.venue;
  if (phase.at) moveClock(run, sc.startDay + (phase.at.dayOffset ?? 0), phase.at.minutes);
}

// A phase's `at` moves the night forward (a trip's second day). Each morning crossed is a real morning.
function moveClock(run, day, minutes) {
  const { clock } = run.state;
  const crossed = day > clock.day;
  if (crossed) toMorning(run, day - clock.day);
  if (minutes !== undefined) clock.minutes = crossed ? minutes : Math.max(clock.minutes, minutes);
}

function announcePhase(run) {
  const sc = run.state.scenario;
  const { phases } = packOf(run).pack;
  const phase = phases[sc.phaseIndex];
  emit(run, { type: 'phase', scenarioId: sc.id, phase: { id: phase.id, label: phase.label, index: sc.phaseIndex, count: phases.length } });
  narrate(run, phase.narration, { beatId: null, roles: {}, venueId: sc.venueId }, `phase:${phase.id}`);
}

function enterPhase(run, index) {
  settlePhase(run, index);
  announcePhase(run);
}

// --- the loop -------------------------------------------------------------------------------------

// Plays the next beat. While a choice is waiting it returns that choice again and nothing moves.
export function advance(run) {
  const sc = needScenario(run);
  if (sc.choice) {
    emit(run, { type: 'choice', choice: publicChoice(sc.choice) });
    return;
  }
  // A beat slot nothing could fill is skipped, so a call always has something to show.
  for (let i = 0; i < QUIET_STEPS && run.state.scenario && !run.out.length; i++) step(run);
}

function step(run) {
  const sc = run.state.scenario;
  const { pack } = packOf(run);
  const spent = sc.beatsLeft <= 0;
  const over = sc.ending || (spent && sc.phaseIndex >= pack.phases.length - 1);
  // A ripple is answered by the next beat. When the night has none left, it runs one more for the answer.
  const encore = over && sc.ripples.length > 0 && (sc.encores ?? 0) < ENCORES;
  if (over && !encore) return endScenario(run);
  if (!over && spent) {
    enterPhase(run, sc.phaseIndex + 1);
    if (sc.beatsLeft <= 0) return undefined;
  }
  tick(run, pack);
  sc.beatCount += 1;
  if (encore) sc.encores = (sc.encores ?? 0) + 1;
  else sc.beatsLeft -= 1;
  const hit = encore ? rippleBeat(run) : nextBeat(run);
  if (hit && encore) sc.phaseBeats[sc.phaseIndex] += 1;
  if (hit) playBeat(run, hit.entry, hit.ctx);
  return afterBeat(run);
}

// The answer to the first waiting ripple that has one.
function rippleBeat(run) {
  const sc = run.state.scenario;
  while (sc.ripples.length) {
    const hit = rippleAnswer(run, sc.ripples.shift());
    if (hit) return hit;
  }
  return null;
}

// A ripple's answer comes first, then a queued follow-up that is due, then a draw.
function nextBeat(run) {
  const sc = run.state.scenario;
  const answer = rippleBeat(run);
  if (answer) return answer;
  for (let i = dueIndex(sc); i >= 0; i = dueIndex(sc)) {
    const hit = queuedBeat(run, sc.queue.splice(i, 1)[0]);
    if (hit) return hit;
  }
  return drawScenarioBeat(run);
}

const dueIndex = (sc) => sc.queue.findIndex((queued) => queued.at <= sc.beatCount);

// Every beat: the clock moves, the room drinks and tires, and the party sags a little on its own.
function tick(run, pack) {
  const { state } = run;
  const sc = state.scenario;
  state.clock.minutes += pack.phases[sc.phaseIndex].minutesPerBeat ?? MINUTES_PER_BEAT;
  if (DRINKING_KINDS.includes(pack.kind)) for (const id of humansPresent(run)) drinkAndTire(run, id);
  state.world.partyEnergy = clamp100(state.world.partyEnergy - 2);
}

function drinkAndTire(run, id) {
  const { state } = run;
  const c = state.chars[id];
  c.energy = clamp100(c.energy - 3);
  if (id === state.playerId) return; // the player drinks when a choice says so, not on their own
  if (propOf(run, id, RIDE_PROP) !== null) return; // tonight's sober driver stays sober (ground rule 5)
  c.drunk = clamp100(c.drunk + 2 + Math.floor(c.traits.reckless / 20));
  wastedCheck(c);
}

function afterBeat(run) {
  const sc = run.state.scenario;
  if (!sc) return;
  sc.energyPeak = Math.max(sc.energyPeak, run.state.world.partyEnergy);
  autoRipples(run);
}

// --- automatic ripples ----------------------------------------------------------------------------

function autoRipples(run) {
  const { state } = run;
  const sc = state.scenario;
  const { pack } = packOf(run);
  const { world } = state;
  if (pack.hosted) {
    if (world.houseHeat >= 65) raiseOnce(run, RIPPLE.houseWarning, `houseHeat at ${world.houseHeat}`);
    // A party the owner only allowed on one condition (the planner's flag `owner_wary`) is over at the
    // first warning, once the warning's own scene has played; any other night ends at 85.
    const lastStraw = sc.flags.owner_wary && sc.raised?.[RIPPLE.houseWarning] && !sc.ripples.some((ripple) => ripple.tag === RIPPLE.houseWarning);
    if (world.houseHeat >= 85 || lastStraw) shutDown(run, pack);
    if (!sc.once[RIPPLE.petChaos] && petPresent(run) && world.mess >= 60 && chance(state, 0.2)) raiseOnce(run, RIPPLE.petChaos, `mess at ${world.mess}`);
  }
  if (world.partyEnergy >= 85 && humansPresent(run).length >= 12) raiseOnce(run, RIPPLE.crowdSurge, `partyEnergy at ${world.partyEnergy}`);
  if (run.clash) raiseOnce(run, RIPPLE.crossGroupClash, `tension between ${pairNames(run, run.clash.a, run.clash.b)}`, run.clash);
  run.clash = null;
}

// The owner has had enough: the night jumps to its last phase.
function shutDown(run, pack) {
  const sc = run.state.scenario;
  if (sc.flags.shutdown) return;
  sc.flags.shutdown = true;
  const last = pack.phases.length - 1;
  if (sc.phaseIndex < last) enterPhase(run, last);
}

// --- choices --------------------------------------------------------------------------------------

export function choose(run, optionId) {
  const sc = run.state.scenario;
  if (!sc?.choice) throw new DirectorError('no_choice', 'there is no choice waiting');
  const offered = sc.choice.options.some((option) => option.id === optionId);
  const option = run.eng.index.beats[sc.choice.beatId]?.beat.choice.options.find((o) => o.id === optionId);
  if (!offered || !option) throw new DirectorError('unknown_option', `"${optionId}" is not one of the options`);
  const ctx = { ...sc.choice.ctx, byPlayer: true };
  sc.choice = null;
  bumpTone(run, option.tone);
  applyProps(run, option.effects, ctx);
  const text = narrate(run, option.narration, ctx);
  postChats(run, option.chat, ctx);
  postFeeds(run, option.feed, ctx);
  applyRest(run, option.effects, ctx);
  logLine(run, 'choice', text ?? option.id);
  afterBeat(run);
}

// --- the end --------------------------------------------------------------------------------------

export function endScenario(run) {
  const { state } = run;
  const sc = needScenario(run);
  const info = packOf(run);
  sc.choice = null;
  playFixed(run, info.outro);
  emit(run, scenarioOutput(run, 'end'));
  logLine(run, 'scenario', `${info.pack.title} ended`);
  const nightWorld = { ...state.world };
  run.recap = sc.recap;
  state.scenario = null;
  state.world.partyEnergy = 0;
  // A ripple still waiting (the outro raised it, or the night was cut short) is answered after the
  // night like any ripple outside one: before this call returns, from the ripple packs.
  for (const pending of sc.ripples) if (!run.ripples.some((other) => other.tag === pending.tag)) run.ripples.push(pending);
  gossipRound(run);
  gossipRound(run);
  sweepAll(run);
  state.lastNight = {
    scenarioId: sc.id, title: info.pack.title, kind: info.pack.kind, hosted: info.pack.hosted === true,
    day: state.clock.day + 1, present: sc.present, attended: sc.attended ?? sc.present,
    highlights: topHighlights(run.recap.highlights), statusChanges: run.recap.statusChanges, rumorIds: run.recap.rumorIds,
    world: nightWorld, deltas: worldDeltas(sc.worldAtStart, nightWorld), energyPeak: sc.energyPeak,
  };
  run.recap = null;
  toMorning(run);
  playAmbient(run, 3, (entry) => Boolean(entry.beat.when?.after));
}

const topHighlights = (found) => unique(sortedBy(found, (h) => h.weight).map((h) => h.text)).slice(0, HIGHLIGHTS);
