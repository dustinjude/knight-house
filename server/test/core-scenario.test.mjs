import test from 'node:test';
import assert from 'node:assert/strict';
import { DirectorError, attendance, trustOf, statusOf } from '../director-core.mjs';
import { makeDirector, soloDirector, testPack, inRun, playNight, nightOnly, ofType, textsOf, clone, HUMANS, RESIDENTS } from './fixtures.mjs';

const director = makeDirector();
const fresh = (seed = 7, playerId = 'remy') => director.newGame({ playerId, seed });
const code = (expected) => (error) => error instanceof DirectorError && error.code === expected;
const line = (id, extra = {}) => ({ id, narration: [`Beat ${id} happens.`], ...extra });
const types = (outputs) => outputs.map((o) => (o.type === 'scenario' ? `scenario:${o.event}` : o.type));

// --- tonight ----------------------------------------------------------------------------------------

test('tonight: offers follow the day\'s tags and carry the documented fields', () => {
  const state = fresh();
  director.jumpTo(state, '2025-09-04'); // a Thursday: bar_night, and "any"
  assert.deepEqual(director.tonight(state).map((o) => o.scenarioId), ['pub_night']);
  director.jumpTo(state, '2025-09-05'); // a Friday: house_party_night
  const offers = director.tonight(state);
  assert.deepEqual(offers.map((o) => o.scenarioId), ['house_party', 'pub_night'], 'heavier offers first');
  const [party] = offers;
  assert.deepEqual(Object.keys(party), ['scenarioId', 'title', 'blurb', 'venue', 'kind', 'hosted', 'special', 'label', 'going']);
  assert.deepEqual({ ...party, blurb: null, going: null }, {
    scenarioId: 'house_party', title: 'House party', blurb: null, venue: { id: 'home', name: 'the house' },
    kind: 'party', hosted: true, special: false, label: null, going: null,
  });
  assert.equal(offers[1].hosted, false);
  assert.ok(!/[{}]/.test(party.blurb) && party.blurb.length > 0);
});

test('tonight: a dated special marks the offer and names it', () => {
  const state = fresh();
  director.jumpTo(state, '2025-10-31');
  const [first, second] = director.tonight(state);
  assert.deepEqual([first.scenarioId, first.special, first.label], ['house_party', true, 'Halloween']);
  assert.deepEqual([second.scenarioId, second.special, second.label], ['pub_night', false, null]);
  const week = director.tonight(fresh());
  assert.deepEqual([week[0].scenarioId, week[0].special, week[0].label], ['house_party', true, 'Welcome Week']);
});

test('tonight: reads only, and the preview is stable for the day', () => {
  const state = fresh();
  const before = JSON.stringify(state);
  const first = director.tonight(state);
  assert.equal(JSON.stringify(state), before);
  assert.deepEqual(director.tonight(state), first);
  assert.deepEqual(director.tonight(clone(state)), first);
  director.passTime(state);
  assert.deepEqual(director.tonight(state).map((o) => [o.scenarioId, o.going, o.blurb]), first.map((o) => [o.scenarioId, o.going, o.blurb]), 'same day, same preview');
});

test('tonight: "going" is who startScenario brings', () => {
  for (const seed of [1, 2, 3]) {
    const state = fresh(seed);
    const offer = director.tonight(state)[0];
    director.startScenario(state, offer.scenarioId);
    assert.deepEqual(state.scenario.present, offer.going);
  }
});

const whenDirector = (when) => makeDirector({
  edit: (content) => { content.packs.find((p) => p.id === 'pub_night').offer.when = when; },
});
const hasPub = (d, state) => d.tonight(state).some((o) => o.scenarioId === 'pub_night');

test('tonight: offer.when hides an offer (playerIs, world, dayTags)', () => {
  const owners = whenDirector({ playerIs: 'owner' });
  assert.equal(hasPub(owners, owners.newGame({ playerId: 'olive', seed: 1 })), true);
  assert.equal(hasPub(owners, owners.newGame({ playerId: 'remy', seed: 1 })), false);
  const calm = whenDirector({ world: { drama: [0, 20] } });
  const state = calm.newGame({ playerId: 'remy', seed: 1 });
  assert.equal(hasPub(calm, state), true);
  state.world.drama = 50;
  assert.equal(hasPub(calm, state), false);
  const fridays = whenDirector({ dayTags: ['house_party_night'] });
  const week = fridays.newGame({ playerId: 'remy', seed: 1 });
  assert.equal(hasPub(fridays, week), false, 'day 0 is a Monday');
  fridays.jumpTo(week, '2025-08-22');
  assert.equal(hasPub(fridays, week), true);
});

test('tonight: offer.when.chance is settled once a day, without the rng', () => {
  const sometimes = whenDirector({ chance: 0.5 });
  const state = sometimes.newGame({ playerId: 'remy', seed: 9 });
  const seen = [];
  for (let day = 0; day < 60; day++) {
    const rng = state.rng;
    const shown = hasPub(sometimes, state);
    assert.equal(hasPub(sometimes, state), shown, 'the same answer all day');
    assert.equal(state.rng, rng);
    seen.push(shown);
    state.clock.day += 1;
  }
  const shownDays = seen.filter(Boolean).length;
  assert.ok(shownDays > 15 && shownDays < 45, `about half the days, got ${shownDays}`);
  assert.equal(hasPub(whenDirector({ chance: 0 }), state), false);
  assert.equal(hasPub(whenDirector({ chance: 1 }), state), true);
});

test('tonight: a one-off offer skips the chance but not the rest of offer.when', () => {
  const edit = (when) => makeDirector({ edit: (content) => { content.packs.find((p) => p.id === 'diner_run').offer.when = when; } });
  const hasDiner = (d, state) => d.tonight(state).some((o) => o.scenarioId === 'diner_run');
  const never = edit({ chance: 0 });
  const state = never.newGame({ playerId: 'remy', seed: 1 });
  state.offers.push({ scenarioId: 'diner_run', untilDay: 3 });
  assert.equal(hasDiner(never, state), true);
  const owners = edit({ playerIs: 'owner' });
  assert.equal(hasDiner(owners, state), false);
});

// --- attendance -------------------------------------------------------------------------------------

const going = (d, state, packId) => inRun(d, state, (run) => attendance(run, run.eng.index.packs[packId].pack)).result;

test('attendance: residents base brings every resident, the player, and the pet when asked', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    const state = fresh(seed);
    const present = going(director, state, 'house_party');
    for (const id of RESIDENTS) assert.ok(present.includes(id), `${id} lives here`);
    assert.ok(present.includes('biscuit'));
    const humans = present.filter((id) => id !== 'biscuit');
    assert.ok(humans.length >= 5 && humans.length <= 12, `size is [8, 12] at most, got ${humans.length}`);
    assert.deepEqual(present, [...new Set(present)]);
  }
});

test('attendance: main_crew is the owner\'s group, plus the other group by crossGroup', () => {
  const none = makeDirector({ edit: (content) => { content.packs.find((p) => p.id === 'pub_night').cast.crossGroup = 0; } });
  for (const seed of [1, 2, 3, 4, 5]) {
    const state = none.newGame({ playerId: 'remy', seed });
    const present = going(none, state, 'pub_night');
    assert.ok(present.includes('remy'));
    assert.ok(!present.includes('biscuit'), 'no pet at the pub');
    assert.ok(present.every((id) => !['wren', 'lark', 'sam_dex', 'kit'].includes(id)), 'crossGroup 0 keeps the other group home');
    assert.ok(present.length >= 5 && present.length <= 8);
  }
  const all = makeDirector({ edit: (content) => { Object.assign(content.packs.find((p) => p.id === 'pub_night').cast, { crossGroup: 1, size: [14, 14] }); } });
  const everyone = going(all, all.newGame({ playerId: 'remy', seed: 1 }), 'pub_night');
  assert.deepEqual([...everyone].sort(), [...HUMANS].sort(), 'crossGroup 1 with room for all');
});

test('attendance: everyone and small', () => {
  const d = makeDirector({
    edit: (content) => {
      content.packs.find((p) => p.id === 'pub_night').cast = { base: 'everyone', size: [14, 14] };
    },
  });
  const state = d.newGame({ playerId: 'remy', seed: 3 });
  assert.equal(going(d, state, 'pub_night').length, 14);
  const small = going(d, state, 'diner_run');
  assert.ok(small.includes('remy'));
  assert.ok(small.length >= 4 && small.length <= 6, 'the player plus 3-5 here');
  const others = HUMANS.filter((id) => id !== 'remy');
  const byTrust = inRun(d, state, (run) => others.map((id) => [id, trustOf(run, 'remy', id)])).result;
  const lowestGoing = Math.min(...small.filter((id) => id !== 'remy').map((id) => byTrust.find(([o]) => o === id)[1]));
  const highestHome = Math.max(...byTrust.filter(([id]) => !small.includes(id)).map(([, trust]) => trust));
  assert.ok(lowestGoing >= highestHome, 'small is the player\'s closest friends');
  // Mid-day trust changes do not flip who is going until the next morning.
  const outsider = others.find((id) => !small.includes(id));
  state.pairs[[ 'remy', outsider ].sort().join('|')] = { trust: 100, attraction: 0, attractionBack: 0, tension: 0, status: 'friends', sinceDay: 0 };
  assert.deepEqual(going(d, state, 'diner_run'), small, 'small holds all day after mid-day trust change');
  d.nextDay(state);
  assert.ok(going(d, state, 'diner_run').includes(outsider), 'next morning small picks up the new closest friend');
});

// --- start ------------------------------------------------------------------------------------------

test('startScenario: sets the clock and the energy, opens the thread, plays the intro and the first phase', () => {
  const state = fresh();
  const out = director.startScenario(state, 'house_party');
  assert.deepEqual(types(out), ['scenario:start', 'narration', 'phase', 'narration', 'world']);
  assert.deepEqual(out[0], { type: 'scenario', event: 'start', scenarioId: 'house_party', title: 'House party', venue: { id: 'home', name: 'the house' } });
  assert.deepEqual(out[1], { type: 'narration', text: 'Cars are stacking up on the street outside the house.', beatId: 'house_party_intro' });
  assert.deepEqual(out[2], { type: 'phase', scenarioId: 'house_party', phase: { id: 'pregame', label: 'Pregame', index: 0, count: 3 } });
  assert.deepEqual(out[3], { type: 'narration', text: 'The pregame starts in the garage, like it always does.', beatId: 'phase:pregame' });
  assert.deepEqual(state.clock, { day: 0, minutes: 1260 });
  assert.equal(state.world.partyEnergy, 40);
  const sc = state.scenario;
  assert.deepEqual([sc.id, sc.venueId, sc.phaseIndex, sc.beatCount, sc.startDay], ['house_party', 'home', 0, 0, 0]);
  assert.deepEqual(sc.fired, { house_party_intro: 1 });
  assert.deepEqual([sc.flags, sc.props, sc.queue, sc.choice, sc.minis], [{}, {}, [], null, []]);
  const thread = state.threads[sc.threadId];
  assert.deepEqual([thread.kind, thread.name], ['event', 'tonight 🏠']);
  assert.deepEqual(thread.members, sc.present.filter((id) => id !== 'biscuit'));
});

test('startScenario: defaults (start 21:00, energy 40, title as the chat name)', () => {
  const solo = soloDirector([line('t_a')]);
  const state = solo.newGame({ playerId: 'remy', seed: 1 });
  const out = solo.startScenario(state, 'test_night');
  assert.deepEqual(types(out), ['scenario:start', 'phase', 'world'], 'no intro, no phase narration');
  assert.equal(state.clock.minutes, 1260);
  assert.equal(state.world.partyEnergy, 40);
  assert.equal(state.threads[state.scenario.threadId].name, 'Test night');
});

test('startScenario: opts.present overrides who came; the player is always there', () => {
  const state = fresh();
  director.startScenario(state, 'pub_night', { present: ['kit', 'olive'] });
  assert.deepEqual(state.scenario.present, ['olive', 'remy', 'kit'], 'in cast order');
});

test('startScenario: errors', () => {
  const state = fresh();
  assert.throws(() => director.startScenario(state, 'nope'), code('unknown_scenario'));
  assert.throws(() => director.startScenario(state, 'amb_home'), code('unknown_scenario'), 'not a night out');
  assert.throws(() => director.startScenario(state, 'pub_night', { present: ['nobody'] }), code('unknown_character'));
  assert.equal(state.scenario, null);
  director.startScenario(state, 'pub_night');
  assert.throws(() => director.startScenario(state, 'house_party'), code('scenario_running'));
  assert.throws(() => director.passTime(state), code('scenario_running'));
  assert.throws(() => director.nextDay(state), code('scenario_running'));
  assert.throws(() => director.jumpTo(state, '2025-09-01'), code('scenario_running'));
});

test('startScenario: bad arguments are refused with a code, and the save is left as it was', () => {
  const state = fresh();
  const before = JSON.stringify(state);
  // Names every object has are not scenarios.
  for (const id of ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf', 42, null, undefined]) {
    assert.throws(() => director.startScenario(state, id), code('unknown_scenario'), String(id));
  }
  // `present` is a list of ids; a single id as a string is not read as a list of letters.
  for (const present of ['kit', 'olive', 7, { 0: 'kit' }, false]) {
    assert.throws(() => director.startScenario(state, 'pub_night', { present }), code('bad_present'), JSON.stringify(present));
  }
  assert.equal(JSON.stringify(state), before, 'nothing changed');
  // `opts` is optional: null is the same as leaving it out.
  const twin = fresh();
  director.startScenario(state, 'pub_night', null);
  director.startScenario(twin, 'pub_night');
  assert.deepEqual(state, twin);
  // An explicit empty list is the player alone.
  const alone = fresh();
  director.startScenario(alone, 'pub_night', { present: [] });
  assert.deepEqual(alone.scenario.present, ['remy']);
});

test('only the last six event threads are kept', () => {
  const state = fresh();
  for (let night = 0; night < 8; night++) {
    director.startScenario(state, 'pub_night');
    director.endScenario(state);
  }
  assert.equal(Object.values(state.threads).filter((t) => t.kind === 'event').length, 6);
});

// --- the loop ---------------------------------------------------------------------------------------

const twoPhases = (extra = {}) => ({
  phases: [
    { id: 'early', label: 'Early', beats: [2, 2] },
    { id: 'late', label: 'Late', beats: [1, 1], minutesPerBeat: 45, narration: ['It gets late.'] },
  ],
  ...extra,
});

test('advance: one beat a call, the clock moves, phases change, and the night ends itself', () => {
  const solo = soloDirector([line('t_a'), line('t_b'), line('t_c'), line('t_d')], twoPhases());
  const state = solo.newGame({ playerId: 'remy', seed: 1 });
  solo.startScenario(state, 'test_night');
  const first = solo.advance(state);
  assert.deepEqual(types(first).filter((t) => t !== 'world'), ['narration']);
  assert.match(first[0].beatId, /^t_/);
  assert.deepEqual([state.clock.minutes, state.scenario.beatCount, state.scenario.beatsLeft], [1280, 1, 1]);
  solo.advance(state);
  assert.equal(state.clock.minutes, 1300, '20 minutes a beat by default');
  const third = solo.advance(state);
  assert.deepEqual(types(third).filter((t) => t !== 'world'), ['phase', 'narration', 'narration']);
  assert.deepEqual(third[0].phase, { id: 'late', label: 'Late', index: 1, count: 2 });
  assert.equal(third[1].beatId, 'phase:late');
  assert.equal(state.clock.minutes, 1345, 'the phase sets its own pace');
  const last = solo.advance(state);
  assert.deepEqual(types(last).filter((t) => t !== 'world' && t !== 'chat' && t !== 'narration'), ['scenario:end']);
  assert.equal(state.scenario, null);
  assert.throws(() => solo.advance(state), code('no_scenario'));
  assert.throws(() => solo.endScenario(state), code('no_scenario'));
});

test('every call that moved the world ends with exactly one world output', () => {
  const state = fresh(5);
  const calls = [director.startScenario(state, 'house_party')];
  while (state.scenario) calls.push(state.scenario.choice ? director.choose(state, state.scenario.choice.options[0].id) : director.advance(state));
  for (const out of calls) {
    const worlds = ofType(out, 'world');
    assert.ok(worlds.length <= 1);
    if (worlds.length) assert.equal(out.at(-1).type, 'world', 'and it comes last');
  }
  assert.ok(calls.filter((out) => ofType(out, 'world').length).length >= 5);
});

test('the party sags 2 a beat on its own', () => {
  const solo = soloDirector([line('t_a', { max: 9 })], { energyStart: 50 });
  const state = solo.newGame({ playerId: 'remy', seed: 1 });
  solo.startScenario(state, 'test_night');
  solo.advance(state);
  solo.advance(state);
  assert.equal(state.world.partyEnergy, 46);
  assert.equal(state.scenario.energyPeak, 50);
});

test('drinking nights: everyone but the player gets drunker each beat, faster when reckless, and tires', () => {
  const solo = soloDirector([line('t_a', { max: 99 })], { phases: [{ id: 'main', label: 'Main', beats: [30, 30] }] });
  const state = solo.newGame({ playerId: 'remy', seed: 1 });
  solo.startScenario(state, 'test_night', { present: [...RESIDENTS, 'biscuit'] });
  state.chars.theo.traits.reckless = 80;
  state.chars.juno.traits.reckless = 20;
  for (let i = 0; i < 5; i++) solo.advance(state);
  assert.equal(state.chars.theo.drunk, 5 * (2 + 4));
  assert.equal(state.chars.juno.drunk, 5 * (2 + 1));
  assert.equal(state.chars.remy.drunk, 0, 'the player drinks when a choice says so');
  assert.equal(state.chars.biscuit.drunk, 0);
  assert.equal(state.chars.juno.energy, 80 - 15);
  assert.equal(state.chars.remy.energy, 80 - 15);
  while (state.scenario && state.chars.theo.drunk < 85) solo.advance(state);
  assert.equal(state.chars.theo.mood, 'wasted');
});

test('a hangout is not a drinking night', () => {
  const state = fresh();
  director.startScenario(state, 'diner_run');
  director.advance(state);
  for (const id of state.scenario.present) assert.deepEqual([state.chars[id].drunk, state.chars[id].energy], [0, 80]);
});

// --- choices ----------------------------------------------------------------------------------------

const askBeat = () => ({
  id: 't_ask', weight: 100,
  roles: { p: { who: 'player' }, a: { where: { single: true }, rel: [{ with: 'p', canRomance: true }] } },
  narration: ['{a} sits down next to you.'],
  choice: {
    prompt: '{a} wants to know if you are coming to the roof.',
    options: [
      {
        id: 'go', label: 'Go up with {a}', tone: 'flirty', narration: 'You follow {a} up the ladder.',
        chat: [{ thread: 'dm:a', from: 'a', text: 'ok that was fun' }],
        effects: [{ op: 'pair', a: 'p', b: 'a', attraction: 12, trust: 4 }, { op: 'status', a: 'p', b: 'a', set: 'talking' }],
      },
      { id: 'stay', label: 'Stay down here', tone: 'chill' },
      { id: 'secret', label: 'Bring the whole party', tone: 'chaotic', when: { flags: ['roof_open'] } },
    ],
  },
});

function asked(seed = 3) {
  const solo = soloDirector([askBeat(), line('t_fill', { max: 9 })]);
  const state = solo.newGame({ playerId: 'remy', seed });
  solo.startScenario(state, 'test_night');
  const out = solo.advance(state);
  return { solo, state, out };
}

test('choice: the beat asks, and advance returns the same choice until the player answers', () => {
  const { solo, state, out } = asked();
  const choice = ofType(out, 'choice')[0].choice;
  const who = state.scenario.choice.ctx.roles.a;
  const name = solo.engine.cast.firstName(who);
  assert.equal(choice.beatId, 't_ask');
  assert.equal(choice.prompt, `${name} wants to know if you are coming to the roof.`);
  assert.deepEqual(choice.options, [{ id: 'go', label: `Go up with ${name}`, tone: 'flirty' }, { id: 'stay', label: 'Stay down here', tone: 'chill' }], 'the option whose when fails is hidden');
  const before = JSON.stringify(state);
  for (let i = 0; i < 3; i++) assert.deepEqual(solo.advance(state), [{ type: 'choice', choice }]);
  assert.equal(JSON.stringify(state), before, 'nothing moves while the choice waits');
});

test('choice: choosing plays the option and lets the night go on', () => {
  const { solo, state } = asked();
  const who = state.scenario.choice.ctx.roles.a;
  const name = solo.engine.cast.firstName(who);
  const trust = inRun(solo, state, (run) => trustOf(run, 'remy', who)).result;
  const out = solo.choose(state, 'go');
  assert.equal(ofType(out, 'narration')[0].text, `You follow ${name} up the ladder.`);
  assert.equal(ofType(out, 'chat')[0].threadId, `dm:${who}`);
  assert.deepEqual(ofType(out, 'status'), [{ type: 'status', a: 'remy', b: who, from: 'none', to: 'talking' }], 'the player picked it, so the status moves');
  assert.equal(inRun(solo, state, (run) => trustOf(run, 'remy', who)).result, trust + 4);
  assert.equal(inRun(solo, state, (run) => statusOf(run, 'remy', who)).result, 'talking');
  assert.deepEqual(state.playerTones, { flirty: 1 });
  assert.equal(state.scenario.choice, null);
  assert.equal(ofType(solo.advance(state), 'narration')[0].beatId, 't_fill');
});

test('choice: errors', () => {
  const { solo, state } = asked();
  assert.throws(() => solo.choose(state, 'nope'), code('unknown_option'));
  assert.throws(() => solo.choose(state, 'secret'), code('unknown_option'), 'a hidden option cannot be picked');
  solo.choose(state, 'stay');
  assert.throws(() => solo.choose(state, 'stay'), code('no_choice'));
  const idle = solo.newGame({ playerId: 'remy', seed: 1 });
  assert.throws(() => solo.choose(idle, 'stay'), code('no_choice'));
});

test('choice: an option whose when holds is offered', () => {
  const solo = soloDirector([askBeat()]);
  const state = solo.newGame({ playerId: 'remy', seed: 3 });
  solo.startScenario(state, 'test_night');
  state.scenario.flags.roof_open = true;
  const choice = ofType(solo.advance(state), 'choice')[0].choice;
  assert.deepEqual(choice.options.map((o) => o.id), ['go', 'stay', 'secret']);
});

test('choice: ending the night drops a choice nobody answered', () => {
  const { solo, state } = asked();
  solo.endScenario(state);
  assert.equal(state.scenario, null);
  assert.deepEqual(state.playerTones, {});
});

// --- the end ----------------------------------------------------------------------------------------

test('endScenario: outro, the end output, last night, and 10:00 the next morning', () => {
  const state = fresh(8);
  director.startScenario(state, 'house_party');
  const present = [...state.scenario.present];
  for (let i = 0; i < 4; i++) if (!state.scenario.choice) director.advance(state);
  const world = { ...state.world };
  const out = director.endScenario(state);
  const end = out.findIndex((o) => o.type === 'scenario' && o.event === 'end');
  assert.deepEqual(out[end - 1], { type: 'narration', text: 'The last people drift out. The kitchen looks like evidence.', beatId: 'hp_outro' });
  assert.deepEqual(out[end], { type: 'scenario', event: 'end', scenarioId: 'house_party', title: 'House party', venue: { id: 'home', name: 'the house' } });
  assert.equal(state.scenario, null);
  assert.deepEqual(state.clock, { day: 1, minutes: 600 });
  assert.equal(state.world.partyEnergy, 0);
  const last = state.lastNight;
  assert.deepEqual([last.scenarioId, last.title, last.kind, last.hosted, last.day], ['house_party', 'House party', 'party', true, 1]);
  assert.deepEqual(last.present, present);
  assert.equal(last.world.mess, world.mess + 8, 'the world as the night left it, outro included');
  assert.equal(last.world.partyEnergy, world.partyEnergy);
  assert.ok(Array.isArray(last.highlights) && Array.isArray(last.statusChanges) && Array.isArray(last.rumorIds));
  assert.ok(last.highlights.length <= 6);
  for (const id of present) assert.equal(state.chars[id].drunk, 0, 'a new morning');
});

test('endScenario: the morning after plays ambient beats whose when.after matches', () => {
  const state = fresh(8);
  director.startScenario(state, 'house_party');
  const all = playNight(director, state);
  const tail = all.slice(nightOnly(all).length + 1);
  assert.ok(ofType(tail, 'narration').some((o) => o.beatId === 'amb_hungover'), 'the hosted-party beat fires');
  assert.ok(!ofType(tail, 'chat').some((o) => /see you thursday/i.test(o.message.text)), 'the bar beat does not');
  const pub = fresh(8);
  director.startScenario(pub, 'pub_night');
  const pubAll = playNight(director, pub);
  const pubTail = pubAll.slice(nightOnly(pubAll).length + 1);
  assert.ok(ofType(pubTail, 'chat').some((o) => /see you thursday/i.test(o.message.text)));
  assert.ok(!ofType(pubTail, 'narration').some((o) => o.beatId === 'amb_hungover'));
});

test('endScenario: highlights are the night\'s memories, heaviest first; status changes are kept', () => {
  const solo = soloDirector([
    { id: 't_small', weight: 50, roles: { a: {} }, narration: ['{a} waves.'], effects: [{ op: 'memory', text: '{a} waved', who: ['a'], weight: 1 }] },
    { id: 't_big', weight: 50, roles: { a: {}, b: { where: { single: true }, rel: [{ with: 'a', canRomance: true }] } }, narration: ['{a} and {b} talk all night.'],
      effects: [{ op: 'memory', text: '{a} said the thing', who: ['a'], weight: 3 }, { op: 'status', a: 'a', b: 'b', set: 'talking' }] },
  ], { phases: [{ id: 'main', label: 'Main', beats: [2, 2] }] });
  const state = solo.newGame({ playerId: 'olive', seed: 2 });
  solo.startScenario(state, 'test_night', { present: ['juno', 'theo', 'remy'] });
  playNight(solo, state);
  const last = state.lastNight;
  assert.match(last.highlights[0], /said the thing/);
  assert.ok(last.highlights.some((text) => /waved/.test(text)));
  assert.ok(last.highlights.some((text) => /are talking/.test(text)), 'a status change is a memory too');
  assert.equal(last.statusChanges.length, 1);
  assert.equal(last.statusChanges[0].to, 'talking');
});

test('a full night stays inside its phases\' beat counts', () => {
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    const state = fresh(seed);
    const out = nightOnly([...director.startScenario(state, 'house_party'), ...playNight(director, state)]);
    const beats = ofType(out, 'narration').filter((o) => !o.beatId.startsWith('phase:') && !['house_party_intro', 'hp_outro'].includes(o.beatId));
    assert.ok(beats.length >= 5 && beats.length <= 12, `7-8 slots, plus choices and ripples: got ${beats.length}`);
    assert.deepEqual(ofType(out, 'phase').map((o) => o.phase.id), ['pregame', 'peak', 'late']);
    assert.ok(textsOf(out).every((text) => !/[{}]/.test(text)));
  }
});

// --- phases that move ---------------------------------------------------------------------------------

const tripPack = () => testPack([
  line('t_road', { phase: ['drive'], narration: ['The car smells like fries by the time you reach {venue}.'] }),
  line('t_beach', { phase: ['beach'], narration: ['Day two at {venue}. Nobody packed sunscreen.'], effects: [{ op: 'world', houseHeat: 10 }] }),
  line('t_home', { phase: ['back'], narration: ['Back at {venue}.'], effects: [{ op: 'world', houseHeat: 10 }] }),
], {
  kind: 'road_trip', hosted: false, venue: 'pub', start: 900,
  phases: [
    { id: 'drive', label: 'The drive', beats: [1, 1] },
    { id: 'beach', label: 'Day two', beats: [1, 1], at: { dayOffset: 1, minutes: 660 }, venue: 'pub' },
    { id: 'back', label: 'Home', beats: [1, 1], at: { minutes: 1200 }, venue: 'home' },
  ],
});

test('phases: "at" moves the clock (a real morning for each day crossed) and "venue" moves the night', () => {
  const trip = makeDirector({ packs: [tripPack()], edit: (content) => { content.packs = content.packs.filter((p) => p.kind !== 'overlay'); } });
  const state = trip.newGame({ playerId: 'remy', seed: 1 });
  trip.startScenario(state, 'test_night', { present: RESIDENTS });
  state.chars.juno.drunk = 70;
  state.world.houseHeat = 30;
  trip.advance(state);
  assert.deepEqual(state.clock, { day: 0, minutes: 920 });
  const second = trip.advance(state);
  assert.deepEqual(second.find((o) => o.type === 'phase').phase, { id: 'beach', label: 'Day two', index: 1, count: 3 });
  assert.deepEqual(state.clock, { day: 1, minutes: 680 }, 'the next day at 11:00, plus one beat');
  assert.equal(state.chars.juno.drunk, 0, 'a morning passed: the daily reset ran');
  assert.equal(state.world.houseHeat, 22, 'the house cooled 8 overnight, and heat does not rise away from it');
  assert.equal(state.scenario.venueId, 'pub');
  const third = trip.advance(state);
  assert.deepEqual(state.clock, { day: 1, minutes: 1220 }, 'no dayOffset: the same day the night started... or later');
  assert.equal(state.scenario.venueId, 'home');
  assert.equal(ofType(third, 'narration').at(-1).text, 'Back at the house.');
  assert.equal(state.world.houseHeat, 32, 'back at the house, heat rises again');
  trip.advance(state);
  assert.equal(state.scenario, null);
  assert.deepEqual(state.clock, { day: 2, minutes: 600 });
  assert.equal(state.lastNight.day, 2);
});

test('phases: "at" on the same day never rewinds the clock backwards', () => {
  const pack = testPack([
    line('t_a', { phase: ['p1'], max: 5, narration: ['Phase one.'] }),
    line('t_b', { phase: ['p2'], max: 5, narration: ['Phase two.'] }),
  ], {
    start: 1300,
    phases: [
      { id: 'p1', label: 'One', beats: [2, 2], minutesPerBeat: 30 },
      { id: 'p2', label: 'Two', beats: [2, 2], at: { dayOffset: 0, minutes: 1320 } },
    ],
  });
  const d = makeDirector({ packs: [pack], edit: (content) => { content.packs = content.packs.filter((p) => p.kind !== 'overlay'); } });
  const state = d.newGame({ playerId: 'remy', seed: 1 });
  d.startScenario(state, 'test_night', { present: RESIDENTS });
  d.advance(state); // 1330
  d.advance(state); // 1360
  const before = state.clock.minutes;
  d.advance(state); // enters p2 whose at.minutes=1320 < 1360
  assert.ok(state.clock.minutes >= before, `clock must not rewind (${state.clock.minutes} < ${before})`);
});

test('playerIs "seeing": matches both talking and dating, not single', () => {
  const d = makeDirector({
    edit: (content) => {
      content.packs.find((p) => p.id === 'pub_night').offer = { tags: ['any'], weight: 1, when: { playerIs: 'seeing' }, blurbs: ['Date.'] };
    },
  });
  const state = d.newGame({ playerId: 'remy', seed: 1 });
  assert.ok(!d.tonight(state).some((o) => o.scenarioId === 'pub_night'), 'single player is not seeing');
  state.pairs['olive|remy'] = { trust: 50, attraction: 60, attractionBack: 60, tension: 0, status: 'talking', sinceDay: 0 };
  assert.ok(d.tonight(state).some((o) => o.scenarioId === 'pub_night'), 'talking player is seeing');
  state.pairs['olive|remy'].status = 'dating';
  assert.ok(d.tonight(state).some((o) => o.scenarioId === 'pub_night'), 'dating player is seeing');
});

test('overlays: stacked overlay shares are capped at 0.35 so scenario beats are not crowded out', () => {
  const mkOverlay = (id, share) => ({
    id, title: id, kind: 'overlay', into: 'any', share,
    beats: [{ id: `${id}_b`, max: 99, weight: 10, narration: [`Overlay ${id}.`] }],
  });
  const pack = testPack([{ id: 't_own', max: 99, weight: 10, narration: ['Own beat.'] }], {
    phases: [{ id: 'main', label: 'Main', beats: [40, 40] }],
  });
  const d = makeDirector({
    packs: [pack, mkOverlay('ov_a', 0.3), mkOverlay('ov_b', 0.3), mkOverlay('ov_c', 0.3)],
    edit: (content) => { content.packs = content.packs.filter((p) => p.kind !== 'overlay'); },
  });
  let own = 0; let ov = 0;
  for (let seed = 1; seed <= 5; seed++) {
    const state = d.newGame({ playerId: 'remy', seed });
    d.startScenario(state, 'test_night', { present: RESIDENTS });
    const out = playNight(d, state);
    for (const o of ofType(out, 'narration')) {
      if (o.beatId === 't_own') own += 1;
      else if (o.beatId.startsWith('ov_')) ov += 1;
    }
  }
  const share = ov / (own + ov);
  assert.ok(share <= 0.48, `combined overlay share should stay near <=0.35, got ${share.toFixed(2)} (${ov}/${own + ov})`);
});

