import test from 'node:test';
import assert from 'node:assert/strict';
import {
  changePair, setStatus, readPair, touchPair, sweepAll, dailyDrift, baselinePair, canRomance, partnerOf, disposition, applyEffects,
} from '../director-core.mjs';
import { makeDirector, inRun, ofType, clone } from './fixtures.mjs';

const director = makeDirector();
const fresh = (playerId = 'remy', seed = 21) => director.newGame({ playerId, seed });
const act = (state, work) => inRun(director, state, work);
const pair = (state, a, b) => act(state, (run) => readPair(run, a, b)).result;
// Writes raw values into a pair, creating it from its baseline first.
function setPair(state, a, b, values) {
  act(state, (run) => Object.assign(touchPair(run, a, b), values));
}
const status = (state, a, b) => pair(state, a, b).status;

test('pair effects: trust and tension are shared, attraction is one-way', () => {
  const state = fresh();
  const before = clone(pair(state, 'ivy', 'nico'));
  act(state, (run) => changePair(run, 'ivy', 'nico', { trust: 5, tension: 7, attraction: 4, attractionBack: -3 }));
  const after = state.pairs['ivy|nico'];
  assert.equal(after.trust, before.trust + 5);
  assert.equal(after.tension, before.tension + 7);
  assert.equal(after.attr.ivy, before.attr.ivy + 4);
  assert.equal(after.attr.nico, before.attr.nico - 3);
  assert.deepEqual(pair(state, 'nico', 'ivy'), after, 'one record whichever way it is asked for');
});

test('pair deltas are clamped to 15 per effect and stats stay 0-100', () => {
  const state = fresh();
  const before = clone(pair(state, 'ivy', 'nico'));
  act(state, (run) => changePair(run, 'ivy', 'nico', { trust: 90, tension: 90 }));
  assert.equal(state.pairs['ivy|nico'].trust, before.trust + 15);
  assert.equal(state.pairs['ivy|nico'].tension, before.tension + 15);
  for (let i = 0; i < 12; i++) act(state, (run) => changePair(run, 'ivy', 'nico', { trust: 15, tension: -15, attraction: 15 }));
  assert.deepEqual([state.pairs['ivy|nico'].trust, state.pairs['ivy|nico'].tension, state.pairs['ivy|nico'].attr.ivy], [100, 0, 100]);
  for (let i = 0; i < 12; i++) act(state, (run) => changePair(run, 'ivy', 'nico', { trust: -15, attraction: -15 }));
  assert.deepEqual([state.pairs['ivy|nico'].trust, state.pairs['ivy|nico'].attr.ivy], [0, 0]);
});

test('status machine: none to crush at attraction 60, back to none when both fall under 40', () => {
  const state = fresh();
  setPair(state, 'ivy', 'nico', { attr: { ivy: 50, nico: 20 } });
  let { out } = act(state, (run) => changePair(run, 'ivy', 'nico', { attraction: 9 }));
  assert.equal(status(state, 'ivy', 'nico'), 'none');
  assert.deepEqual(ofType(out, 'status'), []);
  ({ out } = act(state, (run) => changePair(run, 'ivy', 'nico', { attraction: 1 })));
  assert.deepEqual(ofType(out, 'status'), [{ type: 'status', a: 'ivy', b: 'nico', from: 'none', to: 'crush' }]);
  assert.equal(state.pairs['ivy|nico'].since, state.clock.day);
  act(state, (run) => changePair(run, 'ivy', 'nico', { attraction: -15 }));
  assert.equal(status(state, 'ivy', 'nico'), 'crush', 'still above 40');
  ({ out } = act(state, (run) => changePair(run, 'ivy', 'nico', { attraction: -15 })));
  assert.deepEqual(ofType(out, 'status'), [{ type: 'status', a: 'ivy', b: 'nico', from: 'crush', to: 'none' }]);
});

test('a crush on the player that came from the other side alone is told as theirs', () => {
  const state = fresh();
  setPair(state, 'ivy', 'remy', { attr: { ivy: 55, remy: 20 } });
  const { out } = act(state, (run) => changePair(run, 'ivy', 'remy', { attraction: 10, attractionBack: 10 }));
  assert.deepEqual(ofType(out, 'status'), [{ type: 'status', a: 'ivy', b: 'remy', from: 'none', to: 'crush' }]);
  assert.equal(state.pairs['ivy|remy'].attr.remy, 20, 'the player did not pick this');
  assert.equal(state.memories.at(-1).text, 'Ivy has a thing for you');
  assert.equal(state.log.at(-1).text, 'Ivy has a thing for you');

  const mutual = fresh();
  setPair(mutual, 'ivy', 'remy', { attr: { ivy: 20, remy: 55 } });
  act(mutual, (run) => changePair(run, 'remy', 'ivy', { attraction: 10 }, { byPlayer: true }));
  assert.equal(mutual.pairs['ivy|remy'].status, 'crush');
  assert.equal(mutual.memories.at(-1).text, 'there is a spark between you and Ivy');
});

test('status machine: beef at tension 70, squashed at 35 or less, with a memory', () => {
  const state = fresh();
  setPair(state, 'ivy', 'nico', { tension: 60 });
  let { out } = act(state, (run) => changePair(run, 'ivy', 'nico', { tension: 9 }));
  assert.deepEqual(ofType(out, 'status'), []);
  ({ out } = act(state, (run) => changePair(run, 'ivy', 'nico', { tension: 1 })));
  assert.deepEqual(ofType(out, 'status'), [{ type: 'status', a: 'ivy', b: 'nico', from: 'none', to: 'beef' }]);
  assert.ok(state.memories.some((m) => m.text === 'Ivy and Nico have beef' && m.who.includes('ivy') && m.tags.includes('beef')));
  setPair(state, 'ivy', 'nico', { tension: 40 });
  act(state, (run) => changePair(run, 'ivy', 'nico', { tension: -4 }));
  assert.equal(status(state, 'ivy', 'nico'), 'beef', '36 is not low enough');
  ({ out } = act(state, (run) => changePair(run, 'ivy', 'nico', { tension: -1 })));
  assert.deepEqual(ofType(out, 'status'), [{ type: 'status', a: 'ivy', b: 'nico', from: 'beef', to: 'none' }]);
  assert.ok(state.memories.some((m) => m.text === 'Ivy and Nico squashed it'));
});

test('a crush can turn into beef, and beef outranks a crush', () => {
  const state = fresh();
  setPair(state, 'ivy', 'nico', { attr: { ivy: 70, nico: 10 }, status: 'crush', tension: 69 });
  act(state, (run) => changePair(run, 'ivy', 'nico', { tension: 3 }));
  assert.equal(status(state, 'ivy', 'nico'), 'beef');
});

test('status effect: talking, dating, exes and none, each with an output and a memory', () => {
  const state = fresh();
  const steps = [['talking', 'none', 'Ivy and Nico are talking'], ['dating', 'talking', 'Ivy and Nico started dating'], ['exes', 'dating', 'Ivy and Nico broke up'],
    ['dating', 'exes', 'Ivy and Nico got back together'], ['exes', 'dating', 'Ivy and Nico broke up'], ['none', 'exes', 'Ivy and Nico are cool again']];
  for (const [to, from, memory] of steps) {
    const { result, out } = act(state, (run) => setStatus(run, 'ivy', 'nico', to));
    assert.equal(result, true, `${from} -> ${to}`);
    assert.deepEqual(ofType(out, 'status'), [{ type: 'status', a: 'ivy', b: 'nico', from, to }]);
    assert.equal(state.memories.at(-1).text, memory);
  }
  act(state, (run) => setStatus(run, 'ivy', 'nico', 'talking'));
  const { out } = act(state, (run) => setStatus(run, 'ivy', 'nico', 'none'));
  assert.equal(ofType(out, 'status')[0].from, 'talking');
  assert.equal(state.memories.at(-1).text, 'Ivy and Nico stopped talking');
});

test('status effect: a change that makes no sense is refused quietly', () => {
  const state = fresh();
  const refused = (a, b, to) => {
    const before = clone(state);
    const { result, out } = act(state, (run) => setStatus(run, a, b, to));
    assert.equal(result, false, `${a}/${b} -> ${to}`);
    assert.deepEqual(out, []);
    assert.deepEqual(state, before);
  };
  refused('ivy', 'nico', 'exes');
  refused('ivy', 'nico', 'none');
  refused('ivy', 'nico', 'beef');
  refused('ivy', 'nico', 'crush');
  refused('ivy', 'ivy', 'dating');
  refused('ivy', 'nobody', 'dating');
  act(state, (run) => setStatus(run, 'ivy', 'nico', 'dating'));
  const before = clone(state);
  assert.equal(act(state, (run) => setStatus(run, 'ivy', 'nico', 'dating')).result, false, 'already dating');
  assert.equal(act(state, (run) => setStatus(run, 'ivy', 'nico', 'talking')).result, false);
  assert.equal(act(state, (run) => setStatus(run, 'ivy', 'nico', 'none')).result, false, 'dating ends in exes');
  assert.deepEqual(state, before);
});

test('guard: family never dates, talks or becomes exes, and is never attracted', () => {
  const state = fresh();
  for (const to of ['talking', 'dating', 'exes', 'none']) assert.equal(act(state, (run) => setStatus(run, 'wren', 'lark', to)).result, false);
  act(state, (run) => changePair(run, 'wren', 'lark', { attraction: 15, attractionBack: 15 }));
  assert.deepEqual(state.pairs['lark|wren'].attr, { wren: 0, lark: 0 });
  assert.equal(act(state, (run) => canRomance(run, 'wren', 'lark')).result, false);
  setPair(state, 'wren', 'lark', { attr: { wren: 90, lark: 90 } });
  act(state, (run) => sweepAll(run));
  assert.equal(status(state, 'wren', 'lark'), 'none', 'not even a crush');
});

test('guard: the pet is never part of romance or a status', () => {
  const state = fresh();
  for (const to of ['talking', 'dating', 'exes']) assert.equal(act(state, (run) => setStatus(run, 'biscuit', 'ivy', to)).result, false);
  act(state, (run) => changePair(run, 'ivy', 'biscuit', { trust: 5, tension: 9, attraction: 9, attractionBack: 9 }));
  assert.deepEqual(Object.keys(state.pairs['biscuit|ivy']), ['trust']);
  assert.equal(act(state, (run) => canRomance(run, 'biscuit', 'ivy')).result, false);
});

test('guard: the protected couple cannot be broken up', () => {
  const state = fresh();
  for (const to of ['exes', 'none', 'talking']) {
    const { result, out } = act(state, (run) => setStatus(run, 'olive', 'pax', to));
    assert.equal(result, false);
    assert.deepEqual(out, []);
  }
  assert.equal(status(state, 'olive', 'pax'), 'dating');
});

test('guard: tension in the protected couple is halved and capped at 60', () => {
  const state = fresh();
  setPair(state, 'olive', 'pax', { tension: 10 });
  act(state, (run) => changePair(run, 'olive', 'pax', { tension: 10 }));
  assert.equal(state.pairs['olive|pax'].tension, 15);
  for (let i = 0; i < 20; i++) act(state, (run) => changePair(run, 'olive', 'pax', { tension: 15 }));
  assert.equal(state.pairs['olive|pax'].tension, 60);
  assert.equal(status(state, 'olive', 'pax'), 'dating', 'never beef');
});

test('guard: nobody else becomes attracted to, or starts anything with, a protected person', () => {
  const state = fresh();
  act(state, (run) => changePair(run, 'ivy', 'olive', { attraction: 15, attractionBack: 15 }));
  assert.deepEqual(state.pairs['ivy|olive'].attr, { ivy: 0, olive: 0 });
  for (const to of ['talking', 'dating']) assert.equal(act(state, (run) => setStatus(run, 'ivy', 'pax', to)).result, false);
  assert.equal(act(state, (run) => canRomance(run, 'ivy', 'pax')).result, false);
  assert.equal(act(state, (run) => canRomance(run, 'olive', 'pax')).result, true);
});

test('guard: nobody starts dating or talking while dating a third person', () => {
  const state = fresh();
  act(state, (run) => setStatus(run, 'ivy', 'nico', 'dating'));
  assert.equal(act(state, (run) => partnerOf(run, 'ivy')).result, 'nico');
  for (const to of ['talking', 'dating']) assert.equal(act(state, (run) => setStatus(run, 'ivy', 'milo', to)).result, false);
  assert.equal(act(state, (run) => canRomance(run, 'milo', 'nico')).result, false);
  act(state, (run) => setStatus(run, 'ivy', 'nico', 'exes'));
  assert.equal(act(state, (run) => partnerOf(run, 'ivy')).result, null);
  assert.equal(act(state, (run) => setStatus(run, 'ivy', 'milo', 'talking')).result, true);
  assert.equal(act(state, (run) => setStatus(run, 'ivy', 'kit', 'talking')).result, true, 'talking to two people is allowed');
});

test('guard: noRomance pairs are refused', () => {
  const d = makeDirector({ edit: (content, cast) => { cast.social = { noRomanceIds: ['ivy'], noRomancePairs: [['nico', 'kit']] }; } });
  const state = d.newGame({ playerId: 'remy', seed: 4 });
  const tryStatus = (a, b) => inRun(d, state, (run) => setStatus(run, a, b, 'dating')).result;
  assert.equal(tryStatus('ivy', 'milo'), false);
  assert.equal(tryStatus('kit', 'nico'), false);
  assert.equal(tryStatus('milo', 'nico'), true);
});

test('guard: the player\'s attraction and status only move when the player picked it', () => {
  const state = fresh('remy');
  const before = clone(pair(state, 'remy', 'ivy'));
  act(state, (run) => changePair(run, 'remy', 'ivy', { attraction: 10, attractionBack: 10, trust: 3 }));
  const after = state.pairs['ivy|remy'];
  assert.equal(after.attr.remy, before.attr.remy, 'the player\'s own attraction did not move');
  assert.equal(after.attr.ivy, before.attr.ivy + 10, 'someone else can fall for the player');
  assert.equal(after.trust, before.trust + 3);
  act(state, (run) => changePair(run, 'ivy', 'remy', { attractionBack: 10 }));
  assert.equal(state.pairs['ivy|remy'].attr.remy, before.attr.remy);
  for (const to of ['talking', 'dating']) assert.equal(act(state, (run) => setStatus(run, 'remy', 'ivy', to)).result, false);
  // The same effects, as an option the player picked.
  act(state, (run) => applyEffects(run, [{ op: 'pair', a: 'player', b: 'x', attraction: 10 }, { op: 'status', a: 'player', b: 'x', set: 'talking' }], { roles: { x: 'ivy' }, byPlayer: true }));
  assert.equal(state.pairs['ivy|remy'].attr.remy, before.attr.remy + 10);
  assert.equal(status(state, 'remy', 'ivy'), 'talking');
  // And as plain beat effects: nothing.
  const frozen = clone(state);
  act(state, (run) => applyEffects(run, [{ op: 'pair', a: 'player', b: 'x', attraction: 10 }, { op: 'status', a: 'player', b: 'x', set: 'dating' }], { roles: { x: 'ivy' } }));
  assert.deepEqual(state, frozen);
});

test('status memories say "you" for the player', () => {
  const state = fresh('remy');
  act(state, (run) => setStatus(run, 'ivy', 'remy', 'talking', { byPlayer: true }));
  assert.equal(state.memories.at(-1).text, 'you and Ivy are talking');
  setPair(state, 'remy', 'kit', { tension: 69 });
  act(state, (run) => changePair(run, 'remy', 'kit', { tension: 5 }));
  assert.equal(state.memories.at(-1).text, 'you and Kit have beef');
});

test('disposition is trust minus tension minus 50', () => {
  const state = fresh();
  setPair(state, 'ivy', 'nico', { trust: 70, tension: 5 });
  assert.equal(act(state, (run) => disposition(run, 'ivy', 'nico')).result, 'warm');
  setPair(state, 'ivy', 'nico', { trust: 70, tension: 6 });
  assert.equal(act(state, (run) => disposition(run, 'ivy', 'nico')).result, 'neutral');
  setPair(state, 'ivy', 'nico', { trust: 40, tension: 5 });
  assert.equal(act(state, (run) => disposition(run, 'ivy', 'nico')).result, 'cold');
});

test('daily drift: tension, attraction, trust, the world, and the morning reset', () => {
  const state = fresh('remy', 33);
  const base = (a, b) => baselinePair(director.engine, state.seed, a, b);
  const ivyNico = base('ivy', 'nico');
  setPair(state, 'ivy', 'nico', { tension: 30, trust: ivyNico.trust + 5, attr: { ivy: 50, nico: ivyNico.attr.nico } });
  setPair(state, 'ivy', 'kit', { tension: 80, status: 'beef', trust: base('ivy', 'kit').trust - 5 });
  setPair(state, 'milo', 'kit', { status: 'talking', attr: { milo: 55, kit: 55 } });
  setPair(state, 'remy', 'nico', { attr: { remy: 55, nico: 55 } });
  Object.assign(state.world, { houseHeat: 50, drama: 50, mess: 50 });
  Object.assign(state.chars.ivy, { drunk: 70, energy: 20, mood: 'hyped' });
  Object.assign(state.chars.kit, { drunk: 90, energy: 5, mood: 'wasted' });
  Object.assign(state.chars.milo, { drunk: 10, mood: 'salty' });
  state.cooldowns = { old_beat: 1, later_beat: 9 };
  state.clock.day = 1;
  act(state, (run) => dailyDrift(run));

  assert.equal(state.pairs['ivy|nico'].tension, 27, 'tension -3');
  assert.equal(state.pairs['ivy|nico'].trust, ivyNico.trust + 4, 'trust moves 1 toward its baseline');
  assert.equal(state.pairs['ivy|nico'].attr.ivy, 49, 'attraction -1');
  assert.equal(state.pairs['ivy|nico'].attr.nico, ivyNico.attr.nico, 'never below where it started');
  assert.equal(state.pairs['ivy|kit'].tension, 79, 'beef cools by 1');
  assert.equal(state.pairs['ivy|kit'].trust, base('ivy', 'kit').trust - 4, 'trust rises toward its baseline too');
  assert.deepEqual(state.pairs['kit|milo'].attr, { milo: 55, kit: 55 }, 'no drift while talking');
  assert.equal(state.pairs['olive|pax'].attr.olive, 90, 'no drift while dating');
  assert.equal(state.pairs['nico|remy'].attr.remy, 55, 'the player\'s attraction is never drifted');
  assert.equal(state.pairs['nico|remy'].attr.nico, 54);
  assert.deepEqual([state.world.houseHeat, state.world.drama], [42, 45]);
  assert.equal(state.world.mess, 45, 'a resident with chill under 40 tidies up');
  assert.deepEqual([state.chars.ivy.drunk, state.chars.ivy.energy, state.chars.ivy.mood], [0, 80, 'tired']);
  assert.equal(state.chars.kit.mood, 'tired');
  assert.equal(state.chars.milo.mood, 'chill');
  assert.deepEqual(state.cooldowns, { later_beat: 9 });
});

test('daily drift: mess stays when no resident is uptight, and drift alone squashes beef', () => {
  const relaxed = makeDirector({ edit: (content, cast) => { for (const c of cast.characters) if (c.isResident) c.traits = { ...c.traits, chill: 60 }; } });
  const state = relaxed.newGame({ playerId: 'remy', seed: 3 });
  state.world.mess = 50;
  inRun(relaxed, state, (run) => Object.assign(touchPair(run, 'ivy', 'kit'), { tension: 37, status: 'beef' }));
  let out = relaxed.nextDay(state);
  assert.equal(state.world.mess, 50);
  assert.equal(state.pairs['ivy|kit'].tension, 36);
  assert.deepEqual(ofType(out, 'status'), []);
  out = relaxed.nextDay(state);
  assert.deepEqual(ofType(out, 'status'), [{ type: 'status', a: 'ivy', b: 'kit', from: 'beef', to: 'none' }]);
});

test('sweepAll applies the automatic transitions to every stored pair', () => {
  const state = fresh();
  setPair(state, 'ivy', 'nico', { attr: { ivy: 80, nico: 10 } });
  setPair(state, 'milo', 'kit', { tension: 75 });
  const { out } = act(state, (run) => sweepAll(run));
  assert.deepEqual(ofType(out, 'status').map((o) => [o.a, o.b, o.to]), [['ivy', 'nico', 'crush'], ['kit', 'milo', 'beef']]);
});
