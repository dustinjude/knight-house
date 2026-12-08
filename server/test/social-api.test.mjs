// The phone, planner, react and mini-game surface as a whole: what is there, what it emits, and the
// ground rules that hold across all of it.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../director-core.mjs';
import { GENDERED_WORDS, OUTPUT_TYPES, partySlot } from '../director-core.mjs';
import { clone, makeDirector, partyPlan, play, textsOf } from './fixtures.mjs';

test('the director has every documented call', () => {
  const director = makeDirector();
  assert.deepEqual(Object.keys(director), [
    'engine', 'newGame', 'view', 'tonight', 'startScenario', 'advance', 'choose', 'endScenario', 'passTime', 'nextDay', 'jumpTo',
    'sendChat', 'markRead', 'feedLike', 'feedComment', 'postMoment', 'postSnap', 'react', 'miniGame', 'party',
  ]);
  assert.deepEqual(Object.keys(director.party), ['preview', 'send', 'cancel', 'start']);
  for (const [name, call] of [...Object.entries(director), ...Object.entries(director.party)]) {
    if (name !== 'engine' && name !== 'party') assert.equal(typeof call, 'function', name);
  }
  assert.equal(director.engine.hooks.slot, partySlot, 'RSVPs arrive at the end of every slot of the day');
});

test('the run-level functions behind those calls are exported for a host to build on', () => {
  const names = [
    'view', 'sendChat', 'markRead', 'readFreeText', 'feedLike', 'feedComment', 'postMoment', 'postSnap', 'feedUpdate', 'growFeed', 'growItem',
    'react', 'reactionRule', 'miniGame', 'checkedPlan', 'previewParty', 'partyForecast', 'sendParty', 'cancelParty', 'startParty',
    'partySlot', 'dropStaleParty', 'lineFits', 'usableLines', 'chooseLine', 'sayLine', 'sayLineByHash', 'speakLine', 'baselineTrait',
  ];
  for (const name of names) assert.equal(typeof core[name], 'function', name);
  for (const name of ['OUTPUT_TYPES', 'PARTY_OPENNESS', 'PARTY_EXTRAS', 'PARTY_SUPPLIES', 'RSVP_ANSWERS', 'OWNER_MOODS', 'CONFLICT_KINDS', 'REACTION_DELTAS']) {
    assert.ok(Array.isArray(core[name]) || typeof core[name] === 'object', name);
  }
});

// A week of everything at once. `sent` is every word the player chose to put out.
function busyWeek(director, seed) {
  const state = director.newGame({ playerId: 'remy', seed });
  const outputs = [];
  const reactions = [];
  const sent = new Set(['House party at the house, Monday', 'House party is off', 'House party at the house, Friday']);
  const say = (threadId, text) => {
    sent.add(text);
    outputs.push(...director.sendChat(state, { threadId, text }));
  };
  const keep = (out) => outputs.push(...out);

  keep(director.party.send(state, partyPlan({ date: '2025-08-22' })));
  keep(director.party.cancel(state));
  keep(director.party.send(state, partyPlan({ date: '2025-08-18', openness: 'posted', extras: ['beer_pong', 'dj', 'pool'], neighborsWarned: true })));
  say('crew', 'party at ours tonight, bring ice');
  keep(director.passTime(state));
  say('dm:kit', 'you coming?');
  keep(director.party.start(state));
  for (let beat = 0; state.scenario && beat < 40; beat++) {
    if (state.scenario.choice) {
      const option = state.scenario.choice.options[beat % state.scenario.choice.options.length];
      sent.add(option.label);
      keep(director.choose(state, option.id));
      continue;
    }
    keep(director.advance(state));
    if (!state.scenario) break;
    if (beat === 1) keep(director.miniGame(state, { game: 'beer_pong', type: 'result', won: true, cupsLeft: 4, partnerId: 'dex', opponentIds: ['juno', 'theo'], highlights: { redemption: true, streak: 3 } }));
    if (beat === 2) for (const kind of ['drop_hit', 'request_ignored', 'peak']) keep(director.miniGame(state, { game: 'dj_booth', type: 'moment', kind, requesterId: 'milo' }));
    if (beat === 3) keep(director.miniGame(state, { game: 'dj_booth', type: 'tick', energy: 95, noiseDb: 99 }));
    if (beat === 4) keep(director.miniGame(state, { game: 'dj_booth', type: 'set_end', avgEnergy: 80, peakEnergy: 96, trainwrecks: 1 }));
    if (beat === 5) for (const type of ['spilled_drink', 'broke_item', 'made_shots', 'pet_fed', 'late_rent']) reactions.push(director.react(state, { type, targetId: 'dex', intensity: (beat % 3) + 1 }));
    if (beat === 6) say(state.scenario.threadId, 'SHOTS');
    if (beat === 3) keep(play(director, state, 'hp_pool_shoe') ?? []);
    for (const moment of state.moments.filter((entry) => !entry.posted)) {
      sent.add(moment.caption);
      keep(director.postMoment(state, moment.id, { kind: beat % 2 ? 'post' : 'story' }));
    }
    const item = state.feed.findLast((entry) => entry.from !== 'remy' && !entry.likes.includes('remy'));
    if (item) {
      keep(director.feedLike(state, item.id));
      sent.add('who let you post this');
      keep(director.feedComment(state, item.id, { quickId: 'tease' }));
    }
  }
  for (let day = 0; day < 3; day++) {
    keep(director.nextDay(state));
    // Answer whatever is waiting: gossip gets passed on, anything else gets its first reply.
    for (const thread of Object.values(state.threads)) {
      for (const message of thread.messages.filter((entry) => entry.replies && !entry.answered)) {
        if (message.gossip && !state.rumors.some((rumor) => rumor.id === message.gossip.rumorId)) continue;
        const reply = message.replies[day % message.replies.length];
        sent.add(reply.label);
        keep(director.sendChat(state, { threadId: thread.id, messageId: message.id, replyId: reply.id }));
      }
    }
    keep(director.markRead(state, 'feed'));
  }
  return { state, outputs, reactions, sent };
}

test('everything emitted in a busy week has a documented type, and no slot survives in any text', () => {
  const director = makeDirector();
  const seenTypes = new Set();
  for (let seed = 1; seed <= 12; seed++) {
    const { outputs, reactions, state } = busyWeek(director, seed);
    for (const output of outputs) {
      assert.ok(OUTPUT_TYPES.includes(output.type), `undocumented output type "${output.type}"`);
      seenTypes.add(output.type);
    }
    for (const text of [...textsOf(outputs), ...textsOf(reactions), ...textsOf(director.view(state))]) {
      assert.equal(/\{[^{}]*\}/.test(text), false, `an unfilled slot in "${text}"`);
    }
    assert.deepEqual(clone(state), state, 'the save is plain JSON at the end of it');
  }
  for (const type of ['chat', 'feed', 'feed_update', 'rsvp', 'reaction', 'mini', 'toast', 'world', 'scenario', 'narration', 'moment']) {
    assert.ok(seenTypes.has(type), `the week never produced a "${type}" output`);
  }
});

test('nothing the engine says on its own account uses a gendered word for anyone', () => {
  const director = makeDirector();
  const gendered = new RegExp(`\\b(${GENDERED_WORDS.join('|')})\\b`, 'i');
  for (let seed = 1; seed <= 12; seed++) {
    const { outputs, reactions, state } = busyWeek(director, seed);
    const texts = [
      ...textsOf(outputs), ...textsOf(reactions), ...state.memories.map((memory) => memory.text), ...state.rumors.map((rumor) => rumor.text),
      ...state.log.map((line) => line.text), ...director.party.preview(state, partyPlan({ date: '2025-10-31', openness: 'posted' })).notes,
    ];
    for (const text of texts) assert.equal(gendered.test(text), false, `"${text}"`);
  }
});

test('the player never says, likes or comments on anything they did not choose to', () => {
  const director = makeDirector();
  for (let seed = 1; seed <= 12; seed++) {
    const { state, sent } = busyWeek(director, seed);
    for (const thread of Object.values(state.threads)) {
      for (const message of thread.messages.filter((entry) => entry.from === 'remy')) {
        assert.ok(sent.has(message.text), `seed ${seed}: the player "said" ${JSON.stringify(message.text)} in ${thread.id}`);
      }
    }
    for (const item of state.feed) {
      for (const comment of item.comments.filter((entry) => entry.from === 'remy')) assert.ok(sent.has(comment.text), comment.text);
      if (item.from === 'remy') assert.ok(sent.has(item.caption), `the player "posted" ${JSON.stringify(item.caption)}`);
    }
  }
  // And with the phone left alone for a week, there is nothing from the player at all.
  let posts = 0;
  for (let seed = 1; seed <= 6; seed++) {
    const state = director.newGame({ playerId: 'remy', seed });
    director.startScenario(state, 'house_party');
    for (let guard = 0; state.scenario && guard < 200; guard++) {
      if (state.scenario.choice) director.choose(state, state.scenario.choice.options[0].id);
      else director.advance(state);
    }
    for (let day = 0; day < 6; day++) director.nextDay(state);
    const mine = Object.values(state.threads).flatMap((thread) => thread.messages).filter((message) => message.from === 'remy');
    assert.deepEqual(mine, [], `seed ${seed}`);
    posts += state.feed.length;
    assert.equal(state.feed.some((item) => item.from === 'remy' || item.likes.includes('remy') || item.comments.some((comment) => comment.from === 'remy')), false);
  }
  assert.ok(posts > 0, 'other people did post');
});

test('a busy week is the same week twice, and the same week through JSON', () => {
  const director = makeDirector();
  const one = busyWeek(director, 71);
  const two = busyWeek(director, 71);
  assert.deepEqual(two.outputs, one.outputs);
  assert.deepEqual(two.reactions, one.reactions);
  assert.deepEqual(two.state, one.state);
  assert.deepEqual(director.view(JSON.parse(JSON.stringify(one.state))), director.view(one.state));
  assert.notDeepEqual(busyWeek(director, 72).outputs, one.outputs);
});

test('every refusal is a DirectorError with a code of its own', () => {
  const director = makeDirector();
  const state = director.newGame({ playerId: 'remy', seed: 1 });
  const refusals = [
    [() => director.sendChat(state, { threadId: 'nope', text: 'hi' }), 'unknown_thread'],
    [() => director.sendChat(state, { threadId: 'crew', replyId: 'x' }), 'unknown_message'],
    [() => director.sendChat(state, { threadId: 'crew', text: ' ' }), 'empty_message'],
    [() => director.sendChat(state, null), 'unknown_thread'],
    [() => director.markRead(state, 'nope'), 'unknown_thread'],
    [() => director.feedLike(state, 'f0'), 'unknown_item'],
    [() => director.feedComment(state, 'f0', { quickId: 'hype' }), 'unknown_item'],
    [() => director.feedComment(state, 'f0', null), 'unknown_item'],
    [() => director.postMoment(state, 'mo0'), 'unknown_moment'],
    [() => director.postMoment(state, 'mo0', null), 'unknown_moment'],
    [() => director.react(state, null), 'unknown_event'],
    [() => director.miniGame(state, null), 'unknown_event'],
    [() => director.react(state, { type: 'nope' }), 'unknown_event'],
    [() => director.react(state, { type: 'spilled_drink', targetId: 'nobody' }), 'unknown_character'],
    [() => director.miniGame(state, { game: 'darts', type: 'result' }), 'unknown_event'],
    [() => director.party.preview(state, null), 'bad_plan'],
    [() => director.party.preview(state, partyPlan({ scenarioId: 'nope' })), 'unknown_scenario'],
    [() => director.party.preview(state, partyPlan({ date: 'soon' })), 'bad_date'],
    [() => director.party.preview(state, partyPlan({ invited: ['nobody'] })), 'unknown_character'],
    [() => director.party.cancel(state), 'no_party'],
    [() => director.party.start(state), 'no_party'],
    [() => director.view(null), 'bad_state'],
  ];
  const before = clone(state);
  for (const [attempt, code] of refusals) {
    assert.throws(attempt, (error) => error instanceof core.DirectorError && error.code === code && typeof error.message === 'string' && error.message.length > 0, code);
  }
  assert.deepEqual(state, before, 'and a refusal changes nothing');
});
