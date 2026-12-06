import test from 'node:test';
import assert from 'node:assert/strict';
import { renderText, renderChat, styleChat, scrub, addMemory, hostId } from '../director-core.mjs';
import { makeDirector, soloDirector, inRun, play, ofType, textsOf, playNight, nightOnly } from './fixtures.mjs';

const director = makeDirector();
const fresh = (playerId = 'remy', seed = 5) => director.newGame({ playerId, seed });
const render = (state, template, ctx = {}) => inRun(director, state, (run) => renderText(run, template, ctx)).result;

test('role slots: name, possessive and the disambiguated label', () => {
  const state = fresh();
  const ctx = { roles: { a: 'ivy', b: 'sam_dex', c: 'sam_home' } };
  assert.equal(render(state, '{a} took {b\'s} seat.', ctx), "Ivy took Sam's seat.");
  assert.equal(render(state, '{b.full} and {c.full} are not the same {b}.', ctx), "Sam (Dex's crew) and Sam (home crew) are not the same Sam.");
  assert.equal(render(state, '{a.full}', ctx), 'Ivy', 'no label, so the first name');
  assert.equal(render(state, '{ a }', ctx), 'Ivy', 'spaces inside the braces are fine');
});

test('place and people slots: venue, spot, host, owner, bridge, pet, pet.kind, player', () => {
  const state = fresh('remy');
  const ctx = { roles: {}, venueId: 'pub' };
  assert.equal(render(state, 'At {venue}.', ctx), 'At the corner pub.');
  assert.equal(render(state, 'At {venue}.'), 'At the house.', 'home when nothing else is said');
  assert.ok(['bar', 'patio', 'back booth'].includes(render(state, '{spot}', { roles: {}, venueId: 'pub' })));
  assert.equal(render(state, '{host}, {owner}, {bridge}, {pet}, {pet.kind}, {player}'), 'Olive, Olive, Dex, Biscuit, Corgi, Remy');
  assert.equal(render(state, "{owner's} house, {pet's} bowl, {bridge.full}"), "Olive's house, Biscuit's bowl, Dex");
});

test('every {spot} in one beat is the same place', () => {
  const state = fresh();
  for (let i = 0; i < 10; i++) {
    const [first, second] = render(state, '{spot}|{spot}', { roles: {}, venueId: 'home' }).split('|');
    assert.equal(first, second);
  }
});

test('the host is the owner, or the owner\'s partner when the player is the owner', () => {
  assert.equal(render(fresh('remy'), '{host}'), 'Olive');
  assert.equal(render(fresh('olive'), '{host}'), 'Pax');
  assert.equal(render(fresh('pax'), '{host}'), 'Olive');
  const single = makeDirector({ edit: (content, cast) => { for (const c of cast.characters) c.relationshipLinks = []; } });
  const state = single.newGame({ playerId: 'olive', seed: 1 });
  assert.equal(inRun(single, state, (run) => hostId(run)).result, null, 'nobody else can speak for the house');
});

test('{memory} is bound by recall, and no memory means no beat', () => {
  const beats = [{
    id: 't_recall', roles: { a: {}, b: {} }, recall: { role: 'a', tags: ['embarrassing'], minAgeDays: 2 },
    narration: ['{b} reminds everyone that {memory}.'],
  }];
  const d = soloDirector(beats);
  const state = d.newGame({ playerId: 'remy', seed: 3 });
  d.startScenario(state, 'test_night');
  assert.equal(play(d, state, 't_recall'), null, 'nothing to recall yet');
  inRun(d, state, (run) => {
    addMemory(run, { text: 'Ivy fell in the pool', who: ['ivy'], tags: ['embarrassing'], weight: 2 });
    addMemory(run, { text: 'Theo won at darts', who: ['theo'], tags: ['proud'], weight: 2 });
  });
  assert.equal(play(d, state, 't_recall'), null, 'the memory is too fresh for minAgeDays');
  state.memories[0].day = -3;
  state.memories[1].day = -3;
  assert.equal(play(d, state, 't_recall'), null, 'Ivy is not at the party, and the other memory has the wrong tag');
  const present = [...state.scenario.present, 'ivy'];
  state.scenario.present = present;
  const out = play(d, state, 't_recall', { a: 'ivy' });
  assert.match(ofType(out, 'narration')[0].text, /^\w+ reminds everyone that Ivy fell in the pool\.$/);
});

test('a beat that names {host}, {owner} or {bridge} is skipped when that person is the player', () => {
  const beats = [
    { id: 't_host', narration: ['{host} is watching the door.'], max: 9 },
    { id: 't_owner', narration: ['{owner} hides the good glasses.'], max: 9 },
    { id: 't_bridge', narration: ['{bridge} knows everyone here.'], max: 9 },
    { id: 't_plain', narration: ['Somebody turns the music up.'], max: 9 },
  ];
  const d = soloDirector(beats, { phases: [{ id: 'main', label: 'Main', beats: [30, 30] }], cast: { base: 'everyone', size: [14, 14], crossGroup: 1 } }, { edit: (content, cast) => { cast.playerSelection.eligible = 'all_humans'; } });
  const seen = (playerId) => {
    const state = d.newGame({ playerId, seed: 8 });
    d.startScenario(state, 'test_night');
    return new Set(ofType(nightOnly(playNight(d, state)), 'narration').map((o) => o.beatId));
  };
  assert.deepEqual([...seen('remy')].sort(), ['t_bridge', 't_host', 't_owner', 't_plain']);
  const asOwner = seen('olive');
  assert.ok(asOwner.has('t_host') && asOwner.has('t_bridge') && !asOwner.has('t_owner'), 'the owner still has a host: their partner');
  const asBridge = seen('dex');
  assert.ok(asBridge.has('t_owner') && !asBridge.has('t_bridge'));
});

test('the same skip applies to roles and effects that name the owner or the bridge', () => {
  const beats = [
    { id: 't_role', roles: { o: { who: 'owner' } }, narration: ['{o} checks the thermostat.'], max: 9 },
    { id: 't_effect', roles: { a: {} }, narration: ['{a} breaks a lamp.'], effects: [{ op: 'pair', a: 'owner', b: 'a', tension: 5 }], max: 9 },
    { id: 't_sender', chat: [{ thread: 'house', from: 'owner', text: 'who broke the lamp' }], max: 9 },
    { id: 't_plain', narration: ['The lamp was ugly anyway.'], max: 9 },
  ];
  const d = soloDirector(beats, { phases: [{ id: 'main', label: 'Main', beats: [30, 30] }] });
  const state = d.newGame({ playerId: 'olive', seed: 8 });
  d.startScenario(state, 'test_night');
  const out = nightOnly(playNight(d, state));
  assert.deepEqual([...new Set(ofType(out, 'narration').map((o) => o.beatId))], ['t_plain']);
  assert.deepEqual(ofType(out, 'chat').filter((o) => !o.message.system), []);
});

test('text styles are applied to chat by the sender', () => {
  const state = fresh();
  const style = (name, text, from = 'ivy') => {
    state.chars[from].textStyle = name;
    return inRun(director, state, (run) => styleChat(run, text, from)).result;
  };
  assert.equal(style('lower', 'who touched the aux, Ivy'), 'who touched the aux, ivy');
  assert.equal(style('proper', 'who touched the aux. i am serious'), 'Who touched the aux. I am serious.');
  assert.equal(style('proper', "i'm out. is anyone coming?"), "I'm out. Is anyone coming?");
  assert.equal(style('caps', 'who touched the aux'), 'WHO TOUCHED THE AUX');
  assert.equal(style('dry', 'cool'), 'cool.');
  assert.equal(style('dry', 'cool?'), 'cool?');
  assert.match(style('emoji', 'cool'), /^cool \p{Extended_Pictographic}/u);
  assert.match(style('stretch', 'who touched the aux'), /^who touched the aux{3,5}$/);
  assert.match(style('stretch', 'are you coming?'), /^are you coming{3,5}\?$/);
  assert.equal(style('stretch', 'cool'), style('stretch', 'cool'), 'the same line is always styled the same way');
});

test('chat from a beat comes out in the sender\'s style; narration and labels do not', () => {
  const beats = [{
    id: 't_style', roles: { a: { where: { tag: 'gamer' } } },
    narration: ['{a} is yelling at the television.'],
    chat: [{ thread: 'event', from: 'a', text: 'one more game then i am done', replies: [{ id: 'sure', label: 'sure you are', tone: 'deflect' }] }],
  }];
  const d = soloDirector(beats);
  const state = d.newGame({ playerId: 'juno', seed: 2 });
  d.startScenario(state, 'test_night');
  const out = play(d, state, 't_style');
  assert.equal(ofType(out, 'narration')[0].text, 'Remy is yelling at the television.');
  const { message } = ofType(out, 'chat')[0];
  assert.equal(message.text, 'ONE MORE GAME THEN I AM DONE', 'Remy types in caps');
  assert.deepEqual(message.replies, [{ id: 'sure', label: 'sure you are', tone: 'deflect' }]);
});

test('the rewrite seam sees every rendered line with its kind', () => {
  const calls = [];
  const beats = [{
    id: 't_all', roles: { a: { where: { tag: 'gamer' } } },
    narration: ['{a} is yelling at the television.'],
    chat: [{ thread: 'event', from: 'a', text: 'one more game' }],
    feed: [{ from: 'a', kind: 'story', caption: 'ranked at 3am' }],
  }];
  const d = soloDirector(beats, {}, { rewrite: (kind, text, context) => { calls.push({ kind, text, context }); return kind === 'narration' ? `${text} {again}` : text.toUpperCase(); } });
  const state = d.newGame({ playerId: 'juno', seed: 2 });
  d.startScenario(state, 'test_night');
  calls.length = 0;
  const out = play(d, state, 't_all');
  assert.deepEqual(calls.map((c) => c.kind), ['narration', 'chat', 'feed']);
  assert.equal(calls[0].text, 'Remy is yelling at the television.');
  assert.equal(calls[0].context.beatId, 't_all');
  assert.equal(calls[1].context.from, 'remy');
  assert.equal(ofType(out, 'narration')[0].text, 'Remy is yelling at the television. again', 'braces from a rewrite are scrubbed too');
  assert.equal(ofType(out, 'feed')[0].item.caption, 'RANKED AT 3AM');
});

test('a rewrite that returns nothing useful is ignored', () => {
  for (const bad of [() => undefined, () => 42, () => '', () => '   ', () => '{}']) {
    const d = soloDirector([{ id: 't_line', narration: ['The music cuts out.'] }], {}, { rewrite: bad });
    const state = d.newGame({ playerId: 'juno', seed: 2 });
    d.startScenario(state, 'test_night');
    assert.equal(ofType(play(d, state, 't_line'), 'narration')[0].text, 'The music cuts out.');
  }
});

test('no brace survives, whatever the template', () => {
  const issues = [];
  const d = makeDirector({ onIssue: (issue) => issues.push(issue) });
  const state = d.newGame({ playerId: 'remy', seed: 1 });
  const out = inRun(d, state, (run) => [
    renderText(run, '{nobody} walks in with {a} and {memory}.', { roles: {} }),
    renderText(run, 'A stray { and a stray } and {{a}}.', { roles: { a: 'ivy' } }),
    renderText(run, '{a.nope} {venue.name} {}', { roles: { a: 'ivy' } }),
    renderChat(run, '{rumor} {date}', { roles: {} }, 'ivy'),
    scrub('{a}'),
  ]).result;
  for (const text of out) assert.ok(!/[{}]/.test(text), text);
  assert.equal(out[0], 'walks in with and .');
  assert.ok(issues.some((issue) => issue.kind === 'unresolved_slot' && issue.slot === 'nobody'));
});

test('lines render their extra slots', () => {
  const state = fresh();
  const text = render(state, 'ok do not repeat this but {rumor}, ask {a} on {date}', { roles: { a: 'kit' }, extra: { rumor: 'Ivy lost the keys', date: 'Friday' } });
  assert.equal(text, 'ok do not repeat this but Ivy lost the keys, ask Kit on Friday');
});

test('a full night of fixtures renders completely', () => {
  const state = fresh('pax', 12);
  const out = [...director.startScenario(state, 'house_party'), ...playNight(director, state)];
  for (const text of textsOf(out)) assert.ok(!/[{}]/.test(text), text);
});
