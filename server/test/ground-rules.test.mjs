// The ground rules the engine itself has to hold, whatever the content does: the sober driver stays
// sober, romance stays inside the guards, the player is never narrated as doing what they did not
// pick, a non-resident player is not told they live at the house, a kept person keeps their role,
// and a ripple answer cannot keep a call going forever. Engine mechanics run on the fixtures; what
// the shipped content does with them runs on the real files.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RIDE_PROP, SOBER_MAX, answerPendingRipples, beginRun, buildCast, canRomance, castRoles, changeChar, createDirector,
  partySlot, propOf, raiseRipple, setProp, setStatus, touchPair, validateContent, whenHolds,
} from '../director-core.mjs';
import { buildIndex } from '../director/index.mjs';
import { finishRun as closeRun } from '../director/run.mjs';
import { loadAllSync } from '../content-loader.mjs';
import { simulate } from '../../tools/director/validate-content.mjs';
import * as engine from '../director-core.mjs';
import { RESIDENTS, clone, fixtureCast, fixtureContent, inRun, makeDirector, ofType, soloDirector } from './fixtures.mjs';

const real = loadAllSync();
const filler = (extra = {}) => ({ id: 't_fill', max: 99, narration: ['The night goes on.'], ...extra });
const long = { phases: [{ id: 'main', label: 'Main', beats: [12, 12] }] };
const errorsAt = (report, path) => report.errors.filter((issue) => issue.path.startsWith(path));
const warningsAt = (report, path) => report.warnings.filter((issue) => issue.path.startsWith(path));

// The real cast, optionally changed, with the real content.
function realDirector(changeCast = null, options = {}) {
  const cast = clone(real.cast);
  changeCast?.(cast);
  return createDirector({ cast, content: clone(real.content), ...options });
}

function realNight(director, playerId, seed = 5) {
  const state = director.newGame({ playerId, seed });
  director.startScenario(state, 'house_party', { present: director.engine.cast.ids });
  while (state.scenario?.choice) director.choose(state, state.scenario.choice.options[0].id);
  return state;
}

const beatOf = (director, id) => director.engine.index.beats[id];
const castReal = (director, state, id, prebound = null) => inRun(director, state, (run) => castRoles(run, beatOf(director, id).beat, prebound, beatOf(director, id).props)).result;

// ===================================================================== ground rule 5: the sober driver

test('sober driver: whoever holds ride does not drink with the room; everyone else does', () => {
  const director = soloDirector([filler()], long);
  const state = director.newGame({ playerId: 'remy', seed: 4 });
  director.startScenario(state, 'test_night', { present: [...RESIDENTS, 'dex', 'kit'] });
  assert.equal(inRun(director, state, (run) => setProp(run, 'theo', RIDE_PROP, { value: 'yes' })).result, 'yes');
  for (let i = 0; i < 8; i++) director.advance(state);
  assert.equal(state.chars.theo.drunk, 0, 'the driver stayed on seltzer');
  assert.equal(propOf({ state, eng: director.engine }, 'theo', RIDE_PROP), 'yes', 'and is still driving');
  assert.ok(state.chars.juno.drunk > SOBER_MAX && state.chars.dex.drunk > SOBER_MAX, 'the room drank');
  assert.equal(state.chars.remy.drunk, 0, 'the player drinks only when a choice says so');
});

test('sober driver: ride is never given to someone who has been drinking', () => {
  const director = soloDirector([filler()], long);
  const state = director.newGame({ playerId: 'remy', seed: 4 });
  director.startScenario(state, 'test_night', { present: [...RESIDENTS, 'dex', 'kit'] });
  const given = inRun(director, state, (run) => {
    changeChar(run, 'juno', { drunk: SOBER_MAX + 1 });
    changeChar(run, 'theo', { drunk: SOBER_MAX });
    return {
      juno: setProp(run, 'juno', RIDE_PROP, { value: 'yes' }),
      junoOneOf: setProp(run, 'juno', RIDE_PROP, { oneOf: ['the van', 'the hatchback'] }),
      theo: setProp(run, 'theo', RIDE_PROP, { value: 'yes' }),
    };
  }).result;
  assert.deepEqual(given, { juno: null, junoOneOf: null, theo: 'yes' }, `sober is drunk ${SOBER_MAX} or under`);
  assert.equal(state.scenario.props.juno?.[RIDE_PROP], undefined);
});

test('sober driver: a drink takes the keys away', () => {
  const director = soloDirector([filler()], long);
  const state = director.newGame({ playerId: 'remy', seed: 4 });
  director.startScenario(state, 'test_night', { present: [...RESIDENTS, 'dex', 'kit'] });
  inRun(director, state, (run) => setProp(run, 'theo', RIDE_PROP, { value: 'yes' }));
  inRun(director, state, (run) => changeChar(run, 'theo', { energy: -5, mood: 'happy' }));
  assert.equal(state.scenario.props.theo[RIDE_PROP], 'yes', 'nothing to do with drinking');
  inRun(director, state, (run) => changeChar(run, 'theo', { drunk: SOBER_MAX + 1 }));
  assert.equal(state.scenario.props.theo[RIDE_PROP], undefined, 'whoever drank is not driving');
  assert.equal(state.chars.theo.drunk, SOBER_MAX + 1);
});

test('sober driver: the validator wants the ride role sober and the drinking roles away from the driver', () => {
  const content = fixtureContent();
  content.packs.push({
    id: 'test_night', title: 'Test night', kind: 'party', venue: 'home', hosted: true,
    offer: { tags: [], blurbs: ['A test night.'] }, cast: { base: 'residents' },
    phases: [{ id: 'main', label: 'Main', beats: [4, 4] }],
    beats: [
      { id: 't_driver', roles: { d: { where: { drunk: [0, SOBER_MAX] } } }, narration: ['{d} is driving.'], effects: [{ op: 'prop', who: 'd', key: 'ride', value: 'yes' }] },
      { id: 't_any_driver', roles: { d: {} }, narration: ['{d} is driving.'], effects: [{ op: 'prop', who: 'd', key: 'ride', value: 'yes' }] },
      { id: 't_drunkest', roles: { a: { pick: { by: 'drunk', order: 'max' } } }, narration: ['{a} is the drunkest.'] },
      { id: 't_handed', roles: { a: {} }, narration: ['{a} takes a shot.'], effects: [{ op: 'char', who: 'a', drunk: 6 }] },
      { id: 't_safe', roles: { a: { where: { noProp: 'ride' }, pick: { by: 'drunk', order: 'max' } }, b: { where: { drunk: [30, 100] } } }, narration: ['{a} and {b} take a shot.'], effects: [{ op: 'char', who: 'b', drunk: 6 }] },
      { id: 't_sober_pick', roles: { a: { pick: { by: 'drunk', order: 'min' } } }, narration: ['{a} is the soberest.'] },
    ],
  });
  const report = validateContent(content, fixtureCast());
  const at = (id) => `packs[test_night].beats[${id}]`;
  assert.deepEqual(errorsAt(report, at('t_driver')), []);
  assert.equal(errorsAt(report, at('t_any_driver')).length, 1);
  assert.match(errorsAt(report, at('t_any_driver'))[0].message, /sober driver/);
  assert.equal(warningsAt(report, `${at('t_drunkest')}.roles.a`).length, 1, 'whoever is drunkest could be the driver');
  assert.equal(warningsAt(report, `${at('t_handed')}.roles.a`).length, 1, 'whoever is handed a drink could be the driver');
  assert.deepEqual(warningsAt(report, at('t_safe')), [], 'noProp ride, or a drunk floor above sober');
  assert.deepEqual(warningsAt(report, at('t_sober_pick')), [], 'the soberest person is not a problem');
});

test('sober driver (real content): whoever holds ride is sober after every call, for every player', () => {
  const director = realDirector();
  const { cast } = director.engine;
  let drivers = 0;
  for (const [n, playerId] of cast.eligiblePlayerIds().entries()) {
    for (const seed of [1, 2, 3]) {
      const state = director.newGame({ playerId, seed: seed * 31 + n });
      director.startScenario(state, 'house_party');
      // Name a driver early, the way the pack does, then play the night out with whatever is picked.
      if (inRun(director, state, (run) => engine.playBeatById(run, 'hp_sober_driver_called')).result) drivers += 1;
      const pick = (options) => options[(seed + n + state.scenario.beatCount) % options.length].id;
      for (let calls = 0; state.scenario && calls < 400; calls++) {
        if (state.scenario.choice) director.choose(state, pick(state.scenario.choice.options));
        else director.advance(state);
        for (const [id, props] of Object.entries(state.scenario?.props ?? {})) {
          if (props[RIDE_PROP] !== undefined) assert.ok(state.chars[id].drunk <= SOBER_MAX, `${id} holds ride at drunk ${state.chars[id].drunk} (${playerId}, seed ${seed})`);
        }
      }
    }
  }
  assert.ok(drivers >= 10, `a driver was named on ${drivers} nights`);
});

test('sober driver (real content): the driving beats and the drunkest-person beats cannot get the driver wrong', () => {
  const director = realDirector();
  const state = realNight(director, 'jason', 8);
  inRun(director, state, (run) => engine.playBeatById(run, 'hp_sober_driver_called'));
  const driver = Object.keys(state.scenario.props).find((id) => state.scenario.props[id][RIDE_PROP] !== undefined);
  assert.ok(driver, 'somebody is driving');
  // Everyone else is very drunk; the driver is the only sober person in the house.
  for (const id of state.scenario.present) if (id !== driver && id !== 'jason') state.chars[id].drunk = 90;
  for (const beatId of ['hp_keys', 'hp_pizza_math', 'hp_pool_jump', 'hp_cup_tower', 'hp_broken_glass', 'hp_kitchen_choir', 'hp_white_shirt']) {
    for (let i = 0; i < 12; i++) {
      const roles = castReal(director, clone(state), beatId);
      if (roles) assert.ok(!Object.values(roles).includes(driver), `${beatId} cast the sober driver`);
    }
  }
  const roundup = castReal(director, clone(state), 'hp_sober_driver_roundup');
  assert.equal(roundup?.d, driver, 'the roundup is the driver\'s');
  state.chars[driver].drunk = SOBER_MAX + 1;
  assert.equal(castReal(director, clone(state), 'hp_sober_driver_roundup'), null, 'a driver who drank is no driver');
  assert.equal(castReal(director, clone(state), 'rip_trip_sober_driver'), null);
});

test('sober driver: --simulate fails the run when the driver has been drinking', () => {
  // An engine that lets the driver drink: the check in the simulator is what catches it.
  const leaky = {
    ...engine,
    createDirector: (options) => {
      const director = engine.createDirector(options);
      const start = director.startScenario;
      director.startScenario = (state, id, opts) => {
        const out = start(state, id, opts);
        const who = state.scenario.present.find((other) => other !== state.playerId && director.engine.cast.isHuman(other));
        state.scenario.props[who] = { ...state.scenario.props[who], [RIDE_PROP]: 'yes' };
        state.chars[who].drunk = 40;
        return out;
      };
      return director;
    },
  };
  const lines = [];
  const result = simulate({ runs: 1, only: 'house_party', cast: clone(real.cast), content: clone(real.content), engine: leaky, log: (text) => lines.push(text), seed: 3 });
  assert.equal(result.ok, false);
  assert.match(lines.join('\n'), /^ {4}\w+: a sober driver who has been drinking, \d+x, first with seed \d+, player \w+: "\w+ holds "ride" with drunk 40"$/m);
  const honest = simulate({ runs: 1, only: 'house_party', cast: clone(real.cast), content: clone(real.content), engine, log: () => {}, seed: 3 });
  assert.equal(honest.ok, true, 'the real engine passes the same check');
});

// ============================================================== ground rule 4: romance in reactions

const flirtRule = () => ({
  target: 'explicit',
  needs: { romance: true },
  deltas: { trust: 1, drama: 1 },
  byDisposition: {
    warm: { dialogue: ['Say that again.'], thought: ['Oh no. It is working.'], mood: 'flirty', trust: 1 },
    neutral: { dialogue: ['Bold.'], thought: ['Where did that come from.'], mood: 'amused' },
    cold: { dialogue: ['Not a chance.'], thought: ['No.'], mood: 'annoyed', trust: -1 },
  },
  bystander: { warm: ['Get a room.'], neutral: ['Smooth.'], cold: ['Yikes.'] },
  otherwise: { dialogue: ['Absolutely not.'], thought: ['Not in this lifetime.'], mood: 'amused', drama: 1, bystander: ['We are not doing that tonight.'] },
  memory: '{actor} tried a line on {target} at {venue}',
});

function flirtDirector(changeCast = null) {
  return makeDirector({ edit: (content, cast) => { content.reactions.events.flirted = flirtRule(); changeCast?.(cast); } });
}

function flirtAt(director, { playerId = 'remy', actorId, targetId, seed = 1, present = [...RESIDENTS, 'dex', 'milo', 'nico', 'ivy', 'wren', 'lark', 'kit', 'biscuit'] } = {}) {
  const state = director.newGame({ playerId, seed });
  director.startScenario(state, 'house_party', { present });
  const moods = Object.fromEntries(Object.entries(state.chars).map(([id, c]) => [id, c.mood]));
  const memories = state.memories.length;
  const reaction = director.react(state, { type: 'flirted', actorId, targetId });
  return { state, reaction, moods, newMemories: state.memories.slice(memories) };
}

test('flirted: a person the guards allow answers as written, and it is remembered', () => {
  const director = flirtDirector();
  const { reaction, newMemories } = flirtAt(director, { targetId: 'nico' });
  assert.equal(reaction.speakerId, 'nico');
  assert.ok(['Say that again.', 'Bold.', 'Not a chance.'].includes(reaction.dialogue));
  assert.deepEqual(newMemories.map((m) => m.text), ['you tried a line on Nico at the house']);
});

test('flirted: a protected partner, family, someone out of romance, or someone taken answer from otherwise', () => {
  const cases = [
    ['a protected partner', flirtDirector(), { targetId: 'pax' }],
    ['the owner, protected', flirtDirector(), { targetId: 'olive' }],
    ['a sibling', flirtDirector((cast) => { cast.playerSelection.eligible = 'all_humans'; }), { playerId: 'wren', targetId: 'lark' }],
    ['noRomanceIds', flirtDirector((cast) => { cast.social = { noRomanceIds: ['nico'] }; }), { targetId: 'nico' }],
    ['noRomancePairs', flirtDirector((cast) => { cast.social = { noRomancePairs: [['remy', 'nico']] }; }), { targetId: 'nico' }],
    ['someone else, between a protected partner and a third person', flirtDirector(), { actorId: 'dex', targetId: 'pax' }],
    ['family, between two other people', flirtDirector(), { actorId: 'wren', targetId: 'lark' }],
  ];
  for (const [label, director, event] of cases) {
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      const { state, reaction, newMemories } = flirtAt(director, { ...event, seed });
      assert.equal(reaction.speakerId, event.targetId, `${label}: the person it was aimed at answers`);
      assert.equal(reaction.dialogue, 'Absolutely not.', label);
      assert.equal(reaction.newMood, 'amused', label);
      assert.notEqual(state.chars[event.targetId].mood, 'flirty', label);
      assert.equal(reaction.trustDelta, 0, `${label}: the rule's own numbers are for a flirt that landed`);
      assert.equal(reaction.dramaDelta, 1, label);
      assert.ok(reaction.bystanderReaction === null || reaction.bystanderReaction === 'We are not doing that tonight.', label);
      assert.deepEqual(newMemories, [], `${label}: nothing to remember`);
      assert.equal(reaction.rippleEvent, null, label);
    }
  }
});

test('flirted: someone dating a third person turns it down too', () => {
  const director = flirtDirector();
  const state = director.newGame({ playerId: 'remy', seed: 3 });
  director.startScenario(state, 'house_party', { present: [...RESIDENTS, 'nico', 'ivy'] });
  inRun(director, state, (run) => setStatus(run, 'nico', 'ivy', 'dating'));
  const reaction = director.react(state, { type: 'flirted', targetId: 'nico' });
  assert.equal(reaction.dialogue, 'Absolutely not.');
});

test('flirted: aimed at the pet, at the actor, or at nobody, nothing happens and nobody stands in', () => {
  const director = flirtDirector();
  for (const event of [{ targetId: 'biscuit' }, {}, { targetId: 'remy' }, { actorId: 'dex', targetId: 'dex' }]) {
    const { state, reaction, moods, newMemories } = flirtAt(director, event);
    assert.deepEqual(reaction, {
      speakerId: null, dialogue: null, internalThought: null, newMood: null,
      trustDelta: 0, loyaltyDelta: 0, dramaDelta: 0, houseHeatDelta: 0, partyEnergyDelta: 0, campusRepDelta: 0,
      bystanderId: null, bystanderReaction: null, rippleEvent: null,
    }, JSON.stringify(event));
    assert.deepEqual(Object.fromEntries(Object.entries(state.chars).map(([id, c]) => [id, c.mood])), moods, 'nobody\'s mood moved');
    assert.deepEqual(newMemories, []);
  }
});

test('flirted: the validator holds a flirty reaction to the romance guard', () => {
  const check = (change) => {
    const content = fixtureContent();
    content.reactions.events.flirted = flirtRule();
    change(content.reactions.events.flirted);
    return validateContent(content, fixtureCast()).errors.filter((issue) => issue.path.startsWith('reactions.events.flirted'));
  };
  assert.deepEqual(check(() => {}), []);
  assert.match(check((rule) => { delete rule.needs; delete rule.otherwise; })[0].message, /flirty needs "needs": \{ "romance": true \}/);
  assert.match(check((rule) => { rule.target = 'nearest'; })[0].message, /target must be "explicit"/);
  assert.match(check((rule) => { delete rule.otherwise; })[0].message, /is required with "needs"/);
  assert.match(check((rule) => { rule.otherwise.mood = 'flirty'; })[0].message, /never flirty/);
});

test('flirted (real content): every guard turns it down, and a flirt at the dog goes nowhere', () => {
  const widened = realDirector((cast) => { cast.playerSelection.eligible = 'all_humans'; cast.social.noRomanceIds = ['sara']; });
  const { cast } = widened.engine;
  const rule = real.content.reactions.events.flirted;
  const refusals = [
    ['jason', undefined, 'taran'], ['jason', undefined, 'kelsey'], ['taran', undefined, 'somaya'],
    ['melanie', undefined, 'lianna'], ['jason', undefined, 'sara'], ['jason', 'chance', 'taran'], ['jason', 'melanie', 'lianna'],
  ];
  for (const [playerId, actorId, targetId] of refusals) {
    for (const seed of [1, 2, 3, 4]) {
      const state = realNight(widened, playerId, seed);
      const before = state.memories.length;
      const reaction = widened.react(state, { type: 'flirted', actorId, targetId });
      const label = `${actorId ?? playerId} -> ${targetId}`;
      assert.equal(reaction.speakerId, targetId, label);
      assert.ok(rule.otherwise.dialogue.includes(reaction.dialogue), `${label}: "${reaction.dialogue}"`);
      assert.notEqual(reaction.newMood, 'flirty', label);
      assert.deepEqual(state.memories.slice(before), [], `${label}: no "tried a line" memory`);
    }
  }
  for (const targetId of [cast.petId, undefined]) {
    const state = realNight(widened, 'jason', 2);
    const reaction = widened.react(state, { type: 'flirted', targetId });
    assert.equal(reaction.speakerId, null);
    assert.equal(reaction.dialogue, null);
  }
});

// ================================================================== ground rule 5: driving home

test('drove_home (real content): only a sober actor is thanked for driving, and only that is remembered', () => {
  const director = realDirector();
  const rule = real.content.reactions.events.drove_home;
  const lines = Object.values(rule.byDisposition).flatMap((by) => by.dialogue);
  const sober = realNight(director, 'jason', 4);
  const thanked = director.react(sober, { type: 'drove_home' });
  assert.ok(lines.includes(thanked.dialogue), thanked.dialogue);
  assert.ok(sober.memories.some((m) => m.text === 'you stayed sober and drove everyone home'));

  for (const drink of [(run) => changeChar(run, 'jason', { drunk: SOBER_MAX + 1 }), null]) {
    const state = realNight(director, 'jason', 4);
    if (drink) inRun(director, state, drink);
    else director.react(state, { type: 'joined_smoke_circle' }); // a hit in the circle costs drunk too
    assert.ok(state.chars.jason.drunk > SOBER_MAX, `drunk ${state.chars.jason.drunk}`);
    const before = state.memories.length;
    const refused = director.react(state, { type: 'drove_home' });
    assert.ok(rule.otherwise.dialogue.includes(refused.dialogue), refused.dialogue);
    assert.ok(!/sober/i.test(`${refused.dialogue} ${refused.bystanderReaction ?? ''}`), 'nobody thanks a drunk driver for staying sober');
    assert.deepEqual(state.memories.slice(before), []);
    assert.equal(refused.campusRepDelta, 0);
  }
});

// =========================================================== ground rule 4: the rival in a jealousy beat

test('rel rival: never family, never protected, never someone out of romance', () => {
  const director = makeDirector({ edit: (content, cast) => { cast.social = { noRomanceIds: ['kit'] }; } });
  const beat = (rival) => ({ roles: { b: {}, c: { rel: [{ with: 'b', ...(rival ? { rival: true } : {}) }] } } });
  const seen = { rival: new Set(), plain: new Set() };
  for (let seed = 1; seed <= 120; seed++) {
    const state = director.newGame({ playerId: 'remy', seed });
    director.startScenario(state, 'house_party', { present: [...RESIDENTS, 'dex', 'milo', 'wren', 'lark', 'kit'] });
    for (const kind of ['rival', 'plain']) {
      const roles = inRun(director, state, (run) => castRoles(run, beat(kind === 'rival'), { b: 'wren' })).result;
      seen[kind].add(roles.c);
    }
  }
  for (const banned of ['lark', 'kit', 'olive', 'pax']) assert.ok(!seen.rival.has(banned), `${banned} cast as a rival for wren`);
  assert.ok(seen.rival.size >= 3, [...seen.rival].join());
  assert.ok(seen.plain.has('lark') && seen.plain.has('kit'), 'without the filter they would be: the filter is what keeps them out');
});

test('rel rival: the validator wants one on every beat tagged jealousy', () => {
  const content = fixtureContent();
  const jealous = (rel) => ({
    id: 't_jealous', tags: ['jealousy'],
    roles: { a: {}, b: { rel: [{ with: 'a', status: ['dating'] }] }, c: { rel: [{ with: 'b', ...rel }] } },
    narration: ['{b} has been laughing with {c} all night. {a} is being very normal about it.'],
  });
  content.packs.push({ id: 'test_night', title: 'T', kind: 'party', venue: 'home', offer: { tags: ['any'], blurbs: ['x', 'y', 'z'] }, phases: [{ id: 'main', label: 'Main', beats: [2, 2] }], beats: [jealous({ trust: [40, 100] })] });
  const bad = validateContent(content, fixtureCast());
  assert.match(errorsAt(bad, 'packs[test_night].beats[t_jealous].roles')[0]?.message ?? '', /needs a role with rel \{ with, rival: true \}/);
  content.packs.at(-1).beats = [jealous({ trust: [40, 100], rival: true })];
  assert.deepEqual(errorsAt(validateContent(content, fixtureCast()), 'packs[test_night].beats[t_jealous]'), []);
});

test('jealousy (real content): a sibling is never the rival, nor someone out of romance', () => {
  const widened = realDirector((cast) => { cast.social.noRomanceIds = ['somaya']; });
  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
    const state = realNight(widened, 'jason', seed);
    inRun(widened, state, (run) => { setStatus(run, 'gabe', 'melanie', 'talking'); setStatus(run, 'julia', 'chance', 'talking'); });
    for (let i = 0; i < 10; i++) {
      for (const [a, b] of [['gabe', 'melanie'], ['melanie', 'gabe'], ['chance', 'julia'], ['julia', 'chance']]) {
        const roles = castReal(widened, clone(state), 'rom_jealousy', { a, b });
        if (!roles) continue;
        assert.ok(!(roles.b === 'melanie' && roles.c === 'lianna') && !(roles.b === 'lianna' && roles.c === 'melanie'), 'sisters');
        assert.notEqual(roles.c, 'somaya', 'out of romance');
      }
    }
    const dating = realNight(widened, 'jason', seed);
    inRun(widened, dating, (run) => setStatus(run, 'jason', 'melanie', 'dating', { byPlayer: true }));
    for (let i = 0; i < 10; i++) {
      const roles = castReal(widened, clone(dating), 'rom_p_jealous');
      assert.equal(roles?.a, 'melanie');
      assert.ok(!['lianna', 'somaya'].includes(roles.c), roles.c);
    }
  }
});

// ================================================== ground rule 3: narration never says what the player did

test('rough patch (real content): only with real friction on the books, and the beat itself moves nothing', () => {
  const director = realDirector();
  const state = realNight(director, 'jason', 3);
  inRun(director, state, (run) => setStatus(run, 'jason', 'somaya', 'dating', { byPlayer: true }));
  inRun(director, state, (run) => Object.assign(touchPair(run, 'jason', 'somaya'), { tension: 0 }));
  assert.equal(castReal(director, clone(state), 'rom_p_rough_patch'), null, 'day 0, no tension: there is no rough patch');
  inRun(director, state, (run) => Object.assign(touchPair(run, 'jason', 'somaya'), { tension: 30 }));
  assert.equal(castReal(director, clone(state), 'rom_p_rough_patch')?.a, 'somaya');
  const before = clone(touchPair({ state, eng: director.engine }, 'jason', 'somaya'));
  const out = inRun(director, state, (run) => engine.playBeatById(run, 'rom_p_rough_patch', { a: 'somaya' })).out;
  assert.deepEqual(state.pairs[engine.pairKey('jason', 'somaya')], before, 'every number is on an option');
  const narration = ofType(out, 'narration').map((o) => o.text).join(' ');
  assert.doesNotMatch(narration, /two weeks|installment/);
});

test('player romance beats (real content): beat narration does not claim what the player did, said or knew', () => {
  const romance = real.content.packs.find((pack) => pack.id === 'romance_core');
  const said = /\bYou have checked\b|\bYou knew\b|\bYou and \{a\} have been having\b|something you said|you were about to|You know exactly/;
  for (const beat of romance.beats) {
    for (const text of [...(beat.narration ?? []), beat.choice?.prompt].filter(Boolean)) {
      assert.doesNotMatch(text, said, `${beat.id}: "${text}"`);
    }
  }
});

// ============================================== ground rule 3: a namesake player is never "the other one"

test('namesakes (real content): the wrong-namesake text is not about the player', () => {
  const widened = realDirector((cast) => { cast.playerSelection.eligible = 'all_humans'; });
  for (const playerId of ['rachel_main', 'rachel_dustin']) {
    for (const seed of [1, 2, 3, 4, 5]) {
      const state = realNight(widened, playerId, seed);
      assert.equal(castReal(widened, state, 'hp_wrong_namesake_text'), null, `${playerId}: the other Rachel's text story is the player's own`);
    }
  }
  let played = 0;
  for (const seed of [1, 2, 3, 4, 5]) {
    const state = realNight(widened, 'jason', seed);
    const out = inRun(widened, state, (run) => engine.playBeatById(run, 'hp_wrong_namesake_text')).out;
    const text = ofType(out, 'narration').map((o) => o.text).join(' ');
    if (text) played += 1;
    if (text) assert.match(text, /Rachel \((house crew|Dustin's crew)\) got the address/);
  }
  assert.ok(played >= 3, `played ${played} of 5`);
});

// ======================================= a player who does not live at the house is not told they do

test('a non-resident player has no house thread, and a beat that texts the house is never played for them', () => {
  const beats = [
    filler({ weight: 1 }),
    { id: 't_house', weight: 50, max: 99, roles: { a: { who: 'resident' } }, chat: [{ thread: 'house', from: 'a', text: 'cleanup at noon. everybody who lives here' }] },
    { id: 't_reply', weight: 50, max: 99, roles: { a: { who: 'resident' } }, chat: [{ thread: 'crew', from: 'a', text: 'who is on dishes', replies: [{ id: 'me', label: 'me', tone: 'kind', then: [{ thread: 'house', from: 'a', text: 'you live here, so yes' }] }] }] },
  ];
  const director = soloDirector(beats, long, { edit: (content, cast) => { cast.playerSelection.eligible = 'all_humans'; } });
  const played = (playerId) => {
    const state = director.newGame({ playerId, seed: 6 });
    const out = director.startScenario(state, 'test_night', { present: [...RESIDENTS, 'dex', 'kit'] });
    for (let i = 0; i < 12 && state.scenario; i++) out.push(...director.advance(state));
    return { state, threads: new Set(ofType(out, 'chat').map((o) => o.threadId)), texts: ofType(out, 'chat').map((o) => o.message.text.toLowerCase()) };
  };
  const guest = played('dex');
  assert.equal(guest.state.threads.house, undefined, 'the bridge does not live there');
  assert.ok(!guest.threads.has('house'));
  assert.ok(!guest.texts.some((text) => /lives here|who is on dishes/.test(text)), 'neither beat played for the guest');
  const resident = played('remy');
  assert.ok(resident.state.threads.house.members.includes('remy'));
  assert.ok(resident.texts.some((text) => /lives here/.test(text)), 'a resident gets the house chat');
  assert.deepEqual(resident.state.threads.house.members, RESIDENTS, 'the people who live there');
});

test('non-resident player (real content): "your house" and "you live here" are only ever said to someone who does', () => {
  const widened = realDirector((cast) => { cast.playerSelection.eligible = 'all_humans'; });
  const { cast } = widened.engine;
  const whenFor = (playerId, beatId, playerHost) => {
    const state = widened.newGame({ playerId, seed: 2 });
    widened.startScenario(state, 'house_party', { present: cast.ids, playerHost });
    state.scenario.flags.circle = true;
    const entry = beatOf(widened, beatId);
    return inRun(widened, state, (run) => whenHolds(run, { ...entry.beat.when, chance: undefined })).result;
  };
  assert.equal(whenFor('dustin', 'hp_your_party', true), false, 'a non-resident host');
  assert.equal(whenFor('dustin', 'hp_your_party_guest', true), true);
  assert.equal(whenFor('jason', 'hp_your_party', true), true, 'a resident host');
  assert.equal(whenFor('dustin', 'hp_circle_run_it_back', false), false);
  assert.equal(whenFor('jason', 'hp_circle_run_it_back', false), true);
  // Every line the player reads as narration or a prompt that says they live there is gated.
  const LIVES = /\byou live here\b|\byour house\b|\byour rooms?\b/i;
  for (const pack of real.content.packs) {
    for (const beat of [...(pack.beats ?? []), pack.intro, pack.outro].filter(Boolean)) {
      const texts = [...(beat.narration ?? []), beat.choice?.prompt, ...(beat.choice?.options ?? []).flatMap((o) => [o.narration, o.label])].filter(Boolean);
      if (!texts.some((text) => LIVES.test(text))) continue;
      const playerIs = [].concat(beat.when?.playerIs ?? []);
      const entry = Object.values(widened.engine.index.beats).find((e) => e.beat.id === beat.id || e.id === beat.id);
      assert.ok(playerIs.includes('resident') || playerIs.includes('owner') || entry.house, `${beat.id} tells the player they live at the house`);
    }
  }
});

// ================================================= a kept person is not handed to an earlier role

test('a kept person is held for their own role: an earlier fresh role never draws them', () => {
  const director = soloDirector([filler()], long);
  const fresh = { roles: { asker: {}, teller: {} } };
  for (let seed = 1; seed <= 150; seed++) {
    const state = director.newGame({ playerId: 'remy', seed });
    director.startScenario(state, 'test_night', { present: [...RESIDENTS, 'dex', 'kit'] });
    const teller = ['olive', 'pax', 'juno', 'theo', 'dex', 'kit'][seed % 6];
    const roles = inRun(director, state, (run) => castRoles(run, fresh, { teller })).result;
    assert.equal(roles.teller, teller, `seed ${seed}`);
    assert.notEqual(roles.asker, teller, `seed ${seed}`);
  }
});

test('a kept person who no longer fits their role is anybody\'s again', () => {
  const director = soloDirector([filler()], long);
  const beat = { roles: { asker: {}, teller: { where: { tag: 'adventurer' } } } };
  const askers = new Set();
  for (let seed = 1; seed <= 60; seed++) {
    const state = director.newGame({ playerId: 'remy', seed });
    director.startScenario(state, 'test_night', { present: [...RESIDENTS, 'dex', 'kit'] });
    const roles = inRun(director, state, (run) => castRoles(run, beat, { teller: 'juno' })).result;
    assert.equal(roles.teller, 'theo', 'juno is no adventurer: the role is cast fresh');
    askers.add(roles.asker);
  }
  assert.ok(askers.has('juno'), 'and juno can be cast for the earlier role');
});

test('a queued follow-up that lists its new role first keeps the person who started it', () => {
  const beats = [
    filler(),
    { id: 't_story', roles: { teller: {} }, narration: ['{teller} starts a story.'], effects: [{ op: 'queue', beat: 't_end', in: 1 }] },
    { id: 't_end', roles: { asker: {}, teller: {} }, narration: ['{asker} asks {teller} how it ends.'] },
  ];
  const director = soloDirector(beats, long);
  for (let seed = 1; seed <= 80; seed++) {
    const state = director.newGame({ playerId: 'remy', seed });
    director.startScenario(state, 'test_night', { present: [...RESIDENTS, 'dex', 'kit'] });
    const first = inRun(director, state, (run) => engine.playBeatById(run, 't_story')).out;
    const teller = ofType(first, 'narration')[0].text.split(' ')[0];
    const follow = ofType(director.advance(state), 'narration').find((o) => o.beatId === 't_end');
    assert.ok(follow, `seed ${seed}: the follow-up played`);
    assert.match(follow.text, new RegExp(` asks ${teller} how it ends\\.$`), `seed ${seed}: ${follow.text}`);
  }
});

// ================================================ a ripple answer cannot keep a call going forever

const LOOPS = {
  self: (pack) => { pack.beats.find((b) => b.id === 'rip_road_trip').effects = [{ op: 'ripple', tag: 'Event.SpontaneousRoadTrip' }]; },
  cycle: (pack) => {
    pack.beats.find((b) => b.id === 'rip_road_trip').effects = [{ op: 'ripple', tag: 'Event.CrowdSurge' }];
    pack.beats.find((b) => b.id === 'rip_surge').effects = [{ op: 'ripple', tag: 'Event.SpontaneousRoadTrip' }];
  },
};

test('ripple answers that raise their own tag, or go round in a circle, are content errors', () => {
  for (const [kind, change] of Object.entries(LOOPS)) {
    const content = fixtureContent();
    change(content.packs.find((pack) => pack.kind === 'ripple'));
    const errors = validateContent(content, fixtureCast()).errors.filter((issue) => /ripple answers must not go round|cannot raise its own tag/.test(issue.message));
    assert.ok(errors.length >= 1, kind);
  }
  const fine = fixtureContent();
  fine.packs.find((pack) => pack.kind === 'ripple').beats.find((b) => b.id === 'rip_road_trip').effects = [{ op: 'ripple', tag: 'Event.CrowdSurge' }];
  assert.deepEqual(validateContent(fine, fixtureCast()).errors, [], 'a chain that ends is fine');
});

test('outside a night each tag is answered once per call, even by content that loops', () => {
  for (const [kind, change] of Object.entries(LOOPS)) {
    const content = fixtureContent();
    change(content.packs.find((pack) => pack.kind === 'ripple'));
    // The validator would refuse this content; the engine must still end the call if it ever ran.
    const eng = { cast: buildCast(fixtureCast()), content, index: buildIndex(content), rewrite: null, onIssue: null, hooks: { slot: partySlot }, dayCache: new Map(), warnings: [] };
    const state = makeDirector().newGame({ playerId: 'remy', seed: 2 });
    const run = beginRun(eng, state);
    raiseRipple(run, 'Event.SpontaneousRoadTrip', 'test');
    answerPendingRipples(run);
    const out = closeRun(run);
    const trips = ofType(out, 'chat').filter((o) => /beach tomorrow/.test(o.message.text.toLowerCase()));
    assert.equal(trips.length, 1, `${kind}: one road trip answer`);
    assert.ok(ofType(out, 'ripple').length >= 2, `${kind}: the tag raised again still has its ripple output`);
  }
});

// ================================================================ canRomance, for the record

test('the static romance guard and the full one agree on the shipped cast', () => {
  const director = realDirector();
  const state = director.newGame({ playerId: 'jason', seed: 1 });
  const verdict = (a, b) => inRun(director, state, (run) => canRomance(run, a, b)).result;
  assert.equal(verdict('melanie', 'lianna'), false, 'sisters');
  assert.equal(verdict('jason', 'taran'), false, 'a protected partner');
  assert.equal(verdict('kelsey', 'taran'), true, 'the protected couple themselves');
});
