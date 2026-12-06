// The player's side of the chat: quick replies, answers to gossip, free text, and reading a thread.
import { DirectorError } from './errors.mjs';
import { rand, weightedIndex } from './rng.mjs';
import { applyReply } from './effects.mjs';
import { dmThread, postMessage } from './social.mjs';
import { sayLine } from './lines.mjs';
import { cutText } from './util.mjs';

const MAX_TEXT = 500;
const READ_ORDER = ['negative', 'positive', 'hype'];

function threadOf(run, threadId) {
  const { threads } = run.state;
  if (typeof threadId === 'string' && Object.hasOwn(threads, threadId)) return threads[threadId];
  throw new DirectorError('unknown_thread', `no thread "${threadId}"`);
}

// Who a "dm:<id>" thread that is not open yet would be with, or null.
function newDmPeer(run, threadId) {
  const { state, eng: { cast } } = run;
  if (typeof threadId !== 'string' || !threadId.startsWith('dm:') || Object.hasOwn(state.threads, threadId)) return null;
  const other = threadId.slice(3);
  return cast.isHuman(other) && other !== state.playerId ? other : null;
}

// sendChat(state, { threadId, replyId?, messageId?, text? }): a quick reply when replyId is given, else free text.
export function sendChat(run, message) {
  const { threadId, replyId = null, messageId = null, text } = message ?? {};
  if (replyId !== null) {
    quickReply(run, threadOf(run, threadId), messageId, replyId);
    return;
  }
  // Free text can open the one-to-one thread with someone, but only once there is something to send.
  const peer = newDmPeer(run, threadId);
  if (!peer) threadOf(run, threadId);
  const body = typeof text === 'string' ? cutText(text, MAX_TEXT) : '';
  if (!body) throw new DirectorError('empty_message', 'there is nothing to send');
  freeText(run, peer ? dmThread(run, peer) : threadOf(run, threadId), body);
}

// The message being answered: the one named, or the newest open question that offers this reply.
function askedMessage(thread, messageId, replyId) {
  if (messageId !== null) return thread.messages.find((m) => m.id === messageId) ?? null;
  return thread.messages.findLast((m) => m.replies && !m.answered && m.replies.some((r) => r.id === replyId)) ?? null;
}

// The player's line goes up (the reply's label is what they send), then the reply does what it does:
// its effects, its `then` lines, or for a gossip DM what keeping, passing on or telling leads to.
function quickReply(run, thread, messageId, replyId) {
  const message = askedMessage(thread, messageId, replyId);
  if (!message?.replies) throw new DirectorError('unknown_message', `no question "${messageId ?? replyId}" in "${thread.id}"`);
  if (message.answered) throw new DirectorError('already_answered', 'that message was already answered');
  const reply = message.replies.find((r) => r.id === replyId);
  if (!reply) throw new DirectorError('unknown_reply', `no reply "${replyId}" on that message`);
  if (message.gossip && !run.state.rumors.some((rumor) => rumor.id === message.gossip.rumorId)) {
    throw new DirectorError('unknown_rumor', 'that rumour is long gone');
  }
  thread.unread = 0;
  postMessage(run, thread.id, { from: run.state.playerId, text: reply.label });
  run.shown = true; // what the player set off happens in front of the player
  applyReply(run, message, replyId);
  run.shown = false;
}

// Free text goes up as typed. A DM is always answered; in a group, nobody, one or two people answer,
// the talkative ones most often, with a line for the crude read of what was said.
function freeText(run, thread, body) {
  const { state, eng } = run;
  thread.unread = 0;
  postMessage(run, thread.id, { from: state.playerId, text: body });
  const table = eng.content.lines.freeText[readFreeText(eng, body)];
  const said = new Set();
  for (const from of responders(run, thread)) {
    const line = sayLine(run, table, { roles: {} }, from, { avoid: said, context: { threadId: thread.id } });
    if (line) postMessage(run, thread.id, { from, text: line });
  }
}

// Members who could answer: people, not the player, and in tonight's thread only those still there.
function listeners(run, thread) {
  const { state, eng: { cast } } = run;
  const tonight = state.scenario?.threadId === thread.id ? state.scenario.present : null;
  return thread.members.filter((id) => id !== state.playerId && cast.isHuman(id) && (!tonight || tonight.includes(id)));
}

function responders(run, thread) {
  const { state } = run;
  const open = listeners(run, thread);
  if (thread.kind === 'dm') return open.slice(0, 1);
  const roll = rand(state);
  const count = Math.min(open.length, roll < 0.15 ? 0 : roll < 0.6 ? 1 : 2);
  const picked = [];
  for (let n = 0; n < count; n++) {
    const i = weightedIndex(state, open.map((id) => 10 + state.chars[id].traits.chatty));
    picked.push(...open.splice(i, 1));
  }
  return picked;
}

// The crude read: a question mark makes it a question; otherwise the keyword list with the most
// hits wins (a phrase counts double), and nothing matching is "other".
export function readFreeText(eng, text) {
  const lower = String(text).toLowerCase().replace(/[‘’]/g, "'");
  if (lower.includes('?')) return 'question';
  const words = ` ${wordsOf(lower)} `;
  const keywords = eng.content.reactions?.freeTextKeywords ?? {};
  let best = 'other';
  let most = 0;
  for (const mood of READ_ORDER) {
    const score = (keywords[mood] ?? []).reduce((sum, entry) => sum + hits(lower, words, String(entry).toLowerCase()), 0);
    if (score > most) [best, most] = [mood, score];
  }
  return best;
}

const wordsOf = (text) => text.replace(/[^a-z0-9']+/g, ' ').trim();

// A word matches as a whole word, a phrase as whole words in a row, anything else (an emoji) anywhere.
function hits(lower, words, entry) {
  const plain = wordsOf(entry.replace(/[‘’]/g, "'"));
  if (!plain) return entry && lower.includes(entry) ? 1 : 0;
  if (!words.includes(` ${plain} `)) return 0;
  return plain.includes(' ') ? 2 : 1;
}

// markRead(state, threadId). "feed" marks every feed item seen instead.
export function markRead(run, threadId) {
  if (threadId === 'feed') {
    for (const item of run.state.feed) item.seen = true;
    return;
  }
  threadOf(run, threadId).unread = 0;
}
