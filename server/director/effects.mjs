// The effect ops a beat, an option or a reply can carry. Deltas are clamped per effect; stats stay 0-100.
import { clamp100, clampAbs } from './util.mjs';
import { emit } from './run.mjs';
import { pickOne } from './rng.mjs';
import { LIMITS, MOODS, OFFER_DAYS, RIDE_PROP, SOBER_MAX, WASTED_AT, WORLD_STATS } from './constants.mjs';
import { addMemory, changePair, setStatus } from './relations.mjs';
import { atHouse, resolveRef, resolveRefs } from './people.mjs';
import { renderText } from './text.mjs';
import { addMoment, bumpTone, postChats, systemLine } from './social.mjs';
import { addRumor, applyGossipReply } from './gossip.mjs';
import { DirectorError } from './errors.mjs';
import { raiseRipple } from './ripples.mjs';

// ctx.byPlayer marks effects the player picked (a choice option, a reply): only those may move the
// player's own attraction or relationship status.
export function applyEffects(run, effects, ctx) {
  for (const fx of effects ?? []) OPS[fx.op]?.(run, fx, ctx);
}

// A beat's own props are set before its text is rendered, so a line can name what it just gave someone.
const isProp = (fx) => fx.op === 'prop';
export const applyProps = (run, effects, ctx) => applyEffects(run, (effects ?? []).filter(isProp), ctx);
export const applyRest = (run, effects, ctx) => applyEffects(run, (effects ?? []).filter((fx) => !isProp(fx)), ctx);

// The player's quick reply to a stored message that asked something. Its effects are the player's own
// doing and apply first (props before the rest, as in a beat), then its `then` lines follow, so a line
// from someone the reply brought in lands in tonight's thread. (Posting the player's own line is the
// phone layer's job.)
export function applyReply(run, message, replyId) {
  if (message.answered) throw new DirectorError('already_answered', 'that message was already answered');
  if (message.gossip) return applyGossipReply(run, message, replyId);
  const reply = message.replies?.find((r) => r.id === replyId);
  if (!reply) throw new DirectorError('unknown_reply', `no reply "${replyId}" on that message`);
  const ctx = { ...message.ctx, byPlayer: true };
  message.answered = replyId;
  bumpTone(run, reply.tone);
  applyProps(run, reply.effects, ctx);
  applyRest(run, reply.effects, ctx);
  postChats(run, reply.then, ctx);
}

// A one-off offer: the scenario is on the tonight() menu until that day, whatever its calendar tags say.
export function offerScenario(run, scenarioId, days = OFFER_DAYS) {
  const { state, eng } = run;
  if (!eng.index.scenarios[scenarioId]) return false;
  const untilDay = state.clock.day + Math.max(1, days);
  const offers = (state.offers ??= []);
  const pending = offers.find((offer) => offer.scenarioId === scenarioId);
  if (pending) pending.untilDay = Math.max(pending.untilDay, untilDay);
  else offers.push({ scenarioId, untilDay });
  return true;
}

// The player's props are only ever set by something the player picked. `oneOf` is picked once and sticks.
// `ride` (tonight's sober driver) is only ever given to someone who is sober.
export function setProp(run, id, key, { value, oneOf }, byPlayer = false) {
  const sc = run.state.scenario;
  if (!sc || (id === run.state.playerId && !byPlayer)) return null;
  if (key === RIDE_PROP && !(run.state.chars[id]?.drunk <= SOBER_MAX)) return null;
  const mine = ((sc.props ??= {})[id] ??= {});
  if (value !== undefined) mine[key] = String(value);
  else if (mine[key] === undefined && oneOf?.length) mine[key] = String(pickOne(run.state, oneOf));
  return mine[key] ?? null;
}

// houseHeat only rises while a night runs at a house; partyEnergy only exists during a night.
// When the neighbours were warned (the planner sets the flag `neighbors_warned`), heat rises half as fast.
export function changeWorld(run, stat, delta, limit = LIMITS.world) {
  const { world, scenario } = run.state;
  let step = clampAbs(delta, limit);
  if (stat === 'houseHeat' && step > 0) {
    if (!atHouse(run)) return;
    if (scenario.flags.neighbors_warned) step = Math.ceil(step / 2);
  }
  if (stat === 'partyEnergy' && !scenario) return;
  world[stat] = clamp100(world[stat] + step);
}

export function changeChar(run, id, { drunk, energy, mood, trait }) {
  const c = run.state.chars[id];
  if (!c) return;
  const drinks = Boolean(drunk) && run.eng.cast.isHuman(id);
  if (drinks) c.drunk = clamp100(c.drunk + clampAbs(drunk, LIMITS.char));
  // Whoever was staying sober to drive and then drank is not driving: nobody drives impaired.
  const props = run.state.scenario?.props?.[id];
  if (props && c.drunk > SOBER_MAX) delete props[RIDE_PROP];
  if (energy) c.energy = clamp100(c.energy + clampAbs(energy, LIMITS.char));
  if (MOODS.includes(mood)) c.mood = mood;
  if (drinks) wastedCheck(c);
  for (const [name, delta] of Object.entries(trait ?? {})) {
    if (name in c.traits) c.traits[name] = clamp100(c.traits[name] + clampAbs(delta, LIMITS.trait));
  }
}

// Whenever someone's `drunk` changes and lands at WASTED_AT or more, they are wasted (the player too).
export function wastedCheck(c) {
  if (c.drunk >= WASTED_AT) c.mood = 'wasted';
}

export function leaveScenario(run, id) {
  const sc = run.state.scenario;
  if (!sc || id === run.state.playerId || !sc.present.includes(id)) return false;
  sc.present = sc.present.filter((other) => other !== id);
  if (run.eng.cast.isHuman(id)) systemLine(run, sc.threadId, 'left', id);
  return true;
}

export function arriveAtScenario(run, id) {
  const { state, eng } = run;
  const sc = state.scenario;
  if (!sc || !eng.cast.has(id) || sc.present.includes(id)) return false;
  sc.present = eng.cast.ids.filter((other) => other === id || sc.present.includes(other));
  if (!(sc.attended ??= [...sc.present]).includes(id)) sc.attended.push(id); // everyone who was there at any point
  if (!eng.cast.isHuman(id)) return true;
  const thread = state.threads[sc.threadId];
  if (thread && !thread.members.includes(id)) thread.members.push(id);
  systemLine(run, sc.threadId, 'joined', id);
  return true;
}

const OPS = {
  pair(run, fx, ctx) {
    const [a, b] = [resolveRef(run, ctx, fx.a), resolveRef(run, ctx, fx.b)];
    if (a && b) changePair(run, a, b, fx, { byPlayer: ctx.byPlayer });
  },
  status(run, fx, ctx) {
    const [a, b] = [resolveRef(run, ctx, fx.a), resolveRef(run, ctx, fx.b)];
    if (a && b) setStatus(run, a, b, fx.set, { byPlayer: ctx.byPlayer });
  },
  char(run, fx, ctx) {
    const id = resolveRef(run, ctx, fx.who);
    if (id) changeChar(run, id, fx);
  },
  world(run, fx) {
    for (const stat of WORLD_STATS) if (fx[stat]) changeWorld(run, stat, fx[stat]);
  },
  memory(run, fx, ctx) {
    addMemory(run, { text: renderText(run, fx.text, ctx), who: resolveRefs(run, ctx, fx.who), tags: fx.tags, weight: fx.weight });
  },
  rumor(run, fx, ctx) {
    const witnesses = fx.witnesses ? resolveRefs(run, ctx, fx.witnesses) : Object.values(ctx.roles ?? {});
    addRumor(run, { text: renderText(run, fx.text, ctx), about: resolveRefs(run, ctx, fx.about), valence: fx.valence, juicy: fx.juicy, witnesses, beatId: ctx.beatId });
  },
  flag(run, fx) {
    const sc = run.state.scenario;
    if (!sc) return;
    if (fx.set) sc.flags[fx.set] = true;
    if (fx.clear) delete sc.flags[fx.clear];
  },
  ripple(run, fx, ctx) {
    raiseRipple(run, fx.tag, ctx.beatId ? `beat ${ctx.beatId}` : 'effect');
  },
  leave(run, fx, ctx) {
    const id = resolveRef(run, ctx, fx.who);
    if (id) leaveScenario(run, id);
  },
  arrive(run, fx, ctx) {
    const id = resolveRef(run, ctx, fx.who);
    if (id) arriveAtScenario(run, id);
  },
  moment(run, fx, ctx) {
    addMoment(run, { caption: renderText(run, fx.caption, ctx), about: resolveRefs(run, ctx, fx.about), risk: fx.risk });
  },
  mini(run, fx, ctx) {
    const sc = run.state.scenario;
    if (!sc) return;
    const offer = { game: fx.game, with: resolveRefs(run, ctx, fx.with) };
    sc.minis.push(offer);
    emit(run, { type: 'mini', ...offer });
  },
  queue(run, fx, ctx) {
    const sc = run.state.scenario;
    if (sc) sc.queue.push({ beatId: fx.beat, at: sc.beatCount + Math.max(1, fx.in ?? 1), roles: { ...ctx.roles } });
  },
  offer(run, fx) {
    offerScenario(run, fx.scenario, fx.days);
  },
  prop(run, fx, ctx) {
    const id = resolveRef(run, ctx, fx.who);
    if (id) setProp(run, id, fx.key, fx, ctx.byPlayer);
  },
  end(run) {
    if (run.state.scenario) run.state.scenario.ending = true;
  },
};
