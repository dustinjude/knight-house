// Rumours: what was seen, who knows, and how it travels (and reaches the wrong person).
import { chance } from './rng.mjs';
import { clamp, sortedBy } from './util.mjs';
import { emit, logLine, nextId, recapOf } from './run.mjs';
import { DirectorError } from './errors.mjs';
import { GOSSIP_REPLIES, LIMITS, RIPPLE, RUMOR_LIFE_DAYS } from './constants.mjs';
import { pairKey } from './cast.mjs';
import { bumpDrama, changePair, pairNames, trustOf } from './relations.mjs';
import { raiseOnce } from './ripples.mjs';
import { bumpTone, dmThread, postMessage } from './social.mjs';
import { pickLine, renderChat } from './text.mjs';

const TRUST_TO_TELL = 55;
const WRONG_NAMESAKE = 0.35;

// The `rumor` effect, already resolved to ids and rendered text. Witnesses know it first-hand.
export function addRumor(run, { text, about, valence = 0, juicy = 1, witnesses = [], beatId = null }) {
  const { state, eng } = run;
  const day = state.clock.day;
  const rumor = {
    id: nextId(state, 'r'), text, about,
    valence: clamp(valence, -1, 1), juicy: clamp(Math.round(juicy), 1, 3),
    origin: { beatId, scenarioId: state.scenario?.id ?? null, day },
    knownBy: {}, distortedFrom: null,
  };
  for (const id of witnesses) if (eng.cast.isHuman(id)) rumor.knownBy[id] = { from: null, day };
  state.rumors.push(rumor);
  keepNewest(run);
  recapOf(run)?.rumorIds.push(rumor.id);
  bumpDrama(run, rumor.juicy);
  return rumor;
}

// The save keeps the newest rumours. A gossip DM still waiting on a dropped one stops asking: there is
// nothing left to keep quiet about, pass on or tell.
function keepNewest(run) {
  const { state } = run;
  const extra = state.rumors.length - LIMITS.rumors;
  if (extra <= 0) return;
  const gone = new Set(state.rumors.splice(0, extra).map((rumor) => rumor.id));
  for (const thread of Object.values(state.threads)) {
    for (const message of thread.messages) {
      if (!message.replies || message.answered || !gone.has(message.gossip?.rumorId)) continue;
      delete message.replies;
      delete message.ctx;
    }
  }
}

// One round: everyone who knows a live rumour (and is not in it) may tell the people they trust.
// The player never tells anyone on their own.
export function gossipRound(run) {
  const { state, eng } = run;
  const live = state.rumors.filter((r) => state.clock.day - r.origin.day <= RUMOR_LIFE_DAYS);
  for (const rumor of live) {
    const tellers = Object.keys(rumor.knownBy).filter((id) => id !== state.playerId && !rumor.about.includes(id));
    for (const teller of tellers) {
      for (const listener of eng.cast.humanIds) {
        if (listener === teller || rumor.knownBy[listener]) continue;
        if (trustOf(run, teller, listener) < TRUST_TO_TELL) continue;
        if (!state.rumors.includes(rumor)) break; // pushed out of the save by a newer one this round
        if (chance(state, tellChance(run, rumor, teller, listener))) hearRumor(run, rumor, teller, listener);
      }
    }
  }
}

export function tellChance(run, rumor, teller, listener) {
  const { cast } = run.eng;
  if (cast.isAlliance(teller, listener)) return 0.9;
  const { petty, social } = run.state.chars[teller].traits;
  const p = 0.08 + 0.06 * rumor.juicy + (petty - 50) / 250 + (social - 50) / 400;
  const far = !cast.sameGroup(teller, listener) && !cast.isBridge(teller) && !cast.isBridge(listener);
  return clamp(far ? p * 0.3 : p, 0, 1);
}

// `teller` tells `listener`. Across groups a namesake may get swapped in: the "wrong Rachel" mechanic.
// opts.distort forces (true) or forbids (false) the swap. Returns the rumour the listener now knows.
export function hearRumor(run, rumor, teller, listener, opts = {}) {
  const { state, eng } = run;
  const swap = eng.cast.sameGroup(teller, listener) && opts.distort !== true ? null : namesakeSwap(run, rumor);
  const distort = swap && (opts.distort ?? chance(state, WRONG_NAMESAKE));
  const heard = distort ? distortedRumor(run, rumor, swap) : rumor;
  if (heard.knownBy[listener]) return heard;
  heard.knownBy[listener] = { from: teller, day: state.clock.day };
  if (heard.about.includes(listener) && heard.valence < 0) subjectHears(run, heard, listener, heard.knownBy[teller]?.from ?? null);
  if (listener === state.playerId) playerHears(run, heard, teller);
  return heard;
}

function namesakeSwap(run, rumor) {
  const { cast } = run.eng;
  for (const subject of rumor.about) {
    const other = cast.namesakesOf(subject).find((id) => !rumor.about.includes(id));
    if (other) return { subject, other };
  }
  return null;
}

// The same story about the other person with that name. One distorted copy per original and target.
function distortedRumor(run, rumor, { subject, other }) {
  const { state, eng } = run;
  const existing = state.rumors.find((r) => r.distortedFrom === rumor.id && r.about.includes(other));
  if (existing) return existing;
  const copy = {
    ...rumor,
    id: nextId(state, 'r'),
    text: rumor.text.split(eng.cast.fullName(subject)).join(eng.cast.fullName(other)),
    about: rumor.about.map((id) => (id === subject ? other : id)),
    origin: { ...rumor.origin },
    knownBy: {},
    distortedFrom: rumor.id,
  };
  state.rumors.push(copy);
  keepNewest(run);
  recapOf(run)?.rumorIds.push(copy.id);
  return copy;
}

// Someone hears an ugly rumour about themselves: they blame whoever passed it to the person telling them.
// Hearsay does not stick to someone `easygoing`, either way round: they shrug it off, and nobody
// holds a story against them.
function subjectHears(run, rumor, subject, blamed) {
  const { cast } = run.eng;
  bumpDrama(run, rumor.juicy);
  if (!blamed || blamed === subject) return;
  if (cast.hasTag(subject, EASYGOING) || cast.hasTag(blamed, EASYGOING)) return;
  changePair(run, subject, blamed, { tension: 4 * rumor.juicy });
  if (!cast.sameGroup(subject, blamed) && clashIsNews(run, rumor, subject, blamed)) {
    raiseOnce(run, RIPPLE.crossGroupClash, `${pairNames(run, subject, blamed)} over a rumour`, { a: subject, b: blamed });
  }
}

const EASYGOING = 'easygoing';

// A rumour raises Event.CrossGroupClash for the same two people at most once in a rumour's lifetime,
// and never when the story itself came out of a scene that answered a ripple: the fallout of an event
// is not a new event.
function clashIsNews(run, rumor, a, b) {
  const { state, eng } = run;
  if (eng.index.beats[rumor.origin?.beatId]?.beat.ripple) return false;
  const seen = (state.clashes ??= {});
  const today = state.clock.day;
  for (const [key, day] of Object.entries(seen)) if (today - day > RUMOR_LIFE_DAYS) delete seen[key];
  const key = pairKey(a, b);
  if (seen[key] !== undefined) return false;
  seen[key] = today;
  return true;
}

function playerHears(run, rumor, teller) {
  const { state, eng } = run;
  const lines = eng.content.lines.gossip;
  emit(run, { type: 'rumor', rumorId: rumor.id, text: rumor.text, about: rumor.about, heardFrom: teller });
  logLine(run, 'rumor', rumor.text);
  const ctx = { roles: { a: rumor.about[0] }, extra: { rumor: rumor.text } };
  const text = renderChat(run, pickLine(run, lines.share), ctx, teller);
  // Nothing to decide when the story is about the player.
  const replies = rumor.about.includes(state.playerId) ? undefined : gossipReplies(lines.replies);
  postMessage(run, dmThread(run, teller).id, { from: teller, text, replies, ctx: replies ? { roles: {} } : undefined, gossip: { rumorId: rumor.id, tellerId: teller } });
}

const gossipReplies = (labels) => Object.entries(GOSSIP_REPLIES).map(([id, tone]) => ({ id, label: labels[id], tone }));

// Resolves the player's answer to a gossip DM. `message` is the stored message (or { gossip } alone).
export function applyGossipReply(run, message, replyId) {
  const { state, eng } = run;
  const tone = GOSSIP_REPLIES[replyId];
  if (!tone) throw new DirectorError('unknown_reply', `no gossip reply "${replyId}"`);
  const { rumorId, tellerId } = message.gossip ?? {};
  const rumor = state.rumors.find((r) => r.id === rumorId);
  if (!rumor || !eng.cast.isHuman(tellerId)) throw new DirectorError('unknown_rumor', `no rumour "${rumorId}" to answer`);
  if (message.id) message.answered = replyId;
  bumpTone(run, tone);
  const after = GOSSIP_ANSWERS[replyId](run, rumor, tellerId);
  const text = renderChat(run, pickLine(run, eng.content.lines.gossip[after]), { roles: { a: rumor.about[0] }, extra: { rumor: rumor.text } }, tellerId);
  postMessage(run, dmThread(run, tellerId).id, { from: tellerId, text });
}

const GOSSIP_ANSWERS = {
  keep_quiet(run, rumor, teller) {
    changePair(run, run.state.playerId, teller, { trust: 2 });
    return 'afterKeepQuiet';
  },
  // The player's closest friend who has not heard it now has, and it travels on from there.
  pass_it_on(run, rumor, teller) {
    const { state, eng } = run;
    const player = state.playerId;
    const fresh = eng.cast.humanIds.filter((id) => id !== player && id !== teller && !rumor.knownBy[id] && !rumor.about.includes(id));
    const friend = sortedBy(fresh, (id) => trustOf(run, player, id))[0];
    if (friend) hearRumor(run, rumor, player, friend);
    bumpDrama(run, 1);
    return 'afterPassItOn';
  },
  // The subject hears it from the player: closer to the subject, and the teller's cover is blown.
  tell_them(run, rumor, teller) {
    const { state, eng } = run;
    const player = state.playerId;
    for (const subject of rumor.about) {
      if (!eng.cast.isHuman(subject) || subject === player) continue;
      hearRumor(run, rumor, player, subject, { distort: false });
      changePair(run, player, subject, { trust: 5 });
    }
    changePair(run, player, teller, { tension: 4 });
    return 'afterTellThem';
  },
};
