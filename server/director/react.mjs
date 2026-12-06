// director.react(state, event): something was done in the world. One character answers it, one
// bystander reacts, and trust and the world move. The rules are content.reactions.events.
import { DirectorError } from './errors.mjs';
import { MOODS, REACTION_DELTAS, WORLD_STATS } from './constants.mjs';
import { weightedIndex } from './rng.mjs';
import { clamp, clamp100, clampAbs, sortedBy } from './util.mjs';
import { logLine } from './run.mjs';
import { addMemory, canRomance, changePair, disposition, readPair } from './relations.mjs';
import { hostId, humansPresent, venueOf } from './people.mjs';
import { changeChar, changeWorld } from './effects.mjs';
import { raiseOnce } from './ripples.mjs';
import { whenHolds } from './beats.mjs';
import { matchesWhere } from './casting.mjs';
import { renderText } from './text.mjs';
import { lineFits, speakLine } from './lines.mjs';

const AGREE = { was: 'were', is: 'are', has: 'have' };

// The rule for an event type, or null. A key that starts with "_" is a writer's note, not an event.
export function reactionRule(eng, type) {
  const events = eng.content.reactions?.events ?? {};
  return typeof type === 'string' && !type.startsWith('_') && Object.hasOwn(events, type) ? events[type] : null;
}

// event: { type, actorId? (the player), targetId?, intensity? 1-3 }. Returns the Reaction, already applied.
// `memory: false` leaves the rule's memory clause out, for a caller that records a fuller one itself.
export function react(run, event = {}, { memory = true } = {}) {
  const { state, eng } = run;
  const rule = reactionRule(eng, event?.type);
  if (!rule) throw new DirectorError('unknown_event', `no reaction for an event of type "${event?.type}"`);
  const actor = event.actorId ?? state.playerId;
  const named = event.targetId ?? null;
  for (const id of [actor, named]) if (id !== null && !eng.cast.has(id)) throw new DirectorError('unknown_character', `no character "${id}"`);
  const intensity = clamp(Math.round(Number(event.intensity) || 1), 1, 3);

  // A rule's `needs` are what must be true for it to be answered as written. A romantic rule is only
  // ever answered by the person it names (nobody stands in, and the pet is not a person): with nobody
  // to name, nothing happens. Otherwise, when a need fails, the rule's `otherwise` is the answer.
  const needs = rule.needs ?? {};
  if (needs.romance && !canAnswer(run, named, actor)) return nothingHappens(run, event.type);
  const speaker = speakerFor(run, rule.target, actor, named);
  const refused = (needs.romance && !canRomance(run, actor, speaker)) || (needs.actor !== undefined && !matchesWhere(run, actor, needs.actor));
  const by = !speaker ? {} : refused ? rule.otherwise ?? {} : rule.byDisposition?.[disposition(run, speaker, actor)] ?? {};
  const bystander = bystanderFor(run, refused ? rule.otherwise?.bystander : rule.bystander, actor, speaker);
  const roles = { actor };
  if (speaker) roles.target = speaker;
  if (bystander) roles.bystander = bystander;
  const ctx = { roles, venueId: venueOf(run)?.id ?? null };
  // A refusal moves only what its own numbers say: the rule's base deltas are for the thing as written.
  const deltas = deltasOf(refused ? {} : rule, refused ? rule.otherwise ?? {} : by, intensity);
  const says = (kind, variants, from) => speakLine(run, kind, variants, ctx, { from, event: event.type }) ?? '';
  const aside = () => (refused ? rule.otherwise.bystander : rule.bystander[disposition(run, bystander, actor)]);

  const reaction = {
    speakerId: speaker,
    dialogue: speaker ? says('dialogue', by.dialogue, speaker) : null,
    internalThought: speaker ? says('thought', by.thought, speaker) : null,
    newMood: speaker ? (MOODS.includes(by.mood) ? by.mood : state.chars[speaker].mood) : null,
    trustDelta: speaker ? deltas.trust : 0,
    loyaltyDelta: speaker ? deltas.loyalty : 0,
    dramaDelta: deltas.drama,
    houseHeatDelta: deltas.houseHeat,
    partyEnergyDelta: deltas.partyEnergy,
    campusRepDelta: deltas.campusRep,
    bystanderId: bystander,
    bystanderReaction: bystander ? says('dialogue', aside(), bystander) : null,
    rippleEvent: null,
  };

  if (speaker) answer(run, actor, speaker, reaction);
  for (const stat of WORLD_STATS) if (deltas[stat]) changeWorld(run, stat, deltas[stat], REACTION_DELTAS[stat]);
  // A refused event did not happen as reported: it leaves no memory and raises nothing.
  if (refused) {
    logLine(run, 'react', `${event.type} (refused)`);
    return reaction;
  }
  if (rule.drunk) changeChar(run, actor, { drunk: rule.drunk }); // a hit, a shot: whoever did it is not driving
  if (memory) remember(run, rule, event.type, ctx, intensity);
  else logLine(run, 'react', event.type);
  // The ripple's `when` is read after the deltas: the spill that tips the house over is the one that counts.
  const { ripple } = rule;
  if (ripple && whenHolds(run, ripple.when) && raiseOnce(run, ripple.tag, `react ${event.type}`)) reaction.rippleEvent = ripple.tag;
  return reaction;
}

// Could this person answer for themselves: a human who is not the player and not whoever did the thing.
const canAnswer = (run, id, actor) => Boolean(id) && id !== actor && id !== run.state.playerId && run.eng.cast.isHuman(id);

// The Reaction for an event with nobody it could be about: no speaker, no bystander, nothing moves.
function nothingHappens(run, type) {
  logLine(run, 'react', `${type} (refused)`);
  return {
    speakerId: null, dialogue: null, internalThought: null, newMood: null,
    trustDelta: 0, loyaltyDelta: 0, dramaDelta: 0, houseHeatDelta: 0, partyEnergyDelta: 0, campusRepDelta: 0,
    bystanderId: null, bystanderReaction: null, rippleEvent: null,
  };
}

// Who answers. The player never does, and neither does whoever did the thing. The pet answers events
// that are about the pet and no others (those lines are what the dog does, so nobody stands in for it).
// When any other rule's own target cannot answer, the nearest person does.
function speakerFor(run, target, actor, named) {
  const { cast } = run.eng;
  const can = (id) => Boolean(id) && id !== actor && id !== run.state.playerId;
  if (target === 'pet') return can(cast.petId) ? cast.petId : null;
  const person = (id) => can(id) && cast.isHuman(id);
  if ((target === 'explicit' || target === 'nearest') && person(named)) return named;
  if (target === 'owner' && person(cast.ownerId)) return cast.ownerId;
  if ((target === 'owner' || target === 'host') && person(hostId(run))) return hostId(run);
  return nearest(run, actor);
}

// Who is around to see it: everyone at the night out, or between nights the people who live at the house.
function around(run, ...except) {
  const { state, eng: { cast } } = run;
  const here = state.scenario ? humansPresent(run) : cast.residentIds;
  return here.filter((id) => id !== state.playerId && !except.includes(id));
}

// "Nearest": the person around with the strongest feelings about the actor, either way. Feelings are
// warmth (trust above 50) or friction (tension): a close friend or someone with a problem speaks up
// first, and someone who barely knows the actor does not count as feeling strongly.
function nearest(run, actor) {
  const feeling = (id) => {
    const pair = readPair(run, id, actor);
    return Math.max(0, pair.trust - 50) + (pair.tension ?? 0);
  };
  return sortedBy(around(run, actor), feeling)[0] ?? null;
}

// Somebody else who saw it; the talkative ones speak up most.
function bystanderFor(run, lines, actor, speaker) {
  const { state } = run;
  const others = around(run, actor, speaker);
  if (!others.length || !lines) return null;
  return others[weightedIndex(state, others.map((id) => 10 + state.chars[id].traits.chatty))];
}

// Base deltas plus the disposition's own, times intensity, whole numbers inside the documented bounds.
function deltasOf(rule, by, intensity) {
  const deltas = {};
  for (const [stat, bound] of Object.entries(REACTION_DELTAS)) {
    const raw = (Number(rule.deltas?.[stat]) || 0) + (Number(by[stat]) || 0);
    deltas[stat] = clampAbs(Math.round(raw * intensity), bound) || 0;
  }
  return deltas;
}

function answer(run, actor, speaker, reaction) {
  const c = run.state.chars[speaker];
  c.mood = reaction.newMood;
  if (reaction.trustDelta) changePair(run, actor, speaker, { trust: reaction.trustDelta });
  if (reaction.loyaltyDelta) c.traits.loyalty = clamp100(c.traits.loyalty + reaction.loyaltyDelta);
}

// The rule's memory clause. The player is "you" in memories, as everywhere in narration.
function remember(run, rule, type, ctx, intensity) {
  const { state } = run;
  if (!rule.memory || !lineFits(run, rule.memory, ctx)) {
    logLine(run, 'react', type);
    return;
  }
  const extra = {};
  for (const [slot, id] of Object.entries(ctx.roles)) {
    if (id === state.playerId) Object.assign(extra, { [slot]: 'you', [`${slot}'s`]: 'your' });
  }
  const text = renderText(run, rule.memory, { ...ctx, extra }).replace(/^you (was|is|has)\b/, (_, verb) => `you ${AGREE[verb]}`);
  addMemory(run, { text, who: Object.values(ctx.roles).filter((id) => id !== ctx.roles.bystander), tags: ['react', type], weight: intensity });
  logLine(run, 'react', text);
}
