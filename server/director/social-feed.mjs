// The feed: the player liking, commenting and posting moments, and everyone else doing the same on their own.
import { DirectorError } from './errors.mjs';
import { FEED_KINDS } from './constants.mjs';
import { chance, hashFloat, randInt, shuffle } from './rng.mjs';
import { cutText, sortedBy } from './util.mjs';
import { emit, logLine } from './run.mjs';
import { baselinePair, changePair, disposition } from './relations.mjs';
import { baselineTrait } from './state.mjs';
import { atHouse } from './people.mjs';
import { arriveAtScenario, changeWorld } from './effects.mjs';
import { addRumor } from './gossip.mjs';
import { postFeed } from './social.mjs';
import { sayLine, sayLineByHash } from './lines.mjs';
import { renderText } from './text.mjs';
import { readFreeText } from './social-chat.mjs';

const MAX_TEXT = 280;
const DAY = 1440;
// How much of an item's eventual attention has arrived, by age: at once, after an hour, four hours, half a day.
const STAGES = [0.4, 0.65, 0.85, 1];
const STAGE_AGES = [0, 60, 240, 720];
const GROW_FOR = 2 * DAY;
const NPC_COMMENTS = 3;
const BOOST = 1.5;

function itemOf(run, itemId) {
  const item = run.state.feed.find((entry) => entry.id === itemId);
  if (!item) throw new DirectorError('unknown_item', `no feed item "${itemId}"`);
  return item;
}

// What a UI needs to redraw an item after it changed.
export function feedUpdate(state, item) {
  return {
    likes: item.likes.length, liked: item.likes.includes(state.playerId),
    comments: item.comments.map(({ from, text }) => ({ from, text })),
  };
}

const emitUpdate = (run, item) => emit(run, { type: 'feed_update', itemId: item.id, ...feedUpdate(run.state, item) });

// --- the player ------------------------------------------------------------------------------------

// Once per item: trust +1 with whoever posted it.
export function feedLike(run, itemId) {
  const { state } = run;
  const item = itemOf(run, itemId);
  catchUp(run, item);
  item.seen = true;
  if (item.likes.includes(state.playerId)) return;
  item.likes.push(state.playerId);
  if (item.from !== state.playerId) changePair(run, state.playerId, item.from, { trust: 1 });
  emitUpdate(run, item);
}

// A quick comment (lines.feed.comments) or free text. The poster answers a quick comment, and often free text.
export function feedComment(run, itemId, comment) {
  const { quickId = null, text } = comment ?? {};
  const item = itemOf(run, itemId);
  // Refused before anything changes: an unknown quick comment, or nothing to say.
  const quick = quickId !== null ? quickOf(run, quickId) : null;
  const body = quick ? quickLabel(run, quick) : typedText(text);
  catchUp(run, item);
  item.seen = true;
  item.comments.push({ from: run.state.playerId, text: body });
  if (item.from !== run.state.playerId) {
    if (quick) answerQuick(run, item, quickId, quick);
    else answerTyped(run, item, body);
  }
  emitUpdate(run, item);
}

// A quick comment's label is the comment the player posts. It takes no slots; anything that looks like
// one is dropped on the way out, like everywhere else.
export const quickLabel = (run, quick) => renderText(run, quick.label, { roles: {} });

// Every key under lines.feed.comments is a quick comment, except a note ("_" first), as the validator reads it.
export const quickIds = (eng) => Object.keys(eng.content.lines.feed.comments).filter((id) => !id.startsWith('_'));

function quickOf(run, quickId) {
  const quicks = run.eng.content.lines.feed.comments;
  if (typeof quickId === 'string' && !quickId.startsWith('_') && Object.hasOwn(quicks, quickId)) return quicks[quickId];
  throw new DirectorError('unknown_comment', `no quick comment "${quickId}"`);
}

function typedText(text) {
  const body = typeof text === 'string' ? cutText(text, MAX_TEXT) : '';
  if (!body) throw new DirectorError('empty_message', 'there is nothing to post');
  return body;
}

// Only the player's first comment on an item moves anything, so a post cannot be farmed.
function answerQuick(run, item, quickId, quick) {
  const player = run.state.playerId;
  const first = item.comments.filter((comment) => comment.from === player).length === 1;
  if (first && Object.hasOwn(QUICK_EFFECTS, quickId)) QUICK_EFFECTS[quickId](run, player, item.from);
  const answer = sayLine(run, quick.says, { roles: { a: player }, venueId: item.scene.venueId }, item.from, { kind: 'feed' });
  if (answer) item.comments.push({ from: item.from, text: answer });
}

// Free text moves nothing. The poster answers it some of the time, the talkative ones more often.
function answerTyped(run, item, body) {
  const { state, eng } = run;
  if (!chance(state, 0.35 + state.chars[item.from].traits.chatty / 200)) return;
  const table = eng.content.lines.freeText[readFreeText(eng, body)];
  const answer = sayLine(run, table, { roles: {}, venueId: item.scene.venueId }, item.from, { kind: 'feed' });
  if (answer) item.comments.push({ from: item.from, text: answer });
}

const QUICK_EFFECTS = {
  hype: (run, player, poster) => changePair(run, player, poster, { trust: 1 }),
  support: (run, player, poster) => changePair(run, player, poster, { trust: 2 }),
  // A tease lands with a friend and stings someone who already has a problem with the player.
  tease(run, player, poster) {
    const read = disposition(run, poster, player);
    if (read === 'warm') changePair(run, player, poster, { trust: 1 });
    if (read === 'cold') changePair(run, player, poster, { tension: 2 });
  },
};

// --- moments ---------------------------------------------------------------------------------------

// The player posts a moment as a story or a post, and lives with it.
export function postMoment(run, momentId, options) {
  const { kind = 'story' } = options ?? {};
  const { state, eng } = run;
  const moment = state.moments.find((entry) => entry.id === momentId);
  if (!moment) throw new DirectorError('unknown_moment', `no moment "${momentId}"`);
  if (moment.posted) throw new DirectorError('already_posted', 'that moment is already up');
  if (!FEED_KINDS.includes(kind)) throw new DirectorError('bad_kind', `a moment goes up as one of: ${FEED_KINDS.join(', ')}`);
  moment.posted = true;
  const player = state.playerId;
  const about = moment.about.filter((id) => id !== player && eng.cast.has(id));
  const venueId = state.scenario?.id === moment.scenarioId ? state.scenario.venueId : eng.index.scenarios[moment.scenarioId]?.pack.venue;
  const item = postFeed(run, { from: player, kind, caption: moment.caption, tags: [moment.risk], with: about, venueId });
  item.seen = true;
  logLine(run, 'post', moment.caption);
  if (Object.hasOwn(RISKS, moment.risk)) RISKS[moment.risk](run, item, about);
}

const DATA_IMAGE_RE = /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/;
const MAX_SNAP_PHOTO_LEN = 160000;

export function postSnap(run, { caption, kind = 'post', with: withIds = [], photo = null, risk = 'hype' } = {}) {
  const { state, eng } = run;
  const body = typedText(caption);
  if (!FEED_KINDS.includes(kind)) throw new DirectorError('bad_kind', `a snap goes up as one of: ${FEED_KINDS.join(', ')}`);
  let safePhoto = null;
  if (photo !== null && photo !== undefined && photo !== '') {
    if (typeof photo !== 'string' || photo.length > MAX_SNAP_PHOTO_LEN || !DATA_IMAGE_RE.test(photo)) {
      throw new DirectorError('bad_photo', 'photo must be a compact base64 JPEG, PNG, or WebP data URL');
    }
    safePhoto = photo;
  }
  const safeRisk = Object.hasOwn(RISKS, risk) ? risk : 'hype';
  const player = state.playerId;
  const about = [...new Set(Array.isArray(withIds) ? withIds : [])]
    .filter((id) => id !== player && eng.cast.has(id))
    .slice(0, 6);
  const venueId = state.scenario?.venueId ?? 'knight_house';
  const item = postFeed(run, { from: player, kind, caption: body, tags: [safeRisk, 'snap'], with: about, venueId, photo: safePhoto });
  item.seen = true;
  logLine(run, 'post', body);
  if (state.snapRewardDay !== state.clock.day) {
    state.snapRewardDay = state.clock.day;
    changeWorld(run, 'campusRep', 2);
    for (const id of about) changePair(run, player, id, { trust: 1 });
  }
  growItem(run, item, 0);
  return item;
}

const hostedNight = (run) => Boolean(run.state.scenario) && run.eng.index.scenarios[run.state.scenario.id].pack.hosted === true && atHouse(run);

const RISKS = {
  // People see it. At a party the player is throwing or at, some of them turn up.
  hype(run) {
    changeWorld(run, 'campusRep', 2);
    if (!hostedNight(run)) return;
    changeWorld(run, 'houseHeat', 3);
    if (chance(run.state, 0.5)) for (const id of lateArrivals(run)) arriveAtScenario(run, id);
  },
  wholesome(run, item, about) {
    for (const id of about) changePair(run, run.state.playerId, id, { trust: 3 });
  },
  // Everybody likes it except the people in it, and it becomes a story that travels.
  embarrassing(run, item, about) {
    const { state, eng: { cast } } = run;
    const player = state.playerId;
    item.boost = true;
    growItem(run, item, 0);
    for (const id of about) changePair(run, player, id, { tension: 4 });
    const subjects = about.filter(cast.isHuman);
    if (!subjects.length) return;
    addRumor(run, {
      text: `${cast.firstName(player)} posted "${item.caption}" for everyone to see`,
      about: subjects, valence: -0.5, juicy: 2,
      witnesses: [player, ...item.likes.filter((id) => !subjects.includes(id))],
    });
  },
};

// One or two of the most sociable people who are not there yet.
function lateArrivals(run) {
  const { state, eng: { cast } } = run;
  const here = state.scenario.present;
  const away = cast.humanIds.filter((id) => !here.includes(id));
  const keen = sortedBy(away, (id) => state.chars[id].traits.social).slice(0, 6);
  return shuffle(state, keen).slice(0, randInt(state, 1, 2));
}

// --- everyone else ---------------------------------------------------------------------------------

const minutesOf = (t) => t.day * DAY + t.minutes;
const stageOf = (age) => STAGE_AGES.findLastIndex((from) => age >= from);
// The first stage at which a draw under `p` comes true, or -1.
const firstStage = (roll, p) => STAGES.findIndex((share) => roll < p * share);

// Likes and comments from everyone else arrive on their own as an item ages. Every draw is a hash of
// the save's seed, the item and the person, so the rng never moves and the result does not depend on
// which calls happened to pass the time.
export function growFeed(run) {
  for (const item of run.state.feed) catchUp(run, item);
}

// One item, brought up to the present. The player's own like or comment lands after whatever had
// already arrived, so an item reads the same however the time before it was passed.
function catchUp(run, item) {
  const age = minutesOf(run.state.clock) - minutesOf(item.t);
  if (age >= 0 && age <= GROW_FOR) growItem(run, item, stageOf(age));
}

// Everything that has arrived by `stage`, added in the order it would have turned up (by stage, then
// cast order), so growing in one step or in several gives the same item.
export function growItem(run, item, stage) {
  const { state, eng: { cast } } = run;
  const audience = cast.humanIds.filter((id) => id !== item.from && id !== state.playerId);
  const plan = planOf(run, item, audience);
  const dueBy = (what) => plan[what].filter((entry) => entry.at <= stage).map((entry) => entry.id);
  for (const id of dueBy('like')) if (!item.likes.includes(id)) item.likes.push(id);

  const said = (id) => item.comments.some((comment) => comment.from === id);
  let count = audience.filter(said).length;
  for (const id of dueBy('comment')) {
    if (count >= NPC_COMMENTS) break;
    if (said(id)) continue;
    const ctx = { roles: { a: item.from }, venueId: item.scene.venueId };
    const taken = item.comments.map((comment) => comment.text);
    // The first to comment gets a line picked by the item, the next the line after it: no chorus.
    const text = sayLineByHash(run, run.eng.content.lines.feed.npc, ctx, id, ['feedline', item.id], { skip: count, taken, kind: 'feed' });
    if (text) item.comments.push({ from: id, text });
    count += 1;
  }
}

// Who will like and comment on an item, and at which stage: all of it hashes of the seed, the item and
// the person, so it is worked out once per item and kept beside the engine (never in the save). A boost
// changes the odds, and with them the plan.
const PLANS = new WeakMap();
function planOf(run, item, audience) {
  const { state, eng } = run;
  if (!PLANS.has(eng)) PLANS.set(eng, new WeakMap());
  const plans = PLANS.get(eng);
  const boost = item.boost ? BOOST : 1;
  const known = plans.get(item);
  if (known?.boost === boost) return known;
  const due = (what, chanceOf) => {
    const list = [];
    for (const id of audience) {
      const at = firstStage(hashFloat(state.seed, what, item.id, id), chanceOf(run, item, id) * boost);
      if (at >= 0) list.push({ id, at });
    }
    return sortedBy(list, (entry) => entry.at, 'min');
  };
  const plan = { boost, like: due('like', likeChance), comment: due('comment', commentChance) };
  plans.set(item, plan);
  return plan;
}

// Friends of the poster like things; so does anyone who is in the picture. From where the two
// started, not where they stand tonight: the draw has to come out the same whenever it is made.
function likeChance(run, item, id) {
  const { state, eng } = run;
  const trust = baselinePair(eng, state.seed, id, item.from).trust;
  const p = 0.1 + 0.35 * (trust / 100) + (eng.cast.sameGroup(id, item.from) ? 0.1 : 0) + (item.with.includes(id) ? 0.25 : 0);
  return Math.min(0.95, p);
}

// The talkative ones comment (again by where their `chatty` started).
function commentChance(run, item, id) {
  const chatty = baselineTrait(run.eng.cast, run.state.seed, id, 'chatty');
  return 0.02 + 0.1 * (chatty / 100) + (item.with.includes(id) ? 0.15 : 0);
}
