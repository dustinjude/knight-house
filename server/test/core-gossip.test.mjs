import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addRumor, gossipRound, tellChance, hearRumor, applyGossipReply, touchPair, trustOf, tensionOf, DirectorError, RIPPLE,
} from '../director-core.mjs';
import { makeDirector, inRun, ofType, clone, HUMANS } from './fixtures.mjs';

const director = makeDirector();
const fresh = (seed = 5, playerId = 'remy') => director.newGame({ playerId, seed });
const within = (state, work) => inRun(director, state, work);

// Everybody distrusts everybody, except the pairs given: rumours can only move along those.
function wire(state, trusted) {
  within(state, (run) => {
    for (const a of HUMANS) for (const b of HUMANS) if (a < b) touchPair(run, a, b).trust = 20;
    for (const [a, b] of trusted) touchPair(run, a, b).trust = 80;
  });
}
function plant(state, { about = ['juno'], valence = -0.5, juicy = 2, witnesses = ['theo'], text = 'Juno cried at the firepit' } = {}) {
  return within(state, (run) => addRumor(run, { text, about, valence, juicy, witnesses, beatId: 'test' })).result;
}
const loud = (state, id) => Object.assign(state.chars[id].traits, { petty: 100, social: 100 });
const knowers = (rumor) => Object.keys(rumor.knownBy).sort();

test('tellChance: the documented formula', () => {
  const state = fresh();
  const rumor = plant(state, { juicy: 2 });
  Object.assign(state.chars.theo.traits, { petty: 75, social: 90 });
  const p = within(state, (run) => ({
    sameGroup: tellChance(run, rumor, 'theo', 'ivy'),
    across: tellChance(run, rumor, 'theo', 'kit'),
    toBridge: tellChance(run, rumor, 'theo', 'dex'),
    fromBridge: tellChance(run, rumor, 'dex', 'kit'),
    alliance: tellChance(run, rumor, 'wren', 'lark'),
  })).result;
  const base = 0.08 + 0.06 * 2 + (75 - 50) / 250 + (90 - 50) / 400;
  assert.ok(Math.abs(p.sameGroup - base) < 1e-9);
  assert.ok(Math.abs(p.across - base * 0.3) < 1e-9, 'x 0.3 across groups');
  assert.ok(Math.abs(p.toBridge - base) < 1e-9, 'unless the listener is the bridge');
  const dex = state.chars.dex.traits;
  assert.ok(Math.abs(p.fromBridge - (0.08 + 0.12 + (dex.petty - 50) / 250 + (dex.social - 50) / 400)) < 1e-9, 'or the teller is');
  assert.equal(p.alliance, 0.9, 'family with an alliance tells almost always');
  Object.assign(state.chars.theo.traits, { petty: 0, social: 0 });
  assert.equal(within(state, (run) => tellChance(run, { ...rumor, juicy: 1 }, 'theo', 'ivy')).result, 0, 'never below zero');
});

test('a round: people tell only those they trust at 55 or more, and a subject is never a teller', () => {
  const state = fresh();
  wire(state, [['theo', 'ivy'], ['theo', 'nico'], ['juno', 'milo']]);
  const rumor = plant(state, { witnesses: ['theo', 'juno'] });
  loud(state, 'theo');
  loud(state, 'juno');
  for (let i = 0; i < 40; i++) within(state, (run) => gossipRound(run));
  assert.deepEqual(knowers(rumor), ['ivy', 'juno', 'nico', 'theo'], 'theo told the two who trust theo; juno, the subject, told nobody');
  assert.deepEqual(rumor.knownBy.ivy, { from: 'theo', day: 0 });
});

test('a round: the player hears things but never passes them on alone', () => {
  const state = fresh();
  wire(state, [['remy', 'ivy'], ['remy', 'nico']]);
  const rumor = plant(state, { witnesses: ['remy'] });
  loud(state, 'remy');
  for (let i = 0; i < 40; i++) within(state, (run) => gossipRound(run));
  assert.deepEqual(knowers(rumor), ['remy']);
});

test('a round: someone who learns it this round does not pass it on until the next', () => {
  let secondHop = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const state = fresh(seed);
    wire(state, [['theo', 'ivy'], ['ivy', 'nico']]);
    const rumor = plant(state);
    loud(state, 'theo');
    loud(state, 'ivy');
    within(state, (run) => gossipRound(run));
    assert.ok(!rumor.knownBy.nico, 'nico is two hops away');
    within(state, (run) => gossipRound(run));
    if (rumor.knownBy.nico) secondHop += 1;
  }
  assert.ok(secondHop > 0, 'two rounds can carry it two hops');
});

test('rumours move one round per passTime and two after a night', () => {
  let afterSlot = 0;
  let afterNight = 0;
  for (let seed = 1; seed <= 40; seed++) {
    for (const how of ['slot', 'night']) {
      const state = fresh(seed);
      wire(state, [['theo', 'ivy'], ['ivy', 'nico']]);
      const rumor = plant(state);
      loud(state, 'theo');
      loud(state, 'ivy');
      if (how === 'slot') {
        director.passTime(state);
        assert.ok(!rumor.knownBy.nico, 'one round is one hop');
        if (rumor.knownBy.ivy) afterSlot += 1;
      } else {
        director.startScenario(state, 'pub_night', { present: ['olive'] });
        director.endScenario(state);
        if (rumor.knownBy.nico) afterNight += 1;
      }
    }
  }
  assert.ok(afterSlot > 5, 'a slot carries it one hop');
  assert.ok(afterNight > 0, 'a night carries it two');
});

test('a rumour stops travelling after ten days, and only the last sixty are kept', () => {
  const state = fresh();
  wire(state, [['theo', 'ivy']]);
  const rumor = plant(state);
  loud(state, 'theo');
  state.clock.day = 11;
  for (let i = 0; i < 40; i++) within(state, (run) => gossipRound(run));
  assert.deepEqual(knowers(rumor), ['theo']);
  state.clock.day = 10;
  for (let i = 0; i < 40; i++) within(state, (run) => gossipRound(run));
  assert.deepEqual(knowers(rumor), ['ivy', 'theo']);
  for (let i = 0; i < 70; i++) plant(state, { text: `story ${i}` });
  assert.equal(state.rumors.length, 60);
  assert.equal(state.rumors.at(-1).text, 'story 69');
});

// --- the wrong Sam ----------------------------------------------------------------------------------

const samRumor = (state) => plant(state, { about: ['sam_home', 'nico'], witnesses: ['ivy'], text: "Sam (home crew) and Nico left together" });

test('namesake: a forced distortion attaches the story to the other Sam, as a new rumour', () => {
  const state = fresh();
  const original = samRumor(state);
  const { result: heard } = within(state, (run) => hearRumor(run, original, 'ivy', 'kit', { distort: true }));
  assert.notEqual(heard.id, original.id);
  assert.equal(heard.distortedFrom, original.id);
  assert.deepEqual(heard.about, ['sam_dex', 'nico']);
  assert.equal(heard.text, "Sam (Dex's crew) and Nico left together");
  assert.deepEqual(heard.knownBy, { kit: { from: 'ivy', day: 0 } });
  assert.deepEqual(heard.origin, original.origin);
  assert.ok(!original.knownBy.kit, 'kit never heard the true version');
  assert.equal(state.rumors.length, 2);
  const again = within(state, (run) => hearRumor(run, original, 'ivy', 'wren', { distort: true })).result;
  assert.equal(again.id, heard.id, 'one distorted copy per story');
  assert.equal(state.rumors.length, 2);
  assert.deepEqual(knowers(heard), ['kit', 'wren']);
});

test('namesake: forbidden, or with no namesake in it, the story stays as it was', () => {
  const state = fresh();
  const original = samRumor(state);
  assert.equal(within(state, (run) => hearRumor(run, original, 'ivy', 'kit', { distort: false })).result.id, original.id);
  const plain = plant(state);
  assert.equal(within(state, (run) => hearRumor(run, plain, 'theo', 'kit', { distort: true })).result.id, plain.id);
  assert.equal(state.rumors.length, 2);
});

test('namesake: across groups it goes wrong about 35% of the time, inside a group never', () => {
  let wrong = 0;
  for (let seed = 1; seed <= 400; seed++) {
    const state = fresh(seed);
    const original = samRumor(state);
    if (within(state, (run) => hearRumor(run, original, 'ivy', 'kit')).result.distortedFrom) wrong += 1;
    const inside = samRumor(state);
    assert.equal(within(state, (run) => hearRumor(run, inside, 'ivy', 'milo')).result.distortedFrom, null);
  }
  assert.ok(wrong > 0.25 * 400 && wrong < 0.45 * 400, `expected about 140 of 400, got ${wrong}`);
});

test('namesake: the distorted version travels on its own, and hurts the wrong person', () => {
  const state = fresh();
  const original = plant(state, { about: ['sam_home'], witnesses: ['ivy'], valence: -0.8, juicy: 3, text: 'Sam got thrown out of the pub' });
  const wrong = within(state, (run) => hearRumor(run, original, 'ivy', 'kit', { distort: true })).result;
  const tension = within(state, (run) => tensionOf(run, 'sam_dex', 'ivy')).result;
  const { out } = within(state, (run) => hearRumor(run, wrong, 'kit', 'sam_dex'));
  assert.deepEqual(wrong.knownBy.sam_dex, { from: 'kit', day: 0 });
  assert.equal(within(state, (run) => tensionOf(run, 'sam_dex', 'ivy')).result, tension + 12, 'the other Sam blames whoever told kit');
  assert.deepEqual(ofType(out, 'ripple').map((o) => o.tag), [RIPPLE.crossGroupClash]);
});

// --- hearing it -------------------------------------------------------------------------------------

test('a subject who hears an ugly rumour blames the person who told the teller', () => {
  const state = fresh();
  const rumor = plant(state, { witnesses: ['theo'], juicy: 2 });
  within(state, (run) => hearRumor(run, rumor, 'theo', 'ivy'));
  const before = { tension: within(state, (run) => tensionOf(run, 'juno', 'theo')).result, drama: state.world.drama };
  const { out } = within(state, (run) => hearRumor(run, rumor, 'ivy', 'juno'));
  assert.equal(within(state, (run) => tensionOf(run, 'juno', 'theo')).result, before.tension + 8, '4 x juicy');
  assert.ok(state.world.drama >= before.drama + 2, 'and drama rises');
  assert.deepEqual(ofType(out, 'ripple'), [], 'same group: no clash');
});

test('a subject hearing it across groups raises Event.CrossGroupClash', () => {
  const state = fresh();
  const rumor = plant(state, { witnesses: ['kit'], juicy: 1 });
  within(state, (run) => hearRumor(run, rumor, 'kit', 'dex'));
  const { out } = within(state, (run) => hearRumor(run, rumor, 'dex', 'juno'));
  const ripple = ofType(out, 'ripple');
  assert.equal(ripple.length, 1);
  assert.equal(ripple[0].tag, 'Event.CrossGroupClash');
  assert.match(ripple[0].reason, /Juno and Kit|Kit and Juno/);
});

// The clash loop: an answer to a clash that starts a story, the story reaching its subject across
// groups, a new clash, a new answer, a new story. Neither link may close the circle.
test('a story that came out of a scene answering a ripple raises no new clash (the tension still rises)', () => {
  const state = fresh();
  const rumor = within(state, (run) => addRumor(run, { text: 'Juno and Kit nearly came to blows', about: ['juno'], valence: -0.5, juicy: 2, witnesses: ['kit'], beatId: 'rip_clash' })).result;
  within(state, (run) => hearRumor(run, rumor, 'kit', 'dex'));
  const before = within(state, (run) => tensionOf(run, 'juno', 'kit')).result;
  const { out } = within(state, (run) => hearRumor(run, rumor, 'dex', 'juno'));
  assert.deepEqual(ofType(out, 'ripple'), [], 'the fallout of an event is not a new event');
  assert.equal(within(state, (run) => tensionOf(run, 'juno', 'kit')).result, before + 8);
});

test('gossip raises a clash between the same two people once in a rumour\'s lifetime', () => {
  const state = fresh();
  const tell = (text) => {
    const rumor = plant(state, { witnesses: ['kit'], juicy: 1, text });
    within(state, (run) => hearRumor(run, rumor, 'kit', 'dex'));
    return ofType(within(state, (run) => hearRumor(run, rumor, 'dex', 'juno')).out, 'ripple').length;
  };
  assert.equal(tell('Juno cried at the firepit'), 1);
  director.nextDay(state);
  assert.equal(tell('Juno lost the keys again'), 0, 'the same two, a day later: no second clash');
  director.jumpTo(state, '2025-09-10');
  assert.equal(tell('Juno blamed the dog'), 1, 'ten days on it is news again');
});

test('hearsay does not stick to someone easygoing, either way round', () => {
  for (const who of ['juno', 'kit']) {
    const easy = makeDirector({ edit: (content, cast) => { cast.characters.find((c) => c.id === who).tags = ['easygoing']; } });
    const state = easy.newGame({ playerId: 'remy', seed: 5 });
    const rumor = inRun(easy, state, (run) => addRumor(run, { text: 'Juno cried at the firepit', about: ['juno'], valence: -0.5, juicy: 2, witnesses: ['kit'], beatId: 'test' })).result;
    inRun(easy, state, (run) => hearRumor(run, rumor, 'kit', 'dex'));
    const before = inRun(easy, state, (run) => tensionOf(run, 'juno', 'kit')).result;
    const { out } = inRun(easy, state, (run) => hearRumor(run, rumor, 'dex', 'juno'));
    assert.deepEqual(ofType(out, 'ripple'), [], `${who} is easygoing: no clash`);
    assert.equal(inRun(easy, state, (run) => tensionOf(run, 'juno', 'kit')).result, before, `${who} is easygoing: nobody is blamed`);
  }
});

test('a subject hearing it first-hand, or hearing something kind, blames nobody', () => {
  const state = fresh();
  const seen = plant(state, { witnesses: ['theo'] });
  const pairs = JSON.stringify(state.pairs);
  within(state, (run) => hearRumor(run, seen, 'theo', 'juno'));
  assert.equal(JSON.stringify(state.pairs), pairs, 'theo saw it: there is nobody behind theo to blame');
  const kind = plant(state, { witnesses: ['theo'], valence: 0.6, text: 'Juno paid for everyone' });
  within(state, (run) => hearRumor(run, kind, 'theo', 'ivy'));
  const drama = state.world.drama;
  within(state, (run) => hearRumor(run, kind, 'ivy', 'juno'));
  assert.equal(JSON.stringify(state.pairs), pairs);
  assert.equal(state.world.drama, drama);
});

test('the player hears one: a rumor output and a DM from the teller with three replies', () => {
  const state = fresh();
  const rumor = plant(state);
  const { out } = within(state, (run) => hearRumor(run, rumor, 'theo', 'remy'));
  assert.deepEqual(ofType(out, 'rumor'), [{ type: 'rumor', rumorId: rumor.id, text: 'Juno cried at the firepit', about: ['juno'], heardFrom: 'theo' }]);
  const [chat] = ofType(out, 'chat');
  assert.equal(chat.threadId, 'dm:theo');
  assert.equal(chat.message.from, 'theo');
  assert.match(chat.message.text, /juno cried at the firepit/i, 'built from lines.gossip.share');
  assert.ok(!/[{}]/.test(chat.message.text));
  assert.deepEqual(chat.message.replies, [
    { id: 'keep_quiet', label: 'not saying a word', tone: 'loyal' },
    { id: 'pass_it_on', label: 'oh everyone is hearing about this', tone: 'petty' },
    { id: 'tell_them', label: 'they should hear it from a friend', tone: 'honest' },
  ]);
  assert.deepEqual(state.threads['dm:theo'].members, ['remy', 'theo']);
  assert.equal(state.threads['dm:theo'].unread, 1);
  assert.deepEqual(state.threads['dm:theo'].messages.at(-1).gossip, { rumorId: rumor.id, tellerId: 'theo' });
});

test('the player hears one about themselves: no replies to pick', () => {
  const state = fresh();
  const rumor = plant(state, { about: ['remy'], witnesses: ['theo'], valence: 0.2, text: 'Remy won the whole table' });
  const { out } = within(state, (run) => hearRumor(run, rumor, 'theo', 'remy'));
  assert.equal(ofType(out, 'rumor').length, 1);
  assert.equal(ofType(out, 'chat')[0].message.replies, undefined);
});

// --- answering --------------------------------------------------------------------------------------

function told(seed = 5) {
  const state = fresh(seed);
  const rumor = plant(state);
  within(state, (run) => hearRumor(run, rumor, 'theo', 'remy'));
  return { state, rumor, message: state.threads['dm:theo'].messages.at(-1) };
}
const answer = (state, message, replyId) => within(state, (run) => applyGossipReply(run, message, replyId)).out;

test('keep_quiet: trust with the teller, and the teller answers', () => {
  const { state, rumor, message } = told();
  const trust = within(state, (run) => trustOf(run, 'remy', 'theo')).result;
  const out = answer(state, message, 'keep_quiet');
  assert.equal(within(state, (run) => trustOf(run, 'remy', 'theo')).result, trust + 2);
  assert.deepEqual(knowers(rumor), ['remy', 'theo']);
  assert.equal(message.answered, 'keep_quiet');
  assert.deepEqual(state.playerTones, { loyal: 1 });
  const [chat] = ofType(out, 'chat');
  assert.deepEqual([chat.threadId, chat.message.from], ['dm:theo', 'theo']);
});

test('pass_it_on: the player\'s closest friend now knows, and drama rises', () => {
  const { state, rumor, message } = told();
  const others = HUMANS.filter((id) => !['remy', 'theo', 'juno'].includes(id));
  const closest = within(state, (run) => others.map((id) => [trustOf(run, 'remy', id), id]).sort((x, y) => y[0] - x[0])[0][1]).result;
  const drama = state.world.drama;
  answer(state, message, 'pass_it_on');
  assert.deepEqual(rumor.knownBy[closest], { from: 'remy', day: 0 });
  assert.equal(knowers(rumor).length, 3);
  assert.equal(state.world.drama, drama + 1);
  assert.deepEqual(state.playerTones, { petty: 1 });
});

test('tell_them: the subject hears it from the player; closer to them, and the teller is not pleased', () => {
  const { state, rumor, message } = told();
  const before = within(state, (run) => ({ subject: trustOf(run, 'remy', 'juno'), teller: tensionOf(run, 'remy', 'theo'), blame: tensionOf(run, 'juno', 'theo') })).result;
  const out = answer(state, message, 'tell_them');
  assert.deepEqual(rumor.knownBy.juno, { from: 'remy', day: 0 });
  const after = within(state, (run) => ({ subject: trustOf(run, 'remy', 'juno'), teller: tensionOf(run, 'remy', 'theo'), blame: tensionOf(run, 'juno', 'theo') })).result;
  assert.equal(after.subject, before.subject + 5);
  assert.equal(after.teller, before.teller + 4);
  assert.equal(after.blame, before.blame + 8, 'the subject blames whoever told the player');
  assert.deepEqual(state.playerTones, { honest: 1 });
  assert.match(ofType(out, 'chat').at(-1).message.text, /juno|dead|fair/i);
});

test('a distorted copy counts towards the sixty kept', () => {
  const state = fresh();
  for (let i = 0; i < 59; i++) plant(state, { text: `story ${i}` });
  const original = samRumor(state);
  assert.equal(state.rumors.length, 60);
  const { result: heard } = within(state, (run) => hearRumor(run, original, 'ivy', 'kit', { distort: true }));
  assert.equal(state.rumors.length, 60, 'the copy pushed the oldest one out');
  assert.equal(state.rumors.at(-1), heard);
  assert.equal(state.rumors[0].text, 'story 1');
});

test('a round passes nothing on about a rumour that was pushed out of the save during it', () => {
  const order = director.engine.cast.humanIds;
  let dropped = 0;
  for (let seed = 1; seed <= 30; seed++) {
    const state = fresh(seed);
    wire(state, order.filter((id) => id !== 'kit').map((id) => ['kit', id]));
    loud(state, 'kit');
    // The oldest of sixty, and the only one anybody knows: the wrong Sam, when it comes, pushes it out.
    const original = plant(state, { about: ['sam_home', 'nico'], witnesses: ['kit'], juicy: 3, text: 'Sam (home crew) and Nico left together' });
    for (let i = 0; i < 59; i++) plant(state, { text: `story ${i}`, witnesses: [] });
    within(state, (run) => gossipRound(run));
    const wrong = state.rumors.find((rumor) => rumor.distortedFrom === original.id);
    if (!wrong) continue;
    dropped += 1;
    assert.ok(!state.rumors.includes(original));
    const firstWrong = order.indexOf(Object.keys(wrong.knownBy)[0]);
    const late = knowers(original).filter((id) => id !== 'kit' && order.indexOf(id) > firstWrong);
    assert.deepEqual(late, [], `seed ${seed}: told after it was gone`);
  }
  assert.ok(dropped >= 5, `${dropped} rounds pushed the original out`);
});

test('a gossip DM still waiting on a rumour the save has dropped stops asking; an answered one is left alone', () => {
  const { state, rumor, message } = told();
  const second = plant(state, { text: 'Juno has a secret playlist' });
  within(state, (run) => hearRumor(run, second, 'theo', 'remy'));
  const later = state.threads['dm:theo'].messages.at(-1);
  answer(state, later, 'keep_quiet');
  assert.ok(message.replies && message.ctx && later.answered);
  for (let i = 0; i < 58; i++) plant(state, { text: `story ${i}` });
  assert.ok(state.rumors.includes(rumor) && message.replies, 'still in the save, still a question');
  plant(state, { text: 'story 58' });
  assert.ok(!state.rumors.includes(rumor));
  assert.deepEqual(Object.keys(message).sort(), ['from', 'gossip', 'id', 't', 'text'], 'the message stays, the question goes');
  plant(state, { text: 'story 59' });
  assert.ok(!state.rumors.includes(second));
  assert.equal(later.answered, 'keep_quiet');
  assert.ok(later.replies, 'what was answered keeps its record');
  assert.throws(() => director.sendChat(state, { threadId: 'dm:theo', messageId: message.id, replyId: 'keep_quiet' }), { code: 'unknown_message' });
});

test('answering: unknown replies and rumours are refused', () => {
  const { state, message } = told();
  const code = (expected) => (error) => error instanceof DirectorError && error.code === expected;
  assert.throws(() => answer(state, message, 'shrug'), code('unknown_reply'));
  assert.throws(() => answer(state, { gossip: { rumorId: 'r999', tellerId: 'theo' } }, 'keep_quiet'), code('unknown_rumor'));
  assert.throws(() => answer(state, {}, 'keep_quiet'), code('unknown_rumor'));
});

test('gossip survives a save: knownBy, distortions and pending replies are plain JSON', () => {
  const { state, message } = told();
  const original = samRumor(state);
  within(state, (run) => hearRumor(run, original, 'ivy', 'kit', { distort: true }));
  const copy = clone(state);
  const copyMessage = copy.threads['dm:theo'].messages.find((m) => m.id === message.id);
  assert.deepEqual(answer(copy, copyMessage, 'tell_them'), answer(state, message, 'tell_them'));
  for (let i = 0; i < 5; i++) {
    director.passTime(state);
    director.passTime(copy);
  }
  assert.deepEqual(copy, state);
});
