import test from 'node:test';
import assert from 'node:assert/strict';
import { hash32, mulberry32, DirectorError } from '../director-core.mjs';
import { makeDirector, playNight, textsOf, clone } from './fixtures.mjs';

// A fixed script of calls: two nights with days between them. Returns every output.
function playScript(director, state) {
  const out = [];
  out.push(...director.startScenario(state, 'house_party'));
  out.push(...playNight(director, state));
  out.push(...director.passTime(state), ...director.nextDay(state));
  out.push(...director.startScenario(state, 'pub_night'));
  out.push(...playNight(director, state, (choice) => choice.options.at(-1).id));
  out.push(...director.nextDay(state));
  return out;
}

test('hash32 is stable, order-sensitive and unsigned', () => {
  assert.equal(hash32(1, 'a', 'b'), hash32(1, 'a', 'b'));
  assert.notEqual(hash32(1, 'a', 'b'), hash32(1, 'b', 'a'));
  assert.notEqual(hash32(1, 'ab'), hash32(1, 'a', 'b'));
  for (const h of [hash32(0), hash32('x', 2), hash32()]) assert.ok(Number.isInteger(h) && h >= 0 && h <= 0xffffffff);
});

test('mulberry32 gives the reference sequence and floats in [0, 1)', () => {
  let s = 1;
  const seen = [];
  for (let i = 0; i < 1000; i++) {
    const [next, value] = mulberry32(s);
    assert.ok(value >= 0 && value < 1);
    assert.ok(Number.isInteger(next) && next >= 0 && next <= 0xffffffff);
    seen.push(value);
    s = next;
  }
  assert.equal(new Set(seen).size, 1000);
  // First value of the well-known mulberry32 for seed 1.
  assert.equal(mulberry32(1)[1], 0.6270739405881613);
});

test('same seed and same calls give deep-equal outputs and state', () => {
  const director = makeDirector();
  const a = director.newGame({ playerId: 'remy', seed: 42 });
  const b = director.newGame({ playerId: 'remy', seed: 42 });
  assert.deepEqual(a, b);
  const outA = playScript(director, a);
  const outB = playScript(director, b);
  assert.ok(outA.length > 20);
  assert.deepEqual(outA, outB);
  assert.deepEqual(a, b);
});

test('two directors built from the same content agree', () => {
  const a = makeDirector();
  const b = makeDirector();
  const sa = a.newGame({ playerId: 'juno', seed: 9 });
  const sb = b.newGame({ playerId: 'juno', seed: 9 });
  assert.deepEqual(playScript(a, sa), playScript(b, sb));
  assert.deepEqual(sa, sb);
});

test('different seeds differ', () => {
  const director = makeDirector();
  const a = director.newGame({ playerId: 'remy', seed: 1 });
  const b = director.newGame({ playerId: 'remy', seed: 2 });
  assert.notDeepEqual(a.chars, b.chars);
  assert.notDeepEqual(playScript(director, a), playScript(director, b));
});

test('a string seed works and is stable', () => {
  const director = makeDirector();
  const a = director.newGame({ playerId: 'remy', seed: 'movie night' });
  const b = director.newGame({ playerId: 'remy', seed: 'movie night' });
  assert.deepEqual(a, b);
  assert.ok(Number.isInteger(a.seed) && Number.isInteger(a.rng));
});

test('state is plain JSON: a round trip mid-scenario continues identically', () => {
  const director = makeDirector();
  const live = director.newGame({ playerId: 'theo', seed: 77 });
  director.startScenario(live, 'house_party');
  director.advance(live);
  director.advance(live);
  director.advance(live);
  assert.ok(live.scenario, 'still mid-night');
  const copy = clone(live);
  assert.deepEqual(copy, live);
  const restOfLive = [...playNight(director, live), ...director.nextDay(live)];
  const restOfCopy = [...playNight(director, copy), ...director.nextDay(copy)];
  assert.deepEqual(restOfCopy, restOfLive);
  assert.deepEqual(copy, live);
  assert.deepEqual(clone(live), live);
});

test('a round trip between every call of a long script changes nothing', () => {
  const director = makeDirector();
  let state = director.newGame({ playerId: 'pax', seed: 5 });
  const straight = director.newGame({ playerId: 'pax', seed: 5 });
  const steps = [
    (s) => director.startScenario(s, 'house_party'),
    ...Array.from({ length: 12 }, () => (s) => (s.scenario ? (s.scenario.choice ? director.choose(s, s.scenario.choice.options[0].id) : director.advance(s)) : director.passTime(s))),
    (s) => director.nextDay(s),
    (s) => director.jumpTo(s, '2025-09-01'),
  ];
  for (const step of steps) {
    const a = step(state);
    const b = step(straight);
    assert.deepEqual(a, b);
    state = clone(state);
  }
  assert.deepEqual(state, straight);
});

test('a whole term of nights: every output is rendered and the save stays JSON', () => {
  const director = makeDirector();
  const issues = [];
  const watched = makeDirector({ onIssue: (issue) => issues.push(issue) });
  for (const [d, player] of [[director, 'olive'], [watched, 'remy']]) {
    const state = d.newGame({ playerId: player, seed: 2025 });
    const out = [];
    for (let day = 0; day < 60; day++) {
      const offers = d.tonight(state);
      if (offers.length) {
        out.push(...d.startScenario(state, offers[day % offers.length].scenarioId));
        out.push(...playNight(d, state, (choice) => choice.options[day % choice.options.length].id));
        assert.equal(state.scenario, null);
      }
      out.push(...d.nextDay(state));
    }
    assert.ok(out.length > 500);
    for (const text of textsOf(out)) assert.ok(!/[{}]/.test(text), `unrendered text: ${text}`);
    for (const text of textsOf(state.threads)) assert.ok(!/[{}]/.test(text), `unrendered text in a thread: ${text}`);
    assert.deepEqual(clone(state), state);
    assert.ok(state.log.length <= 300);
    for (const stat of Object.values(state.world)) assert.ok(stat >= 0 && stat <= 100);
    for (const pair of Object.values(state.pairs)) assert.ok(pair.trust >= 0 && pair.trust <= 100);
  }
  assert.deepEqual(issues, [], 'the fixtures render without a single issue');
});

test('DirectorError carries a code', () => {
  const error = new DirectorError('no_choice', 'nothing to choose');
  assert.ok(error instanceof Error);
  assert.equal(error.name, 'DirectorError');
  assert.equal(error.code, 'no_choice');
  assert.equal(error.message, 'nothing to choose');
});
