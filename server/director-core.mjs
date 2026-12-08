// The Consequence Director: public entry. See DIRECTOR.md, which is the contract for everything here.
// Pure ES module: nothing from Node, no clock read and no unseeded randomness, so it loads in a browser as well.
import { DirectorError } from './director/errors.mjs';
import { validateContent } from './director/validate.mjs';
import { buildCast } from './director/cast.mjs';
import { buildIndex } from './director/index.mjs';
import { beginRun, finishRun as closeRun } from './director/run.mjs';
import { newGame } from './director/state.mjs';
import { answerPendingRipples } from './director/beats.mjs';
import { advance, choose, endScenario, startScenario, tonight } from './director/scenario.mjs';
import { jumpTo, nextDay, passTime } from './director/time.mjs';
import { view } from './director/view.mjs';
import { markRead, sendChat } from './director/social-chat.mjs';
import { feedComment, feedLike, growFeed, postMoment, postSnap } from './director/social-feed.mjs';
import { react } from './director/react.mjs';
import { miniGame } from './director/minigame.mjs';
import { cancelParty, dropStaleParty, partySlot, previewParty, sendParty, startParty } from './director/party.mjs';

export { DirectorError, validateContent };
export * from './director/constants.mjs';

// The helpers the phone, planner, react and mini-game layers build on. Each takes a `run`
// (beginRun(director.engine, state)); close it with finishRun(run) to get the outputs.
export { beginRun, emit, nextId, stamp, logLine, reportIssue, recapOf, worldDeltas } from './director/run.mjs';

// Closes a run and returns its outputs. A ripple raised outside a night and still waiting is answered
// first, so a host working at run level gets the same scene, and the same save, as a director.* call.
export function finishRun(run) {
  answerPendingRipples(run);
  return closeRun(run);
}
export { hash32, hashFloat, hashInt, hashPick, mulberry32, rand, randInt, chance, pickOne, weightedIndex, shuffle } from './director/rng.mjs';
export { clamp, clamp100, clampAbs, sortedBy } from './director/util.mjs';
export { buildCast, pairKey } from './director/cast.mjs';
export { baselineTrait } from './director/state.mjs';
export { dayInfo, dayIndexOf, dateInfo, dateWord, timeLabel, slotOf, todayTags, epochDay, isoOf } from './director/calendar.mjs';
export {
  baselinePair, readPair, touchPair, trustOf, tensionOf, attractionOf, statusOf, disposition, partnerOf, isTalking, canRomance,
  changePair, setStatus, sweepPair, sweepAll, addMemory, bumpDrama, dailyDrift, pairNames,
} from './director/relations.mjs';
export { presentSet, humansPresent, petPresent, venueOf, atHouse, hostId, structural, resolveRef, resolveRefs, playerIs, propOf } from './director/people.mjs';
export { renderText, renderLine, renderChat, styleChat, finishLine, pickLine, scrub } from './director/text.mjs';
export {
  dmThread, openEventThread, routeThread, postMessage, publicMessage, publicOption, saveContext, postChats, systemLine,
  postFeeds, postFeed, addMoment, bumpTone,
} from './director/social.mjs';
export {
  applyEffects, applyProps, applyRest, applyReply, changeWorld, changeChar, leaveScenario, arriveAtScenario, offerScenario, setProp,
} from './director/effects.mjs';
export { addRumor, gossipRound, tellChance, hearRumor, applyGossipReply } from './director/gossip.mjs';
export { raiseRipple, raiseOnce } from './director/ripples.mjs';
export { castRoles, canKeep, inPool, matchesWhere, recallMemory } from './director/casting.mjs';
export {
  whenHolds, slotsOk, weightOf, prepare, drawFrom, narrate, playBeat, playFixed, playBeatById, playAmbient,
  publicChoice, answerPendingRipples,
} from './director/beats.mjs';
export { attendance, tonight, pendingOffers, startScenario, advance, choose, endScenario } from './director/scenario.mjs';
export { toMorning, passTime, nextDay, jumpTo } from './director/time.mjs';
// The phone, the planner, react and the mini-games, as run-level functions (director.* wraps each of these).
export { lineFits, usableLines, chooseLine, sayLine, sayLineByHash, speakLine } from './director/lines.mjs';
export { view } from './director/view.mjs';
export { sendChat, markRead, readFreeText } from './director/social-chat.mjs';
export { feedLike, feedComment, postMoment, postSnap, feedUpdate, growFeed, growItem } from './director/social-feed.mjs';
export { react, reactionRule } from './director/react.mjs';
export { miniGame } from './director/minigame.mjs';
export { checkedPlan, previewParty, partyForecast, sendParty, cancelParty, startParty, partySlot, dropStaleParty } from './director/party.mjs';

// createDirector({ cast, content, rewrite?, onIssue? }). Throws when validateContent finds errors.
//   rewrite(kind, text, context)  the writer seam, called on every rendered line
//   onIssue(issue)                told when content could not be rendered as written (a slot nobody fills)
export function createDirector({ cast, content, rewrite = null, onIssue = null } = {}) {
  const report = validateContent(content, cast);
  if (!report.ok) throw new DirectorError('invalid_content', invalidMessage(report.errors), report.errors);
  const engine = { cast: buildCast(cast), content, index: buildIndex(content), rewrite, onIssue, hooks: {}, dayCache: new Map(), warnings: report.warnings };
  // The end of every slot of the day: RSVPs to a planned party arrive.
  engine.hooks.slot = partySlot;

  // What every call that can pass time ends with: a plan whose date has gone is dropped, and the feed
  // collects the likes and comments its items have earned by now (from hashes: the rng does not move).
  const settle = (run) => {
    dropStaleParty(run);
    growFeed(run);
  };
  // A mutating call: open a run, do the work, answer any ripple raised outside a night, close the run.
  // It returns the outputs, unless `give` picks something else (react returns its Reaction).
  const call = (work, { after = settle, give = (outputs) => outputs } = {}) => (state, ...args) => {
    const run = beginRun(engine, state);
    const result = work(run, ...args);
    answerPendingRipples(run);
    after?.(run);
    return give(finishRun(run), result);
  };
  const read = (work) => (state, ...args) => work(beginRun(engine, state), ...args);

  return {
    engine,
    newGame: (options) => newGame(engine, options),
    view: read(view),
    tonight: read(tonight),
    startScenario: call(startScenario),
    advance: call(advance),
    choose: call(choose),
    endScenario: call(endScenario),
    passTime: call(passTime),
    nextDay: call(nextDay),
    jumpTo: call(jumpTo, { after: null }), // dev: the daily drift and nothing else
    sendChat: call(sendChat),
    markRead: call(markRead),
    feedLike: call(feedLike),
    feedComment: call(feedComment),
    postMoment: call(postMoment),
    postSnap: call(postSnap),
    react: call(react, { give: (outputs, reaction) => reaction }),
    miniGame: call(miniGame),
    party: {
      preview: read(previewParty),
      send: call(sendParty),
      cancel: call(cancelParty),
      start: call(startParty),
    },
  };
}

function invalidMessage(errors) {
  const shown = errors.slice(0, 5).map((e) => `${e.path}: ${e.message}`).join('; ');
  const more = errors.length > 5 ? ` (and ${errors.length - 5} more)` : '';
  return `content has ${errors.length} error${errors.length === 1 ? '' : 's'}: ${shown}${more}`;
}
