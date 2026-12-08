// The phone: chat threads, the feed, and moments the player may post.
import { emit, nextId, stamp, trimStart, reportIssue } from './run.mjs';
import { renderChat, renderLine, renderText } from './text.mjs';
import { resolveRef, resolveRefs, venueOf } from './people.mjs';
import { LIMITS } from './constants.mjs';
import { clone } from './util.mjs';

const dmId = (charId) => `dm:${charId}`;

// `house` is the people who live there and nobody else: a player who does not has no such thread,
// and a beat that texts it is not played for them (beats.mjs).
export function standingThreads(eng, playerId) {
  const { cast } = eng;
  const crew = cast.humanIds.filter((id) => cast.sameGroup(id, playerId));
  const threads = { crew: newThread('crew', 'The Crew', 'group', crew) };
  if (!cast.isResident(playerId)) return threads;
  return { house: newThread('house', 'The House', 'group', cast.humanIds.filter(cast.isResident)), ...threads };
}

const newThread = (id, name, kind, members) => ({ id, name, kind, members, messages: [], unread: 0 });

// The one-to-one thread between the player and someone, opened on first use.
export function dmThread(run, charId) {
  const { state, eng } = run;
  return (state.threads[dmId(charId)] ??= newThread(dmId(charId), eng.cast.displayName(charId), 'dm', [state.playerId, charId]));
}

export function openEventThread(run, runId, name, members) {
  const { threads } = run.state;
  const id = `event:${runId}`;
  threads[id] = newThread(id, name, 'event', members);
  const events = Object.keys(threads).filter((key) => threads[key].kind === 'event');
  for (const old of events.slice(0, Math.max(0, events.length - LIMITS.eventThreads))) delete threads[old];
  return threads[id];
}

// Where a chat entry lands. A sender who is not in the thread is rerouted: tonight's thread if they are
// there, otherwise a DM to the player.
export function routeThread(run, name, from, ctx) {
  const { state } = run;
  const sc = state.scenario;
  const wanted = namedThread(run, name, ctx);
  if (wanted?.members.includes(from)) return wanted;
  if (sc && sc.present.includes(from) && state.threads[sc.threadId]) return state.threads[sc.threadId];
  return dmThread(run, from);
}

function namedThread(run, name, ctx) {
  const { state } = run;
  if (name === 'event') return state.threads[state.scenario?.threadId] ?? null;
  if (!name?.startsWith('dm:')) return state.threads[name] ?? null;
  const other = resolveRef(run, ctx, name.slice(3));
  return other && run.eng.cast.isHuman(other) && other !== state.playerId ? dmThread(run, other) : null;
}

// Appends a message and emits it. `replies` (with `ctx`) make it a question to the player.
export function postMessage(run, threadId, { from, text, system, replies, ctx, gossip }) {
  const { state } = run;
  const thread = state.threads[threadId];
  const message = { id: nextId(state, 'msg'), from, text, t: stamp(state) };
  if (system) message.system = true;
  if (replies?.length) Object.assign(message, { replies, ctx });
  if (gossip) message.gossip = gossip;
  thread.messages.push(message);
  trimStart(thread.messages, LIMITS.messages);
  if (!system && from !== state.playerId) thread.unread += 1;
  emit(run, { type: 'chat', threadId, message: publicMessage(message) });
  return message;
}

// What a UI gets: reply effects and the saved context stay in the save.
export function publicMessage(message) {
  const { id, from, text, t } = message;
  const out = { id, from, text, t };
  if (message.system) out.system = true;
  if (message.replies) out.replies = message.replies.map(publicOption);
  if (message.answered) out.answered = message.answered;
  return out;
}

export const publicOption = ({ id, label, tone }) => ({ id, label, tone });

// What a later call needs to finish a beat: who was cast, where, and what was recalled.
export const saveContext = ({ beatId, roles, venueId, memory, spot }) => ({ beatId: beatId ?? null, roles: { ...roles }, venueId: venueId ?? null, memory: memory ?? null, spot: spot ?? null });

// Plays a list of `chat` entries from a beat, an option or a reply's `then`.
export function postChats(run, entries, ctx) {
  for (const entry of entries ?? []) postChat(run, entry, ctx);
}

function postChat(run, entry, ctx) {
  const { cast } = run.eng;
  const from = resolveRef(run, ctx, entry.from);
  if (!cast.isHuman(from) || from === run.state.playerId) {
    if (from) reportIssue(run, { kind: 'bad_sender', name: entry.from, beatId: ctx.beatId ?? null });
    return null;
  }
  const thread = routeThread(run, entry.thread, from, ctx);
  const text = renderChat(run, entry.text, ctx, from, { threadId: thread.id });
  // The save keeps its own copy of each reply (effects and `then` included), never the content's.
  const replies = entry.replies?.map((reply) => ({ ...clone(reply), label: renderText(run, reply.label, ctx) }));
  return postMessage(run, thread.id, { from, text, replies, ctx: replies ? saveContext(ctx) : undefined });
}

export function systemLine(run, threadId, which, charId) {
  const template = run.eng.content.lines?.system?.[which];
  if (!template || !run.state.threads[threadId]) return;
  postMessage(run, threadId, { from: charId, text: renderText(run, template, { roles: { a: charId } }), system: true });
}

export function postFeeds(run, entries, ctx) {
  for (const entry of entries ?? []) {
    const from = resolveRef(run, ctx, entry.from);
    if (!run.eng.cast.isHuman(from) || from === run.state.playerId) continue;
    const caption = renderLine(run, 'feed', entry.caption, ctx, { from });
    postFeed(run, { from, kind: entry.kind, caption, tags: entry.tags, with: resolveRefs(run, ctx, entry.with), venueId: ctx.venueId });
  }
}

// Appends a feed item and emits it. Also how the player's own posts go up.
export function postFeed(run, { from, kind, caption, tags = [], with: withIds = [], venueId, photo = null }) {
  const { state, eng } = run;
  const venue = eng.index.venues[venueId] ?? venueOf(run);
  const scene = { venueId: venue?.id ?? null, emoji: venue?.emoji ?? null, palette: [...(venue?.palette ?? [])], tags: [...tags] };
  const item = { id: nextId(state, 'f'), from, kind: kind ?? 'post', caption, scene, with: withIds, t: stamp(state), likes: [], comments: [], seen: false };
  if (photo) item.photo = photo;
  state.feed.push(item);
  trimStart(state.feed, LIMITS.feed);
  const { id, t } = item;
  const publicItem = { id, from, kind: item.kind, caption, scene, with: withIds, t };
  if (photo) publicItem.photo = photo;
  emit(run, { type: 'feed', item: publicItem });
  return item;
}

export function addMoment(run, { caption, about = [], risk }) {
  const { state } = run;
  const moment = { id: nextId(state, 'mo'), caption, about, risk, scenarioId: state.scenario?.id ?? null, day: state.clock.day, posted: false };
  state.moments.push(moment);
  trimStart(state.moments, LIMITS.moments);
  emit(run, { type: 'moment', moment: { id: moment.id, caption, about, risk } });
  return moment;
}

export function bumpTone(run, tone) {
  if (!tone) return;
  const { playerTones } = run.state;
  playerTones[tone] = (playerTones[tone] ?? 0) + 1;
}
