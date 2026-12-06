// director.sendChat and director.markRead: quick replies, answers to gossip, free text, reading.
import test from 'node:test';
import assert from 'node:assert/strict';
import { addRumor, hearRumor, leaveScenario, pairKey, readFreeText, tensionOf, trustOf } from '../director-core.mjs';
import { HUMANS, clone, fixtureContent, hostedNight, inRun, makeDirector, ofType, play, styledAll } from './fixtures.mjs';

const lines = fixtureContent().lines;
const pair = (state, a, b) => state.pairs[pairKey(a, b)];
const trust = (director, state, a, b) => inRun(director, clone(state), (run) => trustOf(run, a, b)).result;

// A pub night where somebody has just asked the player a question by DM.
function askedAtThePub(seed = 4) {
  const director = makeDirector();
  const state = director.newGame({ playerId: 'remy', seed });
  director.startScenario(state, 'pub_night', { present: ['remy', 'juno', 'theo', 'dex', 'milo', 'nico'] });
  const [asked] = ofType(play(director, state, 'pn_dm'), 'chat');
  return { director, state, threadId: asked.threadId, asker: asked.message.from, messageId: asked.message.id };
}

// The player has just been told a rumour about Dex and Milo, by Juno.
function toldARumor({ seed = 2, about = ['dex', 'milo'], valence = -0.4 } = {}) {
  const director = makeDirector();
  const state = director.newGame({ playerId: 'remy', seed });
  const { result: rumor, out } = inRun(director, state, (run) => {
    const made = addRumor(run, { text: 'Dex and Milo skipped out on the tab', about, valence, juicy: 2, witnesses: ['juno'] });
    hearRumor(run, made, 'juno', 'remy');
    return made;
  });
  return { director, state, rumor, out };
}

// --- quick replies ---------------------------------------------------------------------------------

test('quick reply: the label goes up as the player\'s line, the effects apply and the `then` lines follow', () => {
  const { director, state, threadId, asker, messageId } = askedAtThePub();
  assert.equal(threadId, `dm:${asker}`);
  assert.equal(state.threads[threadId].unread, 1);
  const before = trust(director, state, 'remy', asker);
  const out = director.sendChat(state, { threadId, messageId, replyId: 'stay' });

  const chats = ofType(out, 'chat');
  assert.equal(chats.length, 2);
  assert.deepEqual([chats[0].threadId, chats[0].message.from, chats[0].message.text], [threadId, 'remy', 'one more round']);
  assert.equal(chats[1].message.from, asker);
  assert.ok(styledAll(director, state, asker, ['ok one more. you are buying']).includes(chats[1].message.text));
  assert.equal(pair(state, 'remy', asker).trust, before + 2);
  assert.equal(state.playerTones.hype, 1);
  const stored = state.threads[threadId].messages.find((message) => message.id === messageId);
  assert.equal(stored.answered, 'stay');
  assert.deepEqual(state.threads[threadId].messages.map((message) => message.from), [asker, 'remy', asker]);
  assert.equal(state.threads[threadId].unread, 1, 'reading to reply clears the count; the answer that follows is new');
});

test('quick reply: every effect applies before the `then` lines, so a line from someone the reply brought in lands in tonight\'s thread', () => {
  // One question with three replies: bring kit in, send theo home, start something with ivy. Each `then` line comes from that person.
  const ask = {
    id: 'pn_order', weight: 1, max: 3,
    roles: { a: { pick: { by: 'trust:player', order: 'max' } }, k: { who: 'absent', where: { trait: { social: [0, 100] } } }, t: {} },
    chat: [{
      thread: 'dm:a', from: 'a', text: 'so what now',
      replies: [
        { id: 'call', label: 'tell {k} to get down here', tone: 'hype', effects: [{ op: 'arrive', who: 'k' }], then: [{ thread: 'event', from: 'k', text: 'walking in now' }] },
        { id: 'home', label: '{t} should go home', tone: 'responsible', effects: [{ op: 'leave', who: 't' }], then: [{ thread: 'event', from: 't', text: 'ok i am out' }] },
        { id: 'flag', label: 'flag it', tone: 'chaotic', effects: [{ op: 'flag', set: 'rang' }, { op: 'world', drama: 4 }], then: [{ thread: 'dm:a', from: 'a', text: 'done' }] },
      ],
    }],
  };
  const setup = () => {
    const director = makeDirector({ edit: (content) => content.packs.find((p) => p.id === 'pub_night').beats.push(ask) });
    const state = director.newGame({ playerId: 'remy', seed: 4 });
    director.startScenario(state, 'pub_night', { present: ['remy', 'juno', 'theo', 'dex', 'milo', 'nico'] });
    const [asked] = ofType(play(director, state, 'pn_order', { k: 'kit', t: 'theo' }), 'chat');
    return { director, state, threadId: asked.threadId, event: state.scenario.threadId };
  };
  // A line as its sender types it (text style applied) reads as the line written.
  const said = (director, state, out) => ofType(out, 'chat').map((chat) => {
    const { from, text, system } = chat.message;
    const written = ['walking in now', 'ok i am out', 'done'].find((line) => styledAll(director, state, from, [line]).includes(text));
    return [chat.threadId, from, system ? '(system)' : written ?? text];
  });

  let { director, state, threadId, event } = setup();
  let out = director.sendChat(state, { threadId, replyId: 'call' });
  assert.deepEqual(said(director, state, out).slice(1), [[event, 'kit', '(system)'], [event, 'kit', 'walking in now']], 'kit joins, then speaks in tonight\'s thread');
  assert.ok(state.scenario.present.includes('kit'));

  ({ director, state, threadId, event } = setup());
  out = director.sendChat(state, { threadId, replyId: 'home' });
  assert.deepEqual(said(director, state, out).slice(1), [[event, 'theo', '(system)'], [event, 'theo', 'ok i am out']], 'theo leaves, and the goodbye still reaches the thread');

  ({ director, state, threadId } = setup());
  out = director.sendChat(state, { threadId, replyId: 'flag' });
  assert.equal(state.scenario.flags.rang, true);
  const types = out.map((output) => output.type);
  assert.ok(types.indexOf('world') > types.lastIndexOf('chat'), 'the world output still comes last');
});

test('quick reply: without a messageId the newest open question that offers the reply is answered', () => {
  const { director, state, threadId, asker, messageId } = askedAtThePub();
  const before = trust(director, state, 'remy', asker);
  const out = director.sendChat(state, { threadId, replyId: 'bail' });
  assert.deepEqual(ofType(out, 'chat').map((chat) => [chat.message.from, chat.message.text]), [['remy', 'get me out of here']]);
  assert.equal(pair(state, 'remy', asker).trust, before + 3);
  assert.equal(state.threads[threadId].messages.find((message) => message.id === messageId).answered, 'bail');
  assert.equal(state.playerTones.honest, 1);
  assert.equal(state.threads[threadId].unread, 0);
});

test('quick reply: the label is sent as written, not in the player\'s text style', () => {
  const { director, state, threadId } = askedAtThePub();
  assert.equal(state.chars.remy.textStyle, 'caps');
  director.sendChat(state, { threadId, replyId: 'stay' });
  assert.equal(state.threads[threadId].messages[1].text, 'one more round');
});

const REFUSALS = [
  ['a thread that does not exist', (t) => ({ threadId: 'dm:nobody', replyId: 'stay' }), 'unknown_thread'],
  ['a DM nobody has opened yet', (t) => ({ threadId: 'dm:ivy', replyId: 'stay' }), 'unknown_thread'],
  ['no thread at all', (t) => ({ replyId: 'stay' }), 'unknown_thread'],
  ['a message that is not in the thread', (t) => ({ threadId: t.threadId, messageId: 'msg999', replyId: 'stay' }), 'unknown_message'],
  ['a reply nothing open offers', (t) => ({ threadId: t.threadId, replyId: 'keep_quiet' }), 'unknown_message'],
  ['a thread with no question in it', (t) => ({ threadId: 'house', replyId: 'stay' }), 'unknown_message'],
  ['a reply the named message does not have', (t) => ({ threadId: t.threadId, messageId: t.messageId, replyId: 'nope' }), 'unknown_reply'],
];

for (const [what, input, code] of REFUSALS) {
  test(`quick reply: ${what} is refused with ${code}, and nothing is sent`, () => {
    const asked = askedAtThePub();
    const before = clone(asked.state);
    assert.throws(() => asked.director.sendChat(asked.state, input(asked)), { name: 'DirectorError', code });
    assert.deepEqual(asked.state, before);
  });
}

test('quick reply: a question can be answered once', () => {
  const { director, state, threadId, messageId } = askedAtThePub();
  director.sendChat(state, { threadId, messageId, replyId: 'stay' });
  const before = clone(state);
  assert.throws(() => director.sendChat(state, { threadId, messageId, replyId: 'bail' }), { code: 'already_answered' });
  assert.throws(() => director.sendChat(state, { threadId, replyId: 'bail' }), { code: 'unknown_message' }, 'nothing is open any more');
  assert.deepEqual(state, before);
});

test('quick reply: a plain message that asked nothing cannot be answered', () => {
  const { director, state, threadId } = askedAtThePub();
  director.sendChat(state, { threadId, replyId: 'stay' });
  const plain = state.threads[threadId].messages.at(-1);
  assert.throws(() => director.sendChat(state, { threadId, messageId: plain.id, replyId: 'stay' }), { code: 'unknown_message' });
});

// --- gossip ----------------------------------------------------------------------------------------

test('gossip: being told a rumour is a DM with the three replies', () => {
  const { state, out } = toldARumor();
  const [dm] = ofType(out, 'chat');
  assert.equal(dm.threadId, 'dm:juno');
  assert.deepEqual(dm.message.replies.map((reply) => [reply.id, reply.tone]), [['keep_quiet', 'loyal'], ['pass_it_on', 'petty'], ['tell_them', 'honest']]);
  assert.deepEqual(dm.message.replies.map((reply) => reply.label), [lines.gossip.replies.keep_quiet, lines.gossip.replies.pass_it_on, lines.gossip.replies.tell_them]);
  assert.match(dm.message.text, /skipped out on the tab/i);
  assert.deepEqual(Object.keys(state.rumors[0].knownBy).sort(), ['juno', 'remy']);
});

test('gossip: keep_quiet tells nobody, and the teller trusts the player more', () => {
  const { director, state, rumor } = toldARumor();
  const before = trust(director, state, 'remy', 'juno');
  const out = director.sendChat(state, { threadId: 'dm:juno', replyId: 'keep_quiet' });
  assert.deepEqual(Object.keys(rumor.knownBy).sort(), ['juno', 'remy'], 'nobody new knows');
  assert.equal(pair(state, 'remy', 'juno').trust, before + 2);
  const chats = ofType(out, 'chat').map((chat) => chat.message);
  assert.deepEqual([chats[0].from, chats[0].text], ['remy', lines.gossip.replies.keep_quiet]);
  assert.equal(chats[1].from, 'juno');
  assert.ok(styledAll(director, state, 'juno', lines.gossip.afterKeepQuiet).includes(chats[1].text), chats[1].text);
  assert.equal(state.playerTones.loyal, 1);
  assert.equal(state.threads['dm:juno'].messages[0].answered, 'keep_quiet');
});

test('gossip: pass_it_on means the player\'s closest friend who had not heard it now has, from the player', () => {
  const { director, state, rumor } = toldARumor();
  const candidates = HUMANS.filter((id) => !['remy', 'juno', 'dex', 'milo'].includes(id));
  const best = Math.max(...candidates.map((id) => trust(director, state, 'remy', id)));
  const drama = state.world.drama;
  const out = director.sendChat(state, { threadId: 'dm:juno', replyId: 'pass_it_on' });

  const fresh = Object.keys(rumor.knownBy).filter((id) => !['juno', 'remy'].includes(id));
  assert.equal(fresh.length, 1, 'exactly one more person knows');
  const [friend] = fresh;
  assert.ok(candidates.includes(friend), 'never a subject of the rumour, never the teller');
  assert.deepEqual(rumor.knownBy[friend], { from: 'remy', day: 0 });
  assert.equal(trust(director, state, 'remy', friend), best, 'the closest of them');
  assert.equal(state.world.drama, drama + 1);
  assert.equal(state.playerTones.petty, 1);
  const answer = ofType(out, 'chat').at(-1).message;
  assert.equal(answer.from, 'juno');
  assert.ok(styledAll(director, state, 'juno', lines.gossip.afterPassItOn).includes(answer.text), answer.text);
  assert.deepEqual(ofType(out, 'world')[0].deltas, { drama: 1 });
});

test('gossip: tell_them means the people it is about hear it from the player, and the teller is not pleased', () => {
  const { director, state, rumor } = toldARumor();
  const before = { dex: trust(director, state, 'remy', 'dex'), milo: trust(director, state, 'remy', 'milo') };
  const tension = inRun(director, clone(state), (run) => tensionOf(run, 'remy', 'juno')).result;
  const out = director.sendChat(state, { threadId: 'dm:juno', replyId: 'tell_them' });

  assert.deepEqual(Object.keys(rumor.knownBy).sort(), ['dex', 'juno', 'milo', 'remy']);
  assert.deepEqual(rumor.knownBy.dex, { from: 'remy', day: 0 });
  assert.deepEqual(rumor.knownBy.milo, { from: 'remy', day: 0 });
  assert.equal(pair(state, 'remy', 'dex').trust, before.dex + 5);
  assert.equal(pair(state, 'remy', 'milo').trust, before.milo + 5);
  assert.equal(pair(state, 'remy', 'juno').tension, tension + 4);
  assert.equal(state.playerTones.honest, 1);
  const answer = ofType(out, 'chat').at(-1).message;
  assert.equal(answer.from, 'juno');
  assert.ok(styledAll(director, state, 'juno', lines.gossip.afterTellThem, { roles: { a: 'dex' } }).includes(answer.text), answer.text);
});

test('gossip: the three replies leave three different sets of people knowing', () => {
  const knowers = (replyId) => {
    const { director, state, rumor } = toldARumor({ seed: 7 });
    director.sendChat(state, { threadId: 'dm:juno', replyId });
    return Object.keys(rumor.knownBy).sort();
  };
  const [quiet, passed, told] = ['keep_quiet', 'pass_it_on', 'tell_them'].map(knowers);
  assert.equal(quiet.length, 2);
  assert.equal(passed.length, 3);
  assert.equal(told.length, 4);
  assert.equal(passed.some((id) => ['dex', 'milo'].includes(id)), false);
  assert.ok(told.includes('dex') && told.includes('milo'));
});

test('gossip: a gossip DM is answered once, and only with a gossip reply', () => {
  const { director, state } = toldARumor();
  assert.throws(() => director.sendChat(state, { threadId: 'dm:juno', replyId: 'stay' }), { code: 'unknown_message' });
  const messageId = state.threads['dm:juno'].messages[0].id;
  assert.throws(() => director.sendChat(state, { threadId: 'dm:juno', messageId, replyId: 'stay' }), { code: 'unknown_reply' });
  director.sendChat(state, { threadId: 'dm:juno', replyId: 'keep_quiet' });
  assert.throws(() => director.sendChat(state, { threadId: 'dm:juno', messageId, replyId: 'tell_them' }), { code: 'already_answered' });
});

test('gossip: answering about a rumour the save no longer holds is refused, with nothing sent', () => {
  const { director, state } = toldARumor();
  state.rumors.length = 0;
  const before = clone(state);
  assert.throws(() => director.sendChat(state, { threadId: 'dm:juno', replyId: 'pass_it_on' }), { code: 'unknown_rumor' });
  assert.deepEqual(state, before);
});

test('gossip: a rumour about the player arrives with nothing to decide', () => {
  const { director, state, out } = toldARumor({ about: ['remy', 'dex'] });
  const [dm] = ofType(out, 'chat');
  assert.equal(dm.message.replies, undefined);
  assert.throws(() => director.sendChat(state, { threadId: 'dm:juno', replyId: 'keep_quiet' }), { code: 'unknown_message' });
});

// --- free text -------------------------------------------------------------------------------------

test('free text: goes up as typed, trimmed, and capped at 500 characters', () => {
  const director = makeDirector();
  const state = director.newGame({ playerId: 'remy', seed: 1 });
  const [mine] = ofType(director.sendChat(state, { threadId: 'crew', text: '   who Is In   ' }), 'chat');
  assert.deepEqual([mine.threadId, mine.message.from, mine.message.text], ['crew', 'remy', 'who Is In']);
  const long = 'a'.repeat(700);
  const [capped] = ofType(director.sendChat(state, { threadId: 'crew', text: long }), 'chat');
  assert.equal(capped.message.text, 'a'.repeat(500));
});

test('free text: the 500 are characters, so an emoji on the cut is kept whole or left out, never halved', () => {
  const director = makeDirector();
  const state = director.newGame({ playerId: 'remy', seed: 1 });
  const send = (text) => ofType(director.sendChat(state, { threadId: 'crew', text }), 'chat')[0].message.text;
  // 499 letters and an emoji are 500 characters: all of it goes up.
  assert.equal(send(`${'a'.repeat(499)}🔥`), `${'a'.repeat(499)}🔥`);
  // One character more and the cut falls after the emoji, not inside it.
  assert.equal(send(`${'a'.repeat(499)}🔥🔥 and more`), `${'a'.repeat(499)}🔥`);
  assert.equal(send(`${'a'.repeat(500)}🔥`), 'a'.repeat(500));
  for (const message of Object.values(state.threads).flatMap((thread) => thread.messages)) {
    assert.ok(message.text.isWellFormed(), 'no lone surrogate in the save');
  }
});

for (const [what, text] of [['nothing', undefined], ['an empty string', ''], ['only spaces', '   \n '], ['a number', 42], ['null', null]]) {
  test(`free text: ${what} is refused with empty_message, and nothing is sent`, () => {
    const director = makeDirector();
    const state = director.newGame({ playerId: 'remy', seed: 1 });
    const before = clone(state);
    assert.throws(() => director.sendChat(state, { threadId: 'crew', text }), { name: 'DirectorError', code: 'empty_message' });
    assert.throws(() => director.sendChat(state, { threadId: 'dm:kit', text }), { code: 'empty_message' });
    assert.deepEqual(state, before, 'not even an empty DM thread is left behind');
  });
}

test('free text: a thread that does not exist, the pet, the player and strangers are refused', () => {
  const director = makeDirector();
  const state = director.newGame({ playerId: 'remy', seed: 1 });
  const before = clone(state);
  for (const threadId of ['nope', 'dm:biscuit', 'dm:remy', 'dm:nobody', 'event:run1', 'plan:party1', undefined, null, 7]) {
    assert.throws(() => director.sendChat(state, { threadId, text: 'hello' }), { code: 'unknown_thread' }, String(threadId));
  }
  assert.throws(() => director.sendChat(state), { code: 'unknown_thread' });
  assert.deepEqual(state, before);
});

test('free text: a DM always gets exactly one answer, from the other person, whatever was said', () => {
  const director = makeDirector();
  const texts = ['you up?', 'love you', 'i hate everything', 'lets go', 'ok', '.'];
  for (let seed = 1; seed <= 40; seed++) {
    const state = director.newGame({ playerId: 'remy', seed });
    const to = HUMANS.filter((id) => id !== 'remy')[seed % 13];
    const text = texts[seed % texts.length];
    const out = director.sendChat(state, { threadId: `dm:${to}`, text });
    const chats = ofType(out, 'chat');
    assert.equal(chats.length, 2, `seed ${seed}: the player's line and one answer`);
    assert.deepEqual([chats[0].threadId, chats[0].message.from, chats[0].message.text], [`dm:${to}`, 'remy', text]);
    assert.equal(chats[1].threadId, `dm:${to}`);
    assert.equal(chats[1].message.from, to);
    const table = lines.freeText[readFreeText(director.engine, text)];
    assert.ok(styledAll(director, state, to, table, { roles: {} }).includes(chats[1].message.text), `seed ${seed}: "${chats[1].message.text}"`);
    assert.equal(state.threads[`dm:${to}`].unread, 1);
  }
});

test('free text: writing to someone opens the DM with them', () => {
  const director = makeDirector();
  const state = director.newGame({ playerId: 'remy', seed: 1 });
  assert.equal('dm:kit' in state.threads, false);
  director.sendChat(state, { threadId: 'dm:kit', text: 'yo' });
  const thread = state.threads['dm:kit'];
  assert.deepEqual([thread.kind, thread.name, thread.members], ['dm', 'Kit', ['remy', 'kit']]);
  assert.equal(thread.messages.length, 2);
});

test('free text: in a group nobody, one or two people answer, never the player, never the same person twice', () => {
  const director = makeDirector();
  const counts = [0, 0, 0];
  for (let seed = 1; seed <= 400; seed++) {
    const state = director.newGame({ playerId: 'remy', seed });
    const chats = ofType(director.sendChat(state, { threadId: 'crew', text: 'anyone alive' }), 'chat');
    const answers = chats.slice(1).map((chat) => chat.message);
    assert.ok(answers.length <= 2);
    counts[answers.length] += 1;
    const from = answers.map((message) => message.from);
    assert.equal(new Set(from).size, from.length, 'two different people');
    for (const id of from) {
      assert.notEqual(id, 'remy');
      assert.ok(state.threads.crew.members.includes(id), `${id} is in the thread`);
    }
    if (answers.length === 2) {
      const [first, second] = answers;
      const same = styledAll(director, state, first.from, lines.freeText.other).findIndex((text) => text === first.text)
        === styledAll(director, state, second.from, lines.freeText.other).findIndex((text) => text === second.text);
      assert.equal(same, false, `seed ${seed}: two people, two different lines`);
    }
    assert.equal(chats.every((chat) => chat.threadId === 'crew'), true);
  }
  // Roughly 15% nobody, 45% one, 40% two.
  assert.ok(counts[0] > 30 && counts[0] < 95, `nobody answered ${counts[0]} of 400 times`);
  assert.ok(counts[1] > 135 && counts[1] < 225, `one answered ${counts[1]} of 400 times`);
  assert.ok(counts[2] > 115 && counts[2] < 205, `two answered ${counts[2]} of 400 times`);
});

test('free text: the talkative ones answer most', () => {
  const director = makeDirector();
  const tally = {};
  for (let seed = 1; seed <= 400; seed++) {
    const state = director.newGame({ playerId: 'juno', seed });
    for (const chat of ofType(director.sendChat(state, { threadId: 'house', text: 'anyone alive' }), 'chat').slice(1)) {
      tally[chat.message.from] = (tally[chat.message.from] ?? 0) + 1;
    }
  }
  // Remy is chatty 85 in the seed; everyone else's is rolled 25-85 per save.
  assert.deepEqual(Object.keys(tally).sort(), ['olive', 'pax', 'remy', 'theo']);
  for (const id of ['olive', 'pax', 'theo']) assert.ok(tally.remy > tally[id] * 1.15, `remy ${tally.remy} vs ${id} ${tally[id]}`);
});

test('free text: the answer comes from the table for what the text reads as', () => {
  const director = makeDirector();
  const cases = [['who is driving?', 'question'], ['love you all', 'positive'], ['this sucks', 'negative'], ['shots tonight', 'hype'], ['ok', 'other']];
  for (const [text, mood] of cases) {
    assert.equal(readFreeText(director.engine, text), mood);
    const state = director.newGame({ playerId: 'remy', seed: 11 });
    const answer = ofType(director.sendChat(state, { threadId: 'dm:theo', text }), 'chat')[1].message.text;
    const ctx = { roles: {} };
    assert.ok(styledAll(director, state, 'theo', lines.freeText[mood], ctx).includes(answer), `${text} → ${answer}`);
    const others = Object.keys(lines.freeText).filter((key) => key !== mood).flatMap((key) => styledAll(director, state, 'theo', lines.freeText[key], ctx));
    assert.equal(others.includes(answer), false, `${text} was not read as ${mood}`);
  }
});

const READS = [
  ['who is in?', 'question'],
  ['love this? no', 'question'],
  ['i hate this ???', 'question'],
  ['love you guys', 'positive'],
  ['THANKS', 'positive'],
  ['you are the best', 'positive'],
  ['🫶', 'positive'],
  ['i hate mondays', 'negative'],
  ['so over it', 'negative'],
  ['this sucks 🙄', 'negative'],
  ['fuck this', 'negative'],
  ['lets go', 'hype'],
  ['Let’s go', 'hype'],
  ["LET'S GO", 'hype'],
  ['pregame at mine', 'hype'],
  ['🔥🔥', 'hype'],
  ['fuck yeah', 'hype'],
  ['glove', 'other'],
  ['overall fine', 'other'],
  ['whatever', 'other'],
  ['', 'other'],
  // The most hits wins, and a phrase counts double.
  ['love the party, shots, lets go', 'hype'],
  ['i hate that i love you, thanks', 'positive'],
  ['hate this party', 'negative'],
];

for (const [text, mood] of READS) {
  test(`reading free text: ${JSON.stringify(text)} is ${mood}`, () => {
    assert.equal(readFreeText(makeDirector().engine, text), mood);
  });
}

test('reading free text: content with no keyword lists reads everything but a question as other', () => {
  const director = makeDirector({ edit: (content) => { delete content.reactions.freeTextKeywords; } });
  assert.equal(readFreeText(director.engine, 'love you'), 'other');
  assert.equal(readFreeText(director.engine, 'love you?'), 'question');
});

test('free text: nobody types their own name, and "ask {host}" is never said by the host', () => {
  const director = makeDirector();
  for (let seed = 1; seed <= 60; seed++) {
    const state = director.newGame({ playerId: 'remy', seed });
    const answer = ofType(director.sendChat(state, { threadId: 'dm:olive', text: 'where is the key?' }), 'chat')[1].message.text;
    assert.equal(/olive/i.test(answer), false, answer);
    assert.equal(/[{}]/.test(answer), false, answer);
  }
});

test('free text: in tonight\'s thread only the people still there answer', () => {
  const director = makeDirector();
  for (let seed = 1; seed <= 40; seed++) {
    const state = hostedNight(director, { seed, present: ['remy', 'olive', 'pax', 'theo'] });
    inRun(director, state, (run) => {
      leaveScenario(run, 'pax');
      leaveScenario(run, 'theo');
    });
    const threadId = state.scenario.threadId;
    assert.ok(state.threads[threadId].members.includes('pax'), 'still a member of the thread');
    const answers = ofType(director.sendChat(state, { threadId, text: 'where did everyone go' }), 'chat').slice(1);
    assert.ok(answers.length <= 1);
    for (const chat of answers) assert.equal(chat.message.from, 'olive');
  }
});

test('free text: talking moves nothing but the thread', () => {
  const director = makeDirector();
  const state = hostedNight(director);
  const before = clone(state);
  director.sendChat(state, { threadId: 'house', text: 'i hate all of you' });
  director.sendChat(state, { threadId: 'dm:olive', text: 'love you' });
  director.sendChat(state, { threadId: state.scenario.threadId, text: 'SHOTS' });
  for (const key of ['world', 'pairs', 'chars', 'rumors', 'memories', 'feed', 'moments', 'scenario', 'party', 'clock', 'playerTones']) {
    assert.deepEqual(state[key], before[key], key);
  }
});

test('free text: the writer seam sees each answer as chat, with who is speaking and where', () => {
  const seen = [];
  const director = makeDirector({ rewrite: (kind, text, context) => { seen.push({ kind, text, context }); return text; } });
  const state = director.newGame({ playerId: 'remy', seed: 1 });
  seen.length = 0;
  const out = director.sendChat(state, { threadId: 'dm:theo', text: 'yo' });
  assert.equal(seen.length, 1, 'the player\'s own words are not rewritten');
  assert.equal(seen[0].kind, 'chat');
  assert.equal(seen[0].context.from, 'theo');
  assert.equal(seen[0].context.threadId, 'dm:theo');
  assert.equal(seen[0].text, ofType(out, 'chat')[1].message.text);
});

// --- reading ---------------------------------------------------------------------------------------

test('markRead: clears a thread\'s unread count and returns no outputs', () => {
  const { director, state, threadId } = askedAtThePub();
  assert.equal(state.threads[threadId].unread, 1);
  const before = clone(state);
  const out = director.markRead(state, threadId);
  assert.deepEqual(out, []);
  assert.equal(state.threads[threadId].unread, 0);
  before.threads[threadId].unread = 0;
  assert.deepEqual(state, before, 'and nothing else changed');
  assert.deepEqual(director.markRead(state, threadId), [], 'reading twice is fine');
});

test('markRead: "feed" marks every feed item seen', () => {
  const director = makeDirector();
  const state = hostedNight(director);
  play(director, state, 'hp_aux_war');
  assert.ok(state.feed.length > 0 && state.feed.every((item) => item.seen === false));
  director.markRead(state, 'feed');
  assert.ok(state.feed.every((item) => item.seen === true));
  assert.ok(director.view(state).feed.stories.every((item) => item.seen === true));
});

test('markRead: a thread that does not exist is refused, and a DM is not opened by reading it', () => {
  const director = makeDirector();
  const state = director.newGame({ playerId: 'remy', seed: 1 });
  const before = clone(state);
  for (const threadId of ['nope', 'dm:kit', undefined]) assert.throws(() => director.markRead(state, threadId), { code: 'unknown_thread' });
  assert.deepEqual(state, before);
});

// --- determinism -----------------------------------------------------------------------------------

function chatScript(director, state, viaJson) {
  const outputs = [];
  let save = state;
  const step = (work) => {
    if (viaJson) save = JSON.parse(JSON.stringify(save));
    outputs.push(work(save));
  };
  step((s) => director.startScenario(s, 'pub_night', { present: ['remy', 'juno', 'theo', 'dex', 'milo', 'nico'] }));
  step((s) => play(director, s, 'pn_dm'));
  step((s) => director.sendChat(s, { threadId: Object.keys(s.threads).find((id) => id.startsWith('dm:')), replyId: 'stay' }));
  step((s) => director.sendChat(s, { threadId: 'crew', text: 'who is still out' }));
  step((s) => director.sendChat(s, { threadId: s.scenario.threadId, text: 'shots' }));
  step((s) => inRun(director, s, (run) => {
    const rumor = addRumor(run, { text: 'Dex and Milo skipped out on the tab', about: ['dex', 'milo'], valence: -0.4, juicy: 2, witnesses: ['juno'] });
    hearRumor(run, rumor, 'juno', 'remy');
  }).out);
  step((s) => director.sendChat(s, { threadId: 'dm:juno', replyId: 'pass_it_on' }));
  step((s) => director.sendChat(s, { threadId: 'dm:kit', text: 'you coming out?' }));
  step((s) => director.markRead(s, 'crew'));
  return { outputs, save };
}

test('chat: the same seed and the same messages give the same conversation', () => {
  const director = makeDirector();
  const one = chatScript(director, director.newGame({ playerId: 'remy', seed: 21 }), false);
  const two = chatScript(director, director.newGame({ playerId: 'remy', seed: 21 }), false);
  assert.deepEqual(two.outputs, one.outputs);
  assert.deepEqual(two.save, one.save);
  const other = chatScript(director, director.newGame({ playerId: 'remy', seed: 22 }), false);
  assert.notDeepEqual(other.outputs, one.outputs);
});

test('chat: a save sent through JSON between every call behaves the same', () => {
  const director = makeDirector();
  const plain = chatScript(director, director.newGame({ playerId: 'remy', seed: 21 }), false);
  const json = chatScript(director, director.newGame({ playerId: 'remy', seed: 21 }), true);
  assert.deepEqual(json.outputs, plain.outputs);
  assert.deepEqual(json.save, plain.save);
});
