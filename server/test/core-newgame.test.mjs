import test from 'node:test';
import assert from 'node:assert/strict';
import { DirectorError, TRAITS, TEXT_STYLES, MOODS, readPair, baselinePair, pairKey } from '../director-core.mjs';
import { makeDirector, inRun, HUMANS, RESIDENTS, EVERYONE } from './fixtures.mjs';

const director = makeDirector();
const fresh = (seed = 11, playerId = 'remy') => director.newGame({ playerId, seed });
const pairOf = (state, a, b) => inRun(director, state, (run) => readPair(run, a, b)).result;

test('a new save has the documented shape', () => {
  const state = fresh();
  assert.equal(state.version, 1);
  assert.equal(state.playerId, 'remy');
  assert.deepEqual(state.clock, { day: 0, minutes: 600 });
  assert.deepEqual(Object.keys(state.world).sort(), ['campusRep', 'drama', 'houseHeat', 'mess', 'partyEnergy']);
  assert.equal(state.world.partyEnergy, 0);
  assert.deepEqual(Object.keys(state.chars), EVERYONE);
  for (const key of ['memories', 'rumors', 'feed', 'moments', 'offers', 'log']) assert.deepEqual(state[key], []);
  assert.deepEqual(Object.keys(state), [
    'version', 'seed', 'rng', 'seq', 'playerId', 'clock', 'world', 'chars', 'pairs', 'memories', 'rumors', 'threads', 'feed', 'moments',
    'scenario', 'party', 'offers', 'cooldowns', 'playerTones', 'lastNight', 'log',
  ]);
  for (const key of ['cooldowns', 'playerTones']) assert.deepEqual(state[key], {});
  for (const key of ['scenario', 'party', 'lastNight']) assert.equal(state[key], null);
});

test('traits: a seed value wins, the rest are rolled 25-85 per save', () => {
  const a = fresh(1);
  const b = fresh(2);
  assert.equal(a.chars.remy.traits.reckless, 80);
  assert.equal(a.chars.remy.traits.chatty, 85);
  assert.equal(a.chars.juno.traits.chill, 30);
  assert.equal(b.chars.remy.traits.reckless, 80);
  for (const state of [a, b]) {
    for (const id of EVERYONE) {
      assert.deepEqual(Object.keys(state.chars[id].traits), TRAITS);
      for (const [name, value] of Object.entries(state.chars[id].traits)) {
        const pinned = (id === 'remy' && ['reckless', 'chatty'].includes(name)) || (id === 'juno' && name === 'chill') || (id === 'theo' && name === 'reckless') || (id === 'biscuit' && name === 'loyalty');
        if (!pinned) assert.ok(value >= 25 && value <= 85, `${id}.${name} = ${value}`);
      }
    }
  }
  assert.notDeepEqual(a.chars.ivy.traits, b.chars.ivy.traits);
});

test('recklessLevel and loyaltyBaseline count only when they are not 50', () => {
  const state = fresh();
  assert.equal(state.chars.theo.traits.reckless, 72);
  assert.equal(state.chars.biscuit.traits.loyalty, 100);
  const rolled = HUMANS.filter((id) => id !== 'theo' && id !== 'remy').map((id) => state.chars[id].traits.reckless);
  assert.ok(new Set(rolled).size > 3, 'neutral 50s are rolled, not kept');
});

test('text styles: the seed wins, the rest are rolled from the list', () => {
  const state = fresh();
  assert.equal(state.chars.remy.textStyle, 'caps');
  assert.equal(state.chars.nico.textStyle, 'lower');
  for (const id of EVERYONE) assert.ok(TEXT_STYLES.includes(state.chars[id].textStyle));
  const styles = new Set([1, 2, 3, 4, 5, 6].map((seed) => fresh(seed).chars.theo.textStyle));
  assert.ok(styles.size > 1);
});

test('everyone starts chill, sober and rested', () => {
  const state = fresh();
  for (const id of EVERYONE) {
    const c = state.chars[id];
    assert.ok(MOODS.includes(c.mood));
    assert.deepEqual([c.mood, c.drunk, c.energy], ['chill', 0, 80]);
  }
});

test('lore never reaches the save', () => {
  assert.ok(!JSON.stringify(fresh()).includes('quotes films'));
});

test('only the seed couple exists as a pair on day one', () => {
  const state = fresh();
  assert.deepEqual(Object.keys(state.pairs), ['olive|pax']);
  assert.deepEqual(state.pairs['olive|pax'], { trust: 88, tension: state.pairs['olive|pax'].tension, attr: { olive: 90, pax: 90 }, status: 'dating', since: 0 });
  assert.ok(state.pairs['olive|pax'].tension >= 0 && state.pairs['olive|pax'].tension <= 12);
});

test('pair baselines follow the documented ranges', () => {
  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
    const state = fresh(seed);
    const between = (pair, lo, hi, what) => assert.ok(pair.trust >= lo && pair.trust <= hi, `${what}: trust ${pair.trust} not in ${lo}-${hi}`);
    between(pairOf(state, 'dex', 'milo'), 80, 88, 'seed friend link');
    between(pairOf(state, 'wren', 'lark'), 85, 92, 'family');
    assert.equal(pairOf(state, 'wren', 'lark').tension, 0);
    assert.deepEqual(pairOf(state, 'wren', 'lark').attr, { wren: 0, lark: 0 });
    between(pairOf(state, 'ivy', 'nico'), 48, 66, 'same group');
    between(pairOf(state, 'ivy', 'kit'), 28, 44, 'across groups');
    between(pairOf(state, 'dex', 'kit'), 50, 66, 'the bridge with anyone');
    between(pairOf(state, 'dex', 'ivy'), 50, 66, 'the bridge with anyone');
    between(pairOf(state, 'remy', 'juno'), 56, 74, 'two residents, same group');
    between(pairOf(state, 'theo', 'kit'), 28, 44, 'a resident and an outsider');
    const plain = pairOf(state, 'ivy', 'nico');
    assert.ok(plain.tension >= 0 && plain.tension <= 12);
    for (const value of Object.values(plain.attr)) assert.ok(value >= 5 && value <= 35);
    assert.equal(plain.status, 'none');
  }
});

test('nobody starts out attracted to someone in the protected couple', () => {
  const state = fresh();
  assert.deepEqual(pairOf(state, 'olive', 'ivy').attr, { olive: 0, ivy: 0 });
  assert.deepEqual(pairOf(state, 'pax', 'kit').attr, { pax: 0, kit: 0 });
});

test('pairs with the pet only have trust', () => {
  const state = fresh();
  const pair = pairOf(state, 'biscuit', 'remy');
  assert.deepEqual(Object.keys(pair), ['trust']);
  assert.ok(pair.trust >= 60 && pair.trust <= 85);
});

test('baselines do not depend on call order or argument order', () => {
  const state = fresh(3);
  const first = pairOf(state, 'ivy', 'kit');
  pairOf(state, 'nico', 'kit');
  assert.deepEqual(pairOf(state, 'kit', 'ivy'), first);
  assert.deepEqual(baselinePair(director.engine, state.seed, 'kit', 'ivy').trust, first.trust);
  assert.deepEqual(Object.keys(state.pairs), ['olive|pax'], 'reading never creates a pair');
});

test('noRomance lists remove people and pairs from romance', () => {
  const d = makeDirector({ edit: (content, cast) => { cast.social = { noRomanceIds: ['ivy'], noRomancePairs: [['nico', 'kit']] }; } });
  const state = d.newGame({ playerId: 'remy', seed: 4 });
  const pair = (a, b) => inRun(d, state, (run) => readPair(run, a, b)).result;
  assert.deepEqual(pair('ivy', 'milo').attr, { ivy: 0, milo: 0 });
  assert.deepEqual(pair('kit', 'nico').attr, { kit: 0, nico: 0 });
  assert.ok(pair('nico', 'milo').attr.nico >= 5);
});

// A seed that is out of romance and a couple at once contradicts itself (the seed validator refuses
// it); the engine takes the guard's side: the pair does not start dating and nobody is shielded.
test('noRomance wins over a seed partner link and over protectedCouples', () => {
  const cases = [
    ['noRomanceIds, partners protected by default', { noRomanceIds: ['pax'] }],
    ['noRomancePairs, partners protected by default', { noRomancePairs: [['pax', 'olive']] }],
    ['noRomanceIds, the couple listed', { protectedCouples: [['olive', 'pax']], noRomanceIds: ['olive'] }],
    ['noRomancePairs, the couple listed', { protectedCouples: [['olive', 'pax']], noRomancePairs: [['olive', 'pax']] }],
  ];
  for (const [what, social] of cases) {
    const d = makeDirector({ edit: (content, cast) => { cast.social = social; } });
    const { cast } = d.engine;
    assert.equal(cast.romanceAllowed('olive', 'pax'), false, what);
    assert.equal(cast.isProtectedPair('olive', 'pax'), false, what);
    assert.equal(cast.isProtected('olive') || cast.isProtected('pax'), false, what);
    const state = d.newGame({ playerId: 'remy', seed: 1 });
    const pair = inRun(d, state, (run) => readPair(run, 'olive', 'pax')).result;
    assert.equal(pair.status, 'none', what);
    assert.deepEqual(pair.attr, { olive: 0, pax: 0 }, what);
    assert.deepEqual(d.view(state).couples, [], what);
  }
});

test('social.protectedCouples overrides the default of every seed partner link', () => {
  const none = makeDirector({ edit: (content, cast) => { cast.social = { protectedCouples: [] }; } });
  assert.equal(none.engine.cast.isProtected('olive'), false);
  assert.equal(none.newGame({ playerId: 'remy', seed: 1 }).pairs['olive|pax'].status, 'dating');
  const other = makeDirector({ edit: (content, cast) => { cast.social = { protectedCouples: [['ivy', 'nico']] }; } });
  assert.equal(other.engine.cast.isProtectedPair('nico', 'ivy'), true);
  assert.equal(other.newGame({ playerId: 'remy', seed: 1 }).pairs['ivy|nico'].status, 'dating');
  assert.equal(director.engine.cast.isProtectedPair('pax', 'olive'), true);
});

test('playerId must be eligible per cast.playerSelection', () => {
  for (const id of RESIDENTS) assert.equal(fresh(1, id).playerId, id);
  for (const id of ['dex', 'kit', 'biscuit', 'nobody', undefined]) {
    assert.throws(() => director.newGame({ playerId: id, seed: 1 }), (error) => error instanceof DirectorError && error.code === 'bad_player');
  }
  const open = makeDirector({ edit: (content, cast) => { cast.playerSelection.eligible = 'all_humans'; } });
  assert.equal(open.newGame({ playerId: 'kit', seed: 1 }).playerId, 'kit');
  assert.throws(() => open.newGame({ playerId: 'biscuit', seed: 1 }), { code: 'bad_player' });
  const listed = makeDirector({ edit: (content, cast) => { cast.playerSelection.eligible = ['ivy']; } });
  assert.equal(listed.newGame({ playerId: 'ivy', seed: 1 }).playerId, 'ivy');
  assert.throws(() => listed.newGame({ playerId: 'remy', seed: 1 }), { code: 'bad_player' });
  const preset = makeDirector({ edit: (content, cast) => { cast.playerCharacterId = 'juno'; } });
  assert.equal(preset.newGame({ seed: 1 }).playerId, 'juno');
});

test('the standing threads exist from the start', () => {
  const state = fresh(1, 'remy');
  assert.deepEqual(Object.keys(state.threads), ['house', 'crew']);
  assert.deepEqual(state.threads.house, { id: 'house', name: 'The House', kind: 'group', members: RESIDENTS, messages: [], unread: 0 });
  assert.deepEqual(state.threads.crew.members, HUMANS.filter((id) => !['wren', 'lark', 'sam_dex', 'kit'].includes(id)));
  const open = makeDirector({ edit: (content, cast) => { cast.playerSelection.eligible = 'all_humans'; } });
  const outsider = open.newGame({ playerId: 'kit', seed: 1 });
  assert.deepEqual(outsider.threads.crew.members, ['wren', 'lark', 'sam_dex', 'kit']);
  assert.deepEqual(Object.keys(outsider.threads), ['crew'], 'the house thread is for the people who live there');
});

test('a seed exes link starts with status exes, warm trust, lingering attraction, and shows in view.couples', () => {
  const withExes = makeDirector({
    edit: (content, cast) => {
      cast.characters.find((c) => c.id === 'ivy').relationshipLinks.push({ id: 'nico', relation: 'exes' });
      cast.characters.find((c) => c.id === 'nico').relationshipLinks.push({ id: 'ivy', relation: 'exes' });
    },
  });
  assert.equal(withExes.engine.cast.isSeedExes('ivy', 'nico'), true);
  assert.equal(withExes.engine.cast.isProtectedPair('ivy', 'nico'), false);
  const state = withExes.newGame({ playerId: 'remy', seed: 4 });
  const pair = state.pairs[pairKey('ivy', 'nico')];
  assert.equal(pair.status, 'exes');
  assert.ok(pair.trust >= 68 && pair.trust <= 78, `trust=${pair.trust}`);
  assert.ok(pair.attr.ivy >= 55 && pair.attr.ivy <= 70, `attr.ivy=${pair.attr.ivy}`);
  assert.ok(pair.attr.nico >= 55 && pair.attr.nico <= 70, `attr.nico=${pair.attr.nico}`);
  const couples = withExes.view(state).couples;
  assert.ok(couples.some((c) => pairKey(c.a, c.b) === pairKey('ivy', 'nico') && c.status === 'exes'));
});

