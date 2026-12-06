import test from 'node:test';
import assert from 'node:assert/strict';
import { answerPendingRipples, raiseOnce, raiseRipple, RIPPLE, RIPPLE_TAGS, touchPair } from '../director-core.mjs';
import { makeDirector, soloDirector, inRun, playNight, nightOnly, ofType, HUMANS, RESIDENTS } from './fixtures.mjs';

const filler = (extra = {}) => ({ id: 't_fill', max: 99, narration: ['The night goes on.'], ...extra });
const long = { phases: [{ id: 'early', label: 'Early', beats: [20, 20] }, { id: 'last', label: 'Last', beats: [2, 2], narration: ['Lights on.'] }] };
const beatIds = (out) => ofType(out, 'narration').map((o) => o.beatId);
const ripples = (out) => ofType(out, 'ripple').map((o) => o.tag);

function night(beats, { extra = long, present = [...RESIDENTS, 'dex', 'kit'], playerId = 'remy', seed = 3 } = {}) {
  const director = soloDirector(beats, extra);
  const state = director.newGame({ playerId, seed });
  director.startScenario(state, 'test_night', { present });
  return { director, state };
}

test('the five ripple tags are the gameplay tags', () => {
  assert.deepEqual(RIPPLE_TAGS, ['Event.KelseyHouseWarning', 'Event.CrowdSurge', 'Event.CrossGroupClash', 'Event.SpontaneousRoadTrip', 'Event.GrizzlyChaos']);
});

// --- Event.KelseyHouseWarning -----------------------------------------------------------------------

test('house warning: hosted and houseHeat at 65, once a night, answered by the next beat', () => {
  const { director, state } = night([filler(), { id: 't_warn', ripple: RIPPLE.houseWarning, roles: { h: { who: 'host' } }, narration: ['{h} kills the music.'] }]);
  state.world.houseHeat = 64;
  assert.deepEqual(ripples(director.advance(state)), []);
  state.world.houseHeat = 65;
  const raised = director.advance(state);
  assert.deepEqual(ofType(raised, 'ripple'), [{ type: 'ripple', tag: 'Event.KelseyHouseWarning', reason: 'houseHeat at 65' }]);
  assert.deepEqual(beatIds(raised), ['t_fill'], 'raised after the beat');
  const answered = director.advance(state);
  assert.deepEqual(beatIds(answered), ['t_warn'], 'the scenario\'s own answer comes first');
  assert.equal(ofType(answered, 'narration')[0].text, 'Olive kills the music.');
  for (let i = 0; i < 5; i++) assert.deepEqual(ripples(director.advance(state)), [], 'once a night');
});

test('house warning: with no answer of its own the night borrows one from the ripple packs', () => {
  const { director, state } = night([filler()]);
  state.world.houseHeat = 70;
  director.advance(state);
  assert.deepEqual(beatIds(director.advance(state)), ['rip_house_warning']);
});

test('house warning: an answer that cannot be cast falls through to the ripple packs', () => {
  const beats = [filler(), { id: 't_warn', ripple: RIPPLE.houseWarning, roles: { h: { who: 'host', where: { present: true } } }, narration: ['{h} kills the music.'] }];
  const { director, state } = night(beats, { playerId: 'olive', present: ['remy', 'juno'] });
  state.world.houseHeat = 70;
  director.advance(state);
  assert.deepEqual(beatIds(director.advance(state)), ['rip_house_warning'], 'the player owns the house and the partner, who would speak for it, is out');
  const home = night(beats, { playerId: 'olive', present: ['remy', 'juno', 'pax'] });
  home.state.world.houseHeat = 70;
  home.director.advance(home.state);
  assert.equal(ofType(home.director.advance(home.state), 'narration')[0].text, 'Pax kills the music.');
});

test('house warning: at 85 the flag shutdown is set and the night jumps to its last phase', () => {
  const { director, state } = night([filler()]);
  state.world.houseHeat = 85;
  const out = director.advance(state);
  assert.deepEqual(ripples(out), ['Event.KelseyHouseWarning']);
  assert.equal(state.scenario.flags.shutdown, true);
  assert.deepEqual(ofType(out, 'phase').map((o) => o.phase), [{ id: 'last', label: 'Last', index: 1, count: 2 }]);
  assert.deepEqual(beatIds(out), ['t_fill', 'phase:last']);
  assert.equal(state.scenario.beatsLeft, 2);
  const rest = nightOnly(playNight(director, state));
  assert.ok(beatIds(rest).length <= 2, 'two beats left, then it is over');
  assert.equal(state.scenario, null);
});

test('house warning: after a shutdown the view counts only the beats the night can still play', () => {
  const { director, state } = night([filler()]);
  assert.deepEqual(pick(director.view(state).scenario), { beat: 0, beatsTotal: 22 });
  director.advance(state);
  assert.deepEqual(pick(director.view(state).scenario), { beat: 1, beatsTotal: 22 });
  state.world.houseHeat = 85;
  director.advance(state);
  assert.equal(state.scenario.flags.shutdown, true);
  assert.deepEqual(pick(director.view(state).scenario), { beat: 2, beatsTotal: 4 }, 'two played, two left in the last phase');
  let last = null;
  for (let guard = 0; guard < 50 && state.scenario; guard++) {
    const { beat, beatsTotal } = director.view(state).scenario;
    assert.ok(beat <= beatsTotal, `beat ${beat} of ${beatsTotal}`);
    last = { beat, beatsTotal };
    director.advance(state);
  }
  assert.equal(state.scenario, null);
  assert.equal(last.beat, last.beatsTotal, 'the last beat before the outro is the last of the total');
});

test('an end effect: the view\'s total is the beats played, and grows with an encore', () => {
  const ender = { id: 't_end', weight: 100, narration: ['Somebody turns the lights on.'], effects: [{ op: 'end' }] };
  const { director, state } = night([ender]);
  director.advance(state);
  assert.deepEqual(pick(director.view(state).scenario), { beat: 1, beatsTotal: 1 });
  const raised = night([{ ...ender, effects: [{ op: 'end' }, { op: 'ripple', tag: RIPPLE.roadTrip }] }]);
  raised.director.advance(raised.state);
  assert.deepEqual(pick(raised.director.view(raised.state).scenario), { beat: 1, beatsTotal: 1 });
  raised.director.advance(raised.state);
  assert.deepEqual(pick(raised.director.view(raised.state).scenario), { beat: 2, beatsTotal: 2 }, 'the encore that answered the ripple');
});

const pick = ({ beat, beatsTotal }) => ({ beat, beatsTotal });

// The planner's wary yes is on one condition (approval.conditions: one_warning), and the engine keeps it.
test('house warning: with the flag owner_wary the first warning ends the party once its answer has played', () => {
  const warn = { id: 't_warn', ripple: RIPPLE.houseWarning, roles: { h: { who: 'host' } }, narration: ['{h} kills the music.'] };
  const { director, state } = night([filler(), warn]);
  state.scenario.flags.owner_wary = true;
  state.world.houseHeat = 66;
  const raised = director.advance(state);
  assert.deepEqual(ripples(raised), ['Event.KelseyHouseWarning']);
  assert.equal(state.scenario.flags.shutdown, undefined, 'not before the warning has been seen');
  const answered = director.advance(state);
  assert.deepEqual(beatIds(answered), ['t_warn', 'phase:last'], 'the warning, then straight to the last phase');
  assert.equal(state.scenario.flags.shutdown, true);
  assert.ok(beatIds(nightOnly(playNight(director, state))).length <= 2, 'what is left of the last phase, then it is over');

  const calm = night([filler(), warn]);
  calm.state.world.houseHeat = 66;
  calm.director.advance(calm.state);
  calm.director.advance(calm.state);
  assert.equal(calm.state.scenario.flags.shutdown, undefined, 'without the condition a warning at 66 is only a warning');
});

test('house warning: never away from a hosted night', () => {
  const director = makeDirector();
  const state = director.newGame({ playerId: 'remy', seed: 3 });
  director.startScenario(state, 'pub_night');
  state.world.houseHeat = 95;
  const out = nightOnly(playNight(director, state));
  assert.ok(!ripples(out).includes('Event.KelseyHouseWarning'));
});

// --- Event.CrowdSurge -------------------------------------------------------------------------------

test('crowd surge: partyEnergy at 85 with twelve or more there, once a night', () => {
  const { director, state } = night([filler()], { present: HUMANS });
  state.world.partyEnergy = 86; // sags 2 before the check
  assert.deepEqual(ripples(director.advance(state)), []);
  state.world.partyEnergy = 87;
  const out = director.advance(state);
  assert.deepEqual(ofType(out, 'ripple'), [{ type: 'ripple', tag: 'Event.CrowdSurge', reason: 'partyEnergy at 85' }]);
  assert.deepEqual(beatIds(director.advance(state)), ['rip_surge']);
  state.world.partyEnergy = 100;
  assert.deepEqual(ripples(director.advance(state)), []);
});

test('crowd surge: eleven is not a crowd', () => {
  const { director, state } = night([filler()], { present: HUMANS.slice(0, 11) });
  state.world.partyEnergy = 100;
  assert.deepEqual(ripples(director.advance(state)), []);
});

// --- Event.CrossGroupClash --------------------------------------------------------------------------

const clashBeat = (tension, extra = {}) => ({
  id: 't_clash', weight: 100, max: 99,
  roles: { a: { who: 'group:home_crew', where: { resident: true } }, b: { who: 'group:dex_crew' } },
  narration: ['{a} and {b} get into it.'],
  effects: [{ op: 'pair', a: 'a', b: 'b', tension }],
  ...extra,
});

test('cross-group clash: a tension rise of 8 between people of different groups, once a night', () => {
  const { director, state } = night([clashBeat(8)], { present: ['juno', 'kit'] });
  const out = director.advance(state);
  assert.deepEqual(ripples(out), ['Event.CrossGroupClash']);
  assert.match(ofType(out, 'ripple')[0].reason, /^tension between (Juno and Kit|Kit and Juno)$/);
  const answer = director.advance(state);
  assert.deepEqual(beatIds(answer), ['rip_clash']);
  assert.equal(ofType(answer, 'narration')[0].text, 'It splits down the middle: Juno on one side, Kit on the other, and nobody remembers how it started.');
  assert.deepEqual(ripples(director.advance(state)), [], 'once a night');
});

test('cross-group clash: the answering beat is about the two who clashed', () => {
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    const { director, state } = night([clashBeat(9)], { present: [...RESIDENTS, 'wren', 'lark', 'kit', 'sam_dex'], seed });
    const first = ofType(director.advance(state), 'narration')[0].text;
    const [, a, b] = /^(\w+) and (\w+) get into it\.$/.exec(first);
    const answer = ofType(director.advance(state), 'narration')[0].text;
    assert.ok(answer.includes(`${a} on one side, ${b} on the other`), `${answer} should be about ${a} and ${b}`);
  }
});

test('cross-group clash: a smaller rise does nothing, unless it tips into beef', () => {
  const small = night([clashBeat(7)], { present: ['juno', 'kit'] });
  assert.deepEqual(ripples(small.director.advance(small.state)), []);
  const tipping = night([clashBeat(4)], { present: ['juno', 'kit'] });
  inRun(tipping.director, tipping.state, (run) => { touchPair(run, 'juno', 'kit').tension = 66; });
  const out = tipping.director.advance(tipping.state);
  assert.deepEqual(ofType(out, 'status'), [{ type: 'status', a: 'juno', b: 'kit', from: 'none', to: 'beef' }]);
  assert.deepEqual(ripples(out), ['Event.CrossGroupClash'], 'new beef across groups');
});

test('cross-group clash: not inside one group, and not with someone who is not there', () => {
  const same = night([clashBeat(12, { roles: { a: { where: { resident: true } }, b: { who: 'group:home_crew' } } })], { present: ['juno', 'theo'] });
  assert.deepEqual(ripples(same.director.advance(same.state)), []);
  const away = night([clashBeat(12, { roles: { a: { where: { resident: true } }, b: { who: 'absent', where: { group: 'dex_crew' } } } })], { present: ['juno', 'theo'] });
  assert.deepEqual(ripples(away.director.advance(away.state)), []);
});

// --- Event.GrizzlyChaos -----------------------------------------------------------------------------

function petNights(setup) {
  let raised = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const { director, state } = night([filler()], { seed, ...setup.options });
    setup.before?.(state);
    const out = [director.advance(state), director.advance(state), director.advance(state)].flat();
    const count = ripples(out).filter((tag) => tag === RIPPLE.petChaos).length;
    assert.ok(count <= 1, 'once a night');
    raised += count;
  }
  return raised;
}

test('pet chaos: hosted, the pet there, mess at 60: one beat in five', () => {
  const messy = (state) => { state.world.mess = 60; };
  const raised = petNights({ options: { present: [...RESIDENTS, 'biscuit'] }, before: messy });
  // Three beats at 20% each: about 49% of nights.
  assert.ok(raised > 15 && raised < 45, `about 29 of 60 nights, got ${raised}`);
  assert.equal(petNights({ options: { present: RESIDENTS }, before: messy }), 0, 'no pet, no chaos');
  assert.equal(petNights({ options: { present: [...RESIDENTS, 'biscuit'] }, before: (state) => { state.world.mess = 59; } }), 0, 'not messy enough');
  assert.equal(petNights({ options: { present: [...RESIDENTS, 'biscuit'], extra: { ...long, hosted: false } }, before: messy }), 0, 'not hosted');
});

test('pet chaos: answered by the pet beat', () => {
  for (let seed = 1; seed <= 60; seed++) {
    const { director, state } = night([filler()], { seed, present: [...RESIDENTS, 'biscuit'] });
    state.world.mess = 80;
    if (!ripples(director.advance(state)).includes(RIPPLE.petChaos)) continue;
    const answer = director.advance(state);
    assert.deepEqual(beatIds(answer), ['rip_pet']);
    assert.match(ofType(answer, 'narration')[0].text, /^Biscuit takes a lap .* The Corgi has never been happier\.$/);
    return;
  }
  assert.fail('no pet chaos in 60 nights');
});

// --- Event.SpontaneousRoadTrip, and ripples by effect -----------------------------------------------

const tripBeat = (extra = {}) => ({ id: 't_trip', weight: 100, narration: ['Somebody says "beach" out loud.'], effects: [{ op: 'ripple', tag: RIPPLE.roadTrip }], ...extra });

test('road trip: only by effect, answered by the next beat', () => {
  const { director, state } = night([tripBeat(), filler()]);
  const out = director.advance(state);
  assert.deepEqual(ofType(out, 'ripple'), [{ type: 'ripple', tag: 'Event.SpontaneousRoadTrip', reason: 'beat t_trip' }]);
  const answer = director.advance(state);
  assert.equal(ofType(answer, 'chat').length, 1);
  assert.match(ofType(answer, 'chat')[0].message.text, /beach tomorrow/i);
  assert.equal(state.scenario.fired.rip_road_trip, 1);
  const rest = nightOnly(playNight(director, state));
  assert.ok(!ripples(rest).includes(RIPPLE.roadTrip), 'never on its own');
});

test('a ripple by effect is not limited to once a night', () => {
  const { director, state } = night([tripBeat({ max: 3 })]);
  const out = [director.advance(state), director.advance(state), director.advance(state), director.advance(state), director.advance(state)].flat();
  assert.ok(ripples(out).filter((tag) => tag === RIPPLE.roadTrip).length >= 2);
});

test('outside a night a ripple is answered from the ripple packs before the call returns', () => {
  const director = makeDirector({
    edit: (content) => {
      const ambient = content.packs.find((p) => p.kind === 'ambient');
      ambient.beats = [{ id: 'amb_itch', roles: { a: {} }, chat: [{ thread: 'crew', from: 'a', text: 'i need to see the ocean' }], effects: [{ op: 'ripple', tag: 'Event.SpontaneousRoadTrip' }] }];
    },
  });
  const state = director.newGame({ playerId: 'remy', seed: 2 });
  const out = director.passTime(state);
  const order = out.filter((o) => o.type === 'chat' || o.type === 'ripple').map((o) => (o.type === 'ripple' ? o.tag : o.message.text.toLowerCase()));
  assert.equal(order.length, 3);
  assert.match(order[0], /i need to see the ocean/);
  assert.equal(order[1], 'Event.SpontaneousRoadTrip');
  assert.match(order[2], /beach tomorrow/);
  assert.equal(state.scenario, null);
});

test('raiseOnce: once a night during a night, once a call outside one', () => {
  const { director, state } = night([filler()]);
  const inNight = inRun(director, state, (run) => [raiseOnce(run, RIPPLE.crowdSurge, 'test'), raiseOnce(run, RIPPLE.crowdSurge, 'test')]);
  assert.deepEqual(inNight.result, [true, false]);
  assert.equal(inRun(director, state, (run) => raiseOnce(run, RIPPLE.crowdSurge, 'test')).result, false, 'still the same night');
  const idle = director.newGame({ playerId: 'remy', seed: 1 });
  const first = inRun(director, idle, (run) => [raiseOnce(run, RIPPLE.crowdSurge, 'a'), raiseOnce(run, RIPPLE.crowdSurge, 'b'), run.ripples.length]);
  assert.deepEqual(first.result, [true, false, 1]);
  assert.equal(inRun(director, idle, (run) => raiseOnce(run, RIPPLE.crowdSurge, 'c')).result, true, 'a new call');
  const twice = inRun(director, idle, (run) => { raiseRipple(run, RIPPLE.roadTrip, 'x'); raiseRipple(run, RIPPLE.roadTrip, 'y'); return run.ripples.length; });
  assert.equal(twice.result, 1, 'one answer per tag per call');
  assert.equal(ofType(twice.out, 'ripple').length, 2);
});

test('ripples are logged', () => {
  const { director, state } = night([tripBeat()]);
  director.advance(state);
  assert.ok(state.log.some((entry) => entry.kind === 'ripple' && entry.text.startsWith('Event.SpontaneousRoadTrip')));
});

// --- a ripple with no beat left to answer it --------------------------------------------------------

const short = { phases: [{ id: 'only', label: 'Only', beats: [2, 2] }] };
const lastBeatTrip = () => ({ id: 't_trip', weight: 100, when: { clock: [1300, 9999] }, narration: ['Somebody says "beach" out loud.'], effects: [{ op: 'ripple', tag: RIPPLE.roadTrip }] });

test('a ripple raised by the last beat of the night gets one more beat for its answer', () => {
  // The pack starts at 1260 and a beat is 20 minutes: t_trip can only be the second, last beat.
  const { director, state } = night([filler(), lastBeatTrip()], { extra: short });
  assert.deepEqual(beatIds(director.advance(state)), ['t_fill']);
  const last = director.advance(state);
  assert.deepEqual(beatIds(last), ['t_trip']);
  assert.deepEqual(ripples(last), [RIPPLE.roadTrip]);
  assert.equal(state.scenario.beatsLeft, 0);
  const encore = director.advance(state);
  assert.ok(state.scenario, 'the night is still on');
  assert.match(ofType(encore, 'chat')[0].message.text, /beach tomorrow/i);
  assert.equal(state.scenario.fired.rip_road_trip, 1);
  assert.deepEqual([state.scenario.encores, state.scenario.beatCount, state.scenario.phaseBeats], [1, 3, [3]]);
  assert.equal(state.clock.minutes, 1260 + 3 * 20, 'the extra beat takes its time like any other');
  const end = director.advance(state);
  assert.deepEqual(ofType(end, 'scenario').map((o) => o.event), ['end']);
  assert.equal(state.scenario, null);
});

test('extra beats are for ripple answers only, and a night gets three at most', () => {
  // Every answer raises the ripple again: without a limit the night would never end.
  const again = { id: 't_again', ripple: RIPPLE.roadTrip, max: 99, narration: ['And then somebody says "springs".'], effects: [{ op: 'ripple', tag: RIPPLE.roadTrip }] };
  const { director, state } = night([filler(), lastBeatTrip(), again], { extra: short });
  const out = playNight(director, state);
  assert.deepEqual(beatIds(nightOnly(out)), ['t_fill', 't_trip', 't_again', 't_again', 't_again']);
  assert.equal(state.scenario, null);
  // The fourth is answered after the night, from the ripple packs, like any ripple outside one.
  const after = out.slice(out.findIndex((o) => o.type === 'scenario' && o.event === 'end'));
  assert.ok(ofType(after, 'chat').some((o) => /beach tomorrow/i.test(o.message.text)));
});

test('an `end` effect still lets a waiting ripple have its answer first', () => {
  const closing = { id: 't_close', weight: 100, narration: ['Last call, and somebody says "beach".'], effects: [{ op: 'ripple', tag: RIPPLE.roadTrip }, { op: 'end' }] };
  const { director, state } = night([closing, filler()]);
  assert.deepEqual(beatIds(director.advance(state)), ['t_close']);
  assert.equal(state.scenario.ending, true);
  assert.match(ofType(director.advance(state), 'chat')[0].message.text, /beach tomorrow/i);
  assert.ok(state.scenario);
  director.advance(state);
  assert.equal(state.scenario, null);
});

test('a ripple the outro raises is answered after the night, from the ripple packs', () => {
  const outro = { narration: ['Lights out.'], effects: [{ op: 'ripple', tag: RIPPLE.roadTrip }] };
  const { director, state } = night([filler()], { extra: { ...short, outro } });
  const out = playNight(director, state);
  const order = out.filter((o) => ['scenario', 'ripple', 'chat'].includes(o.type) && !o.message?.system)
    .map((o) => (o.type === 'scenario' ? o.event : o.type === 'ripple' ? o.tag : o.message.text.toLowerCase()));
  const end = order.indexOf('end');
  assert.equal(order[end - 1], RIPPLE.roadTrip, 'raised by the outro');
  assert.ok(order.slice(end + 1).some((text) => /beach tomorrow/.test(text)), 'answered once the night is gone');
  assert.equal(state.scenario, null);
});

test('endScenario called with a ripple still waiting answers it in the same call', () => {
  const { director, state } = night([tripBeat(), filler()]);
  director.advance(state);
  assert.equal(state.scenario.ripples.length, 1);
  const out = director.endScenario(state);
  assert.ok(ofType(out, 'chat').some((o) => /beach tomorrow/i.test(o.message.text)));
});

// An ambient beat rests at least a day once it has played. The answer to a ripple does not: the event
// can come again the same day, or at that night's party, and it has to have its scene then too.
test('outside a night the answer to a ripple does not rest a day, so the same event twice in one day is answered twice', () => {
  const director = makeDirector();
  const state = director.newGame({ playerId: 'remy', seed: 2 });
  const raise = () => ofType(inRun(director, state, (run) => { raiseRipple(run, RIPPLE.roadTrip, 'test'); answerPendingRipples(run); }).out, 'chat').length;
  assert.equal(raise(), 1);
  assert.equal(raise(), 1, 'the same event later the same day');
  assert.equal(state.cooldowns.rip_road_trip, undefined, 'nothing to wait for');
  director.startScenario(state, 'house_party');
  while (state.scenario.choice) director.choose(state, state.scenario.choice.options[0].id);
  inRun(director, state, (run) => raiseRipple(run, RIPPLE.roadTrip, 'test'));
  assert.ok(ofType(director.advance(state), 'chat').some((o) => /beach tomorrow/i.test(o.message.text)), 'and at the party that night');
});

test('outside a night the answer to a ripple still rests its own cooldownDays', () => {
  const director = makeDirector({ edit: (content) => { content.packs.find((p) => p.kind === 'ripple').beats.find((b) => b.id === 'rip_road_trip').cooldownDays = 2; } });
  const state = director.newGame({ playerId: 'remy', seed: 2 });
  const raise = () => ofType(inRun(director, state, (run) => { raiseRipple(run, RIPPLE.roadTrip, 'test'); answerPendingRipples(run); }).out, 'chat').length;
  assert.equal(raise(), 1);
  assert.equal(raise(), 0, 'resting');
  director.nextDay(state);
  assert.equal(raise(), 0, 'still resting the day after');
  director.nextDay(state);
  assert.equal(raise(), 1, 'back after two days');
});

// --- the two people a ripple is about ---------------------------------------------------------------

test('cross-group clash: the two are kept only by an answer whose filters they fit', () => {
  // The night's own answer wants `a` to live at the house and `b` to be from the other crew.
  const picky = { id: 't_split', ripple: RIPPLE.crossGroupClash, max: 9, roles: { a: { where: { resident: true } }, b: { rel: [{ with: 'a', sameGroup: false }] } }, narration: ['{a} against {b}.'] };
  for (const seed of [1, 2, 3, 4]) {
    const { director, state } = night([clashBeat(9), picky], { present: [...RESIDENTS, 'wren', 'kit'], seed });
    const [, a, b] = /^(\w+) and (\w+) get into it\.$/.exec(ofType(director.advance(state), 'narration')[0].text);
    assert.equal(ofType(director.advance(state), 'narration')[0].text, `${a} against ${b}.`);
  }
  // Swapped round when that is the way they fit.
  const swapped = { ...picky, roles: { a: { who: 'group:dex_crew' }, b: { where: { resident: true } } } };
  const { director, state } = night([clashBeat(9), swapped], { present: [...RESIDENTS, 'wren', 'kit'] });
  const [, a, b] = /^(\w+) and (\w+) get into it\.$/.exec(ofType(director.advance(state), 'narration')[0].text);
  assert.equal(ofType(director.advance(state), 'narration')[0].text, `${b} against ${a}.`);
  // And not kept at all by an answer neither of them fits.
  const strangers = { ...picky, roles: { a: { where: { resident: false } }, b: { rel: [{ with: 'a', sameGroup: true }] } } };
  const other = night([clashBeat(9), strangers], { present: [...RESIDENTS, 'wren', 'kit', 'dex', 'milo'] });
  const first = /^(\w+) and (\w+) get into it\.$/.exec(ofType(other.director.advance(other.state), 'narration')[0].text);
  const answer = /^(\w+) against (\w+)\.$/.exec(ofType(other.director.advance(other.state), 'narration')[0].text);
  assert.ok(!RESIDENTS.includes(answer[1].toLowerCase()), 'role a went to someone who fits it');
  assert.notEqual(answer[1], first[1]);
});
