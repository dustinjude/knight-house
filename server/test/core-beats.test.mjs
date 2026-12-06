import test from 'node:test';
import assert from 'node:assert/strict';
import { whenHolds, weightOf, setStatus } from '../director-core.mjs';
import { makeDirector, soloDirector, testPack, inRun, playNight, nightOnly, ofType, RESIDENTS } from './fixtures.mjs';

const line = (id, extra = {}) => ({ id, narration: [`Beat ${id} happens.`], ...extra });
const beatIds = (outputs) => ofType(nightOnly(outputs), 'narration').map((o) => o.beatId).filter((id) => !id.startsWith('phase:'));
const phases = (...counts) => counts.map((n, i) => ({ id: `p${i + 1}`, label: `Phase ${i + 1}`, beats: [n, n] }));

function start(director, { playerId = 'remy', seed = 3, present } = {}) {
  const state = director.newGame({ playerId, seed });
  director.startScenario(state, 'test_night', present ? { present } : undefined);
  return state;
}

// --- when -----------------------------------------------------------------------------------------

const base = makeDirector({ edit: (content, cast) => { cast.playerSelection.eligible = 'all_humans'; } });
const holds = (state, when) => inRun(base, state, (run) => whenHolds(run, when)).result;
function partyState(playerId = 'remy', present = [...RESIDENTS, 'dex', 'kit']) {
  const state = base.newGame({ playerId, seed: 6 });
  base.startScenario(state, 'house_party', { present });
  return state;
}

test('when: no condition always holds', () => {
  const state = partyState();
  assert.equal(holds(state, undefined), true);
  assert.equal(holds(state, {}), true);
});

test('when.world: every stat has to be inside its range', () => {
  const state = partyState();
  Object.assign(state.world, { partyEnergy: 50, houseHeat: 20 });
  assert.equal(holds(state, { world: { partyEnergy: [40, 100] } }), true);
  assert.equal(holds(state, { world: { partyEnergy: [50, 50], houseHeat: [20, 20] } }), true);
  assert.equal(holds(state, { world: { partyEnergy: [51, 100] } }), false);
  assert.equal(holds(state, { world: { partyEnergy: [40, 100], houseHeat: [30, 100] } }), false);
});

test('when.flags and when.notFlags read the night\'s flags', () => {
  const state = partyState();
  assert.equal(holds(state, { flags: ['cops'] }), false);
  assert.equal(holds(state, { notFlags: ['cops'] }), true);
  state.scenario.flags.cops = true;
  assert.equal(holds(state, { flags: ['cops'] }), true);
  assert.equal(holds(state, { flags: ['cops', 'keg'] }), false);
  assert.equal(holds(state, { notFlags: ['keg', 'cops'] }), false);
  const home = base.newGame({ playerId: 'remy', seed: 1 });
  assert.equal(holds(home, { flags: ['cops'] }), false, 'no night, no flags');
  assert.equal(holds(home, { notFlags: ['cops'] }), true);
});

test('when.minPresent and when.maxPresent count humans, the player included, not the pet', () => {
  const state = partyState('remy', ['remy', 'juno', 'kit', 'biscuit']);
  assert.equal(holds(state, { minPresent: 3 }), true);
  assert.equal(holds(state, { minPresent: 4 }), false);
  assert.equal(holds(state, { maxPresent: 3 }), true);
  assert.equal(holds(state, { maxPresent: 2 }), false);
});

test('when.playerIs and when.playerNot', () => {
  const is = (playerId, key, opts) => {
    const state = base.newGame({ playerId, seed: 6 });
    if (opts) base.startScenario(state, 'house_party', opts);
    return [holds(state, { playerIs: key }), holds(state, { playerNot: key })];
  };
  assert.deepEqual(is('olive', 'owner'), [true, false]);
  assert.deepEqual(is('remy', 'owner'), [false, true]);
  assert.deepEqual(is('olive', 'host'), [true, false]);
  assert.deepEqual(is('remy', 'host'), [false, true]);
  assert.deepEqual(is('remy', 'host', { playerHost: true }), [true, false], 'a night the player is throwing');
  assert.deepEqual(is('dex', 'bridge'), [true, false]);
  assert.deepEqual(is('remy', 'bridge'), [false, true]);
  assert.deepEqual(is('remy', 'resident'), [true, false]);
  assert.deepEqual(is('kit', 'resident'), [false, true]);
  assert.deepEqual(is('remy', 'single'), [true, false]);
  assert.deepEqual(is('pax', 'single'), [false, true]);
  assert.deepEqual(is('pax', 'dating'), [true, false]);
  assert.deepEqual(is('remy', 'dating'), [false, true]);
  assert.deepEqual(is('olive', 'protected'), [true, false]);
  assert.deepEqual(is('remy', 'protected'), [false, true]);
  const state = base.newGame({ playerId: 'remy', seed: 6 });
  assert.equal(holds(state, { playerIs: ['resident', 'single'] }), true, 'a list: all of them');
  assert.equal(holds(state, { playerIs: ['resident', 'owner'] }), false);
  assert.equal(holds(state, { playerNot: ['owner', 'bridge'] }), true, 'a list: none of them');
  assert.equal(holds(state, { playerNot: ['owner', 'resident'] }), false);
  assert.deepEqual([holds(state, { playerIs: 'talking' }), holds(state, { playerNot: 'talking' })], [false, true]);
  inRun(base, state, (run) => setStatus(run, 'remy', 'ivy', 'talking', { byPlayer: true }));
  assert.deepEqual([holds(state, { playerIs: 'talking' }), holds(state, { playerNot: 'talking' })], [true, false]);
  assert.equal(holds(state, { playerIs: 'single' }), true, 'talking is not dating');
  inRun(base, state, (run) => setStatus(run, 'remy', 'ivy', 'dating', { byPlayer: true }));
  assert.equal(holds(state, { playerIs: 'dating' }), true);
  assert.equal(holds(state, { playerIs: 'talking' }), false);
});

test('when.clock is tonight\'s clock and may pass midnight', () => {
  const state = partyState();
  state.clock.minutes = 1500;
  assert.equal(holds(state, { clock: [1440, 1560] }), true);
  assert.equal(holds(state, { clock: [1260, 1499] }), false);
});

test('when.slot is the slot of the day', () => {
  const state = base.newGame({ playerId: 'remy', seed: 6 });
  for (const [minutes, slot] of [[600, 'morning'], [840, 'afternoon'], [1080, 'evening'], [1260, 'night']]) {
    state.clock.minutes = minutes;
    assert.equal(holds(state, { slot }), true);
    assert.equal(holds(state, { slot: ['morning', 'afternoon', 'evening', 'night'].filter((s) => s !== slot) }), false);
  }
});

test('when.dayTags holds on a day with any of the tags', () => {
  const state = base.newGame({ playerId: 'remy', seed: 6 });
  assert.equal(holds(state, { dayTags: ['welcome_week'] }), true);
  assert.equal(holds(state, { dayTags: ['any'] }), true);
  assert.equal(holds(state, { dayTags: ['bar_night', 'halloween'] }), false);
  state.clock.day = 3;
  assert.equal(holds(state, { dayTags: ['bar_night', 'halloween'] }), true);
  state.clock.day = 74;
  assert.equal(holds(state, { dayTags: ['halloween'] }), true);
});

test('when.after matches the night that ended this morning', () => {
  const state = base.newGame({ playerId: 'remy', seed: 6 });
  assert.equal(holds(state, { after: { kinds: ['party'] } }), false, 'no last night at all');
  base.startScenario(state, 'house_party');
  playNight(base, state);
  assert.equal(state.clock.minutes, 600);
  assert.equal(holds(state, { after: { kinds: ['party'] } }), true);
  assert.equal(holds(state, { after: { kinds: ['party', 'bar'], hosted: true } }), true);
  assert.equal(holds(state, { after: { hosted: true } }), true);
  assert.equal(holds(state, { after: {} }), true);
  assert.equal(holds(state, { after: { kinds: ['bar'] } }), false);
  assert.equal(holds(state, { after: { hosted: false } }), false);
  base.nextDay(state);
  assert.equal(holds(state, { after: { kinds: ['party'] } }), false, 'a day later it is no longer last night');
});

test('when.chance is an extra roll', () => {
  const state = base.newGame({ playerId: 'remy', seed: 6 });
  assert.equal(holds(state, { chance: 0 }), false);
  assert.equal(holds(state, { chance: 1 }), true);
  let hits = 0;
  for (let i = 0; i < 400; i++) if (holds(state, { chance: 0.25 })) hits += 1;
  assert.ok(hits > 60 && hits < 140, `${hits} of 400`);
  const before = state.rng;
  holds(state, { world: { drama: [99, 100] }, chance: 0.5 });
  assert.equal(state.rng, before, 'no roll when another condition already failed');
});

// --- eligibility ----------------------------------------------------------------------------------

test('phase: a beat only fires in the phases it lists', () => {
  const beats = [line('t_early', { phase: 'p1', max: 9 }), line('t_late', { phase: ['p2', 'p3'], max: 9 })];
  const d = soloDirector(beats, { phases: phases(3, 2, 2) });
  const state = start(d);
  assert.deepEqual(beatIds(playNight(d, state)), ['t_early', 't_early', 't_early', 't_late', 't_late', 't_late', 't_late']);
});

test('max: a beat fires once a night by default, and up to max when set', () => {
  const beats = [line('t_once', { weight: 50 }), line('t_twice', { weight: 50, max: 2 }), line('t_filler', { max: 99, weight: 0.01 })];
  const d = soloDirector(beats, { phases: phases(12) });
  const counts = {};
  for (const id of beatIds(playNight(d, start(d)))) counts[id] = (counts[id] ?? 0) + 1;
  assert.deepEqual(counts, { t_once: 1, t_twice: 2, t_filler: 9 });
});

test('cooldownDays: a beat rests for that many days after it fires', () => {
  const beats = [line('t_rare', { cooldownDays: 3, weight: 50 }), line('t_filler', { max: 99 })];
  const d = soloDirector(beats, { phases: phases(4) });
  const state = d.newGame({ playerId: 'remy', seed: 3 });
  const firedOn = [];
  for (let night = 0; night < 7; night++) {
    const day = state.clock.day;
    d.startScenario(state, 'test_night');
    if (beatIds(playNight(d, state)).includes('t_rare')) firedOn.push(day);
  }
  assert.deepEqual(firedOn, [0, 3, 6]);
});

test('after: a beat waits for another to have fired tonight', () => {
  const beats = [line('t_setup', { phase: 'p2' }), line('t_payoff', { after: 't_setup', weight: 50 }), line('t_filler', { max: 99 })];
  const d = soloDirector(beats, { phases: phases(3, 4) });
  for (const seed of [1, 2, 3, 4, 5]) {
    const ids = beatIds(playNight(d, start(d, { seed })));
    assert.equal(ids.slice(0, 3).includes('t_payoff'), false);
    assert.ok(ids.indexOf('t_payoff') > ids.indexOf('t_setup') && ids.includes('t_setup'));
  }
});

test('weight: heavier beats are drawn more often', () => {
  const beats = [line('t_heavy', { weight: 9, max: 999 }), line('t_light', { weight: 1, max: 999 })];
  const d = soloDirector(beats, { phases: phases(300) });
  const ids = beatIds(playNight(d, start(d)));
  const heavy = ids.filter((id) => id === 't_heavy').length;
  assert.equal(ids.length, 300);
  assert.ok(heavy > 240 && heavy < 290, `${heavy} of 300`);
});

test('tags the engine reads change the weight', () => {
  const beats = ['drama', 'wholesome', 'chaos', 'romance', 'late', 'pet', 'free_tag'].map((tag) => line(`t_${tag}`, { tags: [tag], weight: 2 }));
  const d = soloDirector(beats);
  const state = start(d);
  const weight = (tag, world = {}, minutes = 1300) => {
    Object.assign(state.world, { drama: 30, partyEnergy: 30, ...world });
    state.clock.minutes = minutes;
    return inRun(d, state, (run) => weightOf(run, run.eng.index.beats[`t_${tag}`])).result;
  };
  const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);
  close(weight('drama', { drama: 0 }), 2 * 0.6);
  close(weight('drama', { drama: 60 }), 2 * 1.6);
  close(weight('wholesome', { drama: 60 }), 2);
  close(weight('wholesome', { drama: 61 }), 3);
  close(weight('chaos', { partyEnergy: 0 }), 1);
  close(weight('chaos', { partyEnergy: 90 }), 4);
  close(weight('late', {}, 1499), 2);
  close(weight('late', {}, 1500), 4);
  close(weight('romance', {}, 1439), 2);
  close(weight('romance', {}, 1440), 3);
  close(weight('pet'), 2);
  close(weight('free_tag', { drama: 100, partyEnergy: 100 }, 1600), 2);
});

test('a beat tagged pet needs the pet at the scenario', () => {
  const beats = [line('t_dog', { tags: ['pet'], weight: 50, max: 9 }), line('t_filler', { max: 99 })];
  const d = soloDirector(beats, { phases: phases(6) });
  assert.ok(beatIds(playNight(d, start(d, { present: ['remy', 'juno', 'biscuit'] }))).includes('t_dog'));
  assert.ok(!beatIds(playNight(d, start(d, { present: ['remy', 'juno'] }))).includes('t_dog'));
});

test('when is checked at every draw', () => {
  const beats = [
    line('t_flagged', { when: { flags: ['lit'] }, weight: 50, max: 9 }),
    line('t_light_it', { phase: 'p2', effects: [{ op: 'flag', set: 'lit' }], weight: 50 }),
    line('t_filler', { max: 99 }),
  ];
  const d = soloDirector(beats, { phases: phases(3, 4) });
  const ids = beatIds(playNight(d, start(d)));
  assert.deepEqual(ids.slice(0, 3), ['t_filler', 't_filler', 't_filler']);
  assert.equal(ids[3], 't_light_it');
  assert.ok(ids.slice(4).includes('t_flagged'));
});

test('a beat that cannot be cast is passed over, and a slot nothing can fill is skipped', () => {
  const beats = [
    line('t_uncastable', { roles: { a: { where: { tag: 'climber' } } }, weight: 99, max: 99 }),
    line('t_once', {}),
  ];
  const d = soloDirector(beats, { phases: phases(5) });
  const state = start(d);
  const first = d.advance(state);
  assert.deepEqual(beatIds(first), ['t_once']);
  const second = d.advance(state);
  assert.equal(state.scenario, null, 'the remaining slots had nothing to play, so the night ran out');
  assert.equal(second.find((o) => o.type === 'scenario').event, 'end');
});

// --- overlays -------------------------------------------------------------------------------------

function overlayDirector(share, into = ['party']) {
  const overlay = { id: 'ov_test', kind: 'overlay', into, share, beats: [line('ov_test_beat', { max: 999 })] };
  return makeDirector({
    packs: [testPack([line('t_own', { max: 999 })], { phases: phases(200) }), overlay],
    edit: (content) => { content.packs = content.packs.filter((pack) => pack.id !== 'ov_messy'); },
  });
}
const overlayShare = (d) => {
  const ids = beatIds(playNight(d, start(d)));
  return ids.filter((id) => id === 'ov_test_beat').length / ids.length;
};

test('overlay: share is the chance a draw comes from the overlay', () => {
  assert.equal(overlayShare(overlayDirector(0)), 0);
  assert.equal(overlayShare(overlayDirector(1)), 1);
  const quarter = overlayShare(overlayDirector(0.25));
  assert.ok(quarter > 0.15 && quarter < 0.35, `${quarter}`);
});

test('overlay: only mixes into the pack kinds it names', () => {
  assert.equal(overlayShare(overlayDirector(1, ['bar', 'club'])), 0);
  assert.equal(overlayShare(overlayDirector(1, 'any')), 1);
});

test('overlay: with nothing of its own left to play, the night borrows from the overlay', () => {
  const overlay = { id: 'ov_test', kind: 'overlay', into: 'any', share: 0, beats: [line('ov_test_beat', { max: 999 })] };
  const d = makeDirector({ packs: [testPack([line('t_own')], { phases: phases(4) }), overlay], edit: (content) => { content.packs = content.packs.filter((pack) => pack.id !== 'ov_messy'); } });
  assert.deepEqual(beatIds(playNight(d, start(d))), ['t_own', 'ov_test_beat', 'ov_test_beat', 'ov_test_beat']);
});

// --- queued and ripple beats ----------------------------------------------------------------------

test('queue: a follow-up plays the stated number of beats later, with the same people', () => {
  const beats = [
    { id: 't_spill', phase: 'p1', roles: { a: {}, b: {} }, narration: ['{a} spills a drink on {b}.'], effects: [{ op: 'queue', beat: 't_revenge', in: 2 }] },
    { id: 't_revenge', phase: 'p9', weight: 0.001, roles: { b: {}, a: {} }, narration: ['{b} gets {a} back with the hose.'] },
    line('t_filler', { phase: 'p2', max: 99 }),
  ];
  const d = soloDirector(beats, { phases: [...phases(1, 5), { id: 'p9', label: 'Never', beats: [0, 0] }] });
  for (const seed of [1, 2, 3]) {
    const out = nightOnly(playNight(d, start(d, { seed })));
    assert.deepEqual(beatIds(out), ['t_spill', 't_filler', 't_revenge', 't_filler', 't_filler', 't_filler']);
    const [spill, , revenge] = ofType(out, 'narration').filter((o) => !o.beatId.startsWith('phase:')).map((o) => o.text);
    const [, a, b] = /^(\w+) spills a drink on (\w+)\.$/.exec(spill);
    assert.equal(revenge, `${b} gets ${a} back with the hose.`);
  }
});

test('queue: a kept person who no longer fits the follow-up is replaced, and with nobody to replace them it is dropped', () => {
  const beats = [
    { id: 't_spill', phase: 'p1', roles: { a: { where: { drunk: [0, 100] } }, b: {} }, narration: ['{a} spills a drink on {b}.'], effects: [{ op: 'char', who: 'a', mood: 'sad' }, { op: 'queue', beat: 't_sorry' }, { op: 'queue', beat: 't_never', in: 2 }] },
    // `a` was just made sad, so the kept `a` cannot be the happy one here: someone else is, and `b` stays.
    { id: 't_sorry', phase: 'p9', roles: { a: { where: { mood: ['chill'] } }, b: {} }, narration: ['{a} hands {b} a towel.'] },
    // Nobody at all is proud tonight.
    { id: 't_never', phase: 'p9', roles: { a: { where: { mood: ['proud'] } }, b: {} }, narration: ['{a} takes a bow at {b}.'] },
    line('t_filler', { phase: 'p2', max: 99 }),
  ];
  const d = soloDirector(beats, { phases: [...phases(1, 3), { id: 'p9', label: 'Never', beats: [0, 0] }] });
  for (const seed of [1, 2, 3]) {
    const out = nightOnly(playNight(d, start(d, { seed })));
    assert.deepEqual(beatIds(out), ['t_spill', 't_sorry', 't_filler', 't_filler']);
    const [spill, sorry] = ofType(out, 'narration').filter((o) => !o.beatId.startsWith('phase:')).map((o) => o.text);
    const [, a, b] = /^(\w+) spills a drink on (\w+)\.$/.exec(spill);
    const [, helper, wet] = /^(\w+) hands (\w+) a towel\.$/.exec(sorry);
    assert.equal(wet, b, 'b still fits and is kept');
    assert.notEqual(helper, a, 'a no longer fits the role');
  }
});

test('queue: "in" defaults to the next beat, and a follow-up whose when fails is dropped', () => {
  const beats = [
    line('t_first', { phase: 'p1', effects: [{ op: 'queue', beat: 't_next' }, { op: 'queue', beat: 't_never', in: 2 }] }),
    line('t_next', { phase: 'p9' }),
    line('t_never', { phase: 'p9', when: { flags: ['nope'] } }),
    line('t_filler', { phase: 'p2', max: 99 }),
  ];
  const d = soloDirector(beats, { phases: [...phases(1, 3), { id: 'p9', label: 'Never', beats: [0, 0] }] });
  assert.deepEqual(beatIds(playNight(d, start(d))), ['t_first', 't_next', 't_filler', 't_filler']);
});

test('ripple beats are never drawn: they only answer their ripple', () => {
  const beats = [line('t_answer', { ripple: 'Event.SpontaneousRoadTrip', weight: 99, max: 9 }), line('t_filler', { max: 99 })];
  const d = soloDirector(beats, { phases: phases(8) });
  assert.deepEqual(new Set(beatIds(playNight(d, start(d)))), new Set(['t_filler']));
});
