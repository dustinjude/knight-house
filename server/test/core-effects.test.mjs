import test from 'node:test';
import assert from 'node:assert/strict';
import { applyEffects, applyReply, readPair, propOf, statusOf, DirectorError } from '../director-core.mjs';
import { makeDirector, soloDirector, inRun, play, playNight, nightOnly, ofType, RESIDENTS } from './fixtures.mjs';

const issues = [];
const director = makeDirector({ onIssue: (issue) => issues.push(issue) });
const CROWD = [...RESIDENTS, 'dex', 'milo', 'kit', 'biscuit'];

function party(scenarioId = 'house_party', present = CROWD) {
  const state = director.newGame({ playerId: 'remy', seed: 11 });
  director.startScenario(state, scenarioId, { present });
  return state;
}
const idle = () => director.newGame({ playerId: 'remy', seed: 11 });
const ROLES = { a: 'juno', b: 'theo', w: 'dex', p: 'remy', d: 'biscuit' };
// One engine call that applies `effects` as a beat with those roles would.
const apply = (state, effects, extra = {}) => inRun(director, state, (run) => applyEffects(run, effects, { beatId: 'fx_test', roles: ROLES, ...extra })).out;
const pair = (state, a, b) => inRun(director, state, (run) => ({ ...readPair(run, a, b) })).result;

test('pair: trust, tension, attraction and attractionBack between two slots', () => {
  const state = party();
  const before = pair(state, 'juno', 'theo');
  apply(state, [{ op: 'pair', a: 'a', b: 'b', trust: 6, tension: 4, attraction: 9, attractionBack: -3 }]);
  const after = pair(state, 'juno', 'theo');
  assert.equal(after.trust, before.trust + 6);
  assert.equal(after.tension, before.tension + 4);
  assert.equal(after.attr.juno, before.attr.juno + 9);
  assert.equal(after.attr.theo, Math.max(0, before.attr.theo - 3));
});

test('pair: slots may be the people the engine always knows (player, owner, bridge, pet)', () => {
  const state = party();
  const before = { owner: pair(state, 'remy', 'olive').trust, pet: pair(state, 'dex', 'biscuit').trust };
  apply(state, [{ op: 'pair', a: 'player', b: 'owner', trust: 5 }, { op: 'pair', a: 'bridge', b: 'pet', trust: 3 }]);
  assert.equal(pair(state, 'remy', 'olive').trust, before.owner + 5);
  assert.equal(pair(state, 'dex', 'biscuit').trust, before.pet + 3);
});

test('status: sets a status through slots and emits it', () => {
  const state = party();
  const out = apply(state, [{ op: 'status', a: 'a', b: 'b', set: 'talking' }]);
  assert.deepEqual(ofType(out, 'status'), [{ type: 'status', a: 'juno', b: 'theo', from: 'none', to: 'talking' }]);
  assert.equal(inRun(director, state, (run) => statusOf(run, 'theo', 'juno')).result, 'talking');
});

test('char: drunk and energy are deltas clamped to 30, mood is set, traits move 5 at most', () => {
  const state = party();
  const juno = state.chars.juno;
  Object.assign(juno, { drunk: 10, energy: 50 });
  const chill = juno.traits.chill;
  apply(state, [{ op: 'char', who: 'a', drunk: 80, energy: -99, mood: 'hyped', trait: { chill: 40, reckless: -2 } }]);
  assert.equal(juno.drunk, 40);
  assert.equal(juno.energy, 20);
  assert.equal(juno.mood, 'hyped');
  assert.equal(juno.traits.chill, chill + 5);
  apply(state, [{ op: 'char', who: 'a', drunk: 30 }, { op: 'char', who: 'a', drunk: 30 }, { op: 'char', who: 'a', drunk: 30 }]);
  assert.equal(juno.drunk, 100, 'stats stay 0-100');
  assert.equal(juno.mood, 'wasted', 'past drunk 85 the mood is wasted');
  apply(state, [{ op: 'char', who: 'a', mood: 'happy' }]);
  apply(state, [{ op: 'char', who: 'a', mood: 'sparkly' }]);
  assert.equal(juno.mood, 'happy', 'a mood outside the list is ignored');
});

test('char: at drunk 85 a person is wasted, the player too, whatever the night and whatever mood the same effect sets', () => {
  const state = party();
  const juno = state.chars.juno;
  Object.assign(juno, { drunk: 60, mood: 'chill' });
  apply(state, [{ op: 'char', who: 'a', drunk: 20, mood: 'hyped' }]);
  assert.deepEqual([juno.drunk, juno.mood], [80, 'hyped'], 'under 85 the mood is whatever the effect set');
  apply(state, [{ op: 'char', who: 'a', drunk: 5, mood: 'hyped' }]);
  assert.deepEqual([juno.drunk, juno.mood], [85, 'wasted'], 'at 85 the drink wins over the mood written beside it');
  apply(state, [{ op: 'char', who: 'a', mood: 'sad' }]);
  assert.equal(juno.mood, 'sad', 'a later mood still lands: the threshold is checked when drunk changes');
  apply(state, [{ op: 'char', who: 'a', drunk: -3 }]);
  assert.deepEqual([juno.drunk, juno.mood], [82, 'sad'], 'sobering up under 85 changes nothing');

  const me = state.chars[state.playerId];
  Object.assign(me, { drunk: 70, mood: 'chill' });
  apply(state, [{ op: 'char', who: 'p', drunk: 20, mood: 'hyped' }]);
  assert.deepEqual([me.drunk, me.mood], [90, 'wasted'], 'the player is wasted at 85 like anyone (a choice moved the drunk)');

  // Between nights (no running scenario, so no per-beat drinking at all) the rule still holds.
  const quiet = party();
  quiet.scenario = null;
  apply(quiet, [{ op: 'char', who: 'a', drunk: 30 }, { op: 'char', who: 'a', drunk: 30 }, { op: 'char', who: 'a', drunk: 30 }]);
  assert.deepEqual([quiet.chars.juno.drunk, quiet.chars.juno.mood], [90, 'wasted']);
});

test('char: the pet does not drink', () => {
  const state = party();
  apply(state, [{ op: 'char', who: 'd', drunk: 20, energy: -10 }]);
  assert.equal(state.chars.biscuit.drunk, 0);
  assert.equal(state.chars.biscuit.energy, 70);
});

test('world: every stat moves, 20 at most per effect, and stays 0-100', () => {
  const state = party();
  Object.assign(state.world, { houseHeat: 10, partyEnergy: 40, campusRep: 40, mess: 15, drama: 10 });
  apply(state, [{ op: 'world', houseHeat: 5, partyEnergy: 7, campusRep: 2, mess: -4, drama: 3 }]);
  assert.deepEqual(state.world, { houseHeat: 15, partyEnergy: 47, campusRep: 42, mess: 11, drama: 13 });
  apply(state, [{ op: 'world', partyEnergy: 90, mess: -90 }]);
  assert.equal(state.world.partyEnergy, 67);
  assert.equal(state.world.mess, 0);
});

test('world: one world output per call, with the totals moved', () => {
  const state = party();
  const before = { ...state.world };
  const out = apply(state, [{ op: 'world', drama: 3 }, { op: 'world', drama: 2, mess: 1 }]);
  const world = ofType(out, 'world');
  assert.equal(world.length, 1);
  assert.deepEqual(world[0].deltas, { drama: 5, mess: 1 });
  assert.deepEqual(world[0].world, state.world);
  assert.equal(state.world.drama, before.drama + 5);
  assert.deepEqual(ofType(apply(state, [{ op: 'flag', set: 'x' }]), 'world'), [], 'nothing moved, no output');
});

test('world: houseHeat only rises while a night runs at a house', () => {
  const home = party('house_party');
  apply(home, [{ op: 'world', houseHeat: 12 }]);
  assert.equal(home.world.houseHeat, 22);
  const pub = party('pub_night', ['olive', 'juno', 'theo', 'dex']);
  apply(pub, [{ op: 'world', houseHeat: 12 }]);
  assert.equal(pub.world.houseHeat, 10, 'not at a bar');
  apply(pub, [{ op: 'world', houseHeat: -4 }]);
  assert.equal(pub.world.houseHeat, 6, 'it may still fall anywhere');
  const quiet = idle();
  apply(quiet, [{ op: 'world', houseHeat: 12, partyEnergy: 9, mess: 3 }]);
  assert.equal(quiet.world.houseHeat, 10, 'not between nights');
  assert.equal(quiet.world.partyEnergy, 0, 'partyEnergy belongs to a running night');
  assert.equal(quiet.world.mess, 18);
});

test('memory: rendered text, who, tags and a weight of 1-3', () => {
  const state = party();
  apply(state, [{ op: 'memory', text: '{a} lost a shoe in the pool at {venue}', who: ['a', 'b'], tags: ['embarrassing'], weight: 9 }]);
  const memory = state.memories.at(-1);
  assert.equal(memory.text, 'Juno lost a shoe in the pool at the house');
  assert.deepEqual(memory.who, ['juno', 'theo']);
  assert.deepEqual(memory.tags, ['embarrassing']);
  assert.equal(memory.weight, 3);
  assert.equal(memory.day, state.clock.day);
  assert.deepEqual(state.scenario.recap.highlights.at(-1), { text: memory.text, weight: 3 });
});

test('rumor: records what was seen, who it is about and who saw it', () => {
  const state = party();
  const drama = state.world.drama;
  apply(state, [{ op: 'rumor', text: '{a} and {b} disappeared together', about: ['a', 'b'], valence: -0.4, juicy: 2, witnesses: ['w'] }]);
  const rumor = state.rumors.at(-1);
  assert.equal(rumor.text, 'Juno and Theo disappeared together');
  assert.deepEqual(rumor.about, ['juno', 'theo']);
  assert.equal(rumor.valence, -0.4);
  assert.equal(rumor.juicy, 2);
  assert.deepEqual(rumor.origin, { beatId: 'fx_test', scenarioId: 'house_party', day: state.clock.day });
  assert.deepEqual(rumor.knownBy, { dex: { from: null, day: state.clock.day } });
  assert.equal(rumor.distortedFrom, null);
  assert.equal(state.world.drama, drama + 2, 'drama rises with the rumour');
  assert.deepEqual(state.scenario.recap.rumorIds, [rumor.id]);
});

test('rumor: with no witnesses given, every human role in the beat saw it', () => {
  const state = party();
  apply(state, [{ op: 'rumor', text: '{a} cried at the firepit', about: ['a'], valence: 5, juicy: 7 }]);
  const rumor = state.rumors.at(-1);
  assert.deepEqual(Object.keys(rumor.knownBy).sort(), ['dex', 'juno', 'remy', 'theo'], 'the pet does not gossip');
  assert.equal(rumor.valence, 1);
  assert.equal(rumor.juicy, 3);
});

test('flag: set and clear a scenario flag', () => {
  const state = party();
  apply(state, [{ op: 'flag', set: 'cops_called' }]);
  assert.equal(state.scenario.flags.cops_called, true);
  apply(state, [{ op: 'flag', clear: 'cops_called' }]);
  assert.equal('cops_called' in state.scenario.flags, false);
});

test('ripple: emits the ripple and holds it for the next beat', () => {
  const state = party();
  const out = apply(state, [{ op: 'ripple', tag: 'Event.SpontaneousRoadTrip' }]);
  assert.deepEqual(ofType(out, 'ripple'), [{ type: 'ripple', tag: 'Event.SpontaneousRoadTrip', reason: 'beat fx_test' }]);
  assert.deepEqual(state.scenario.ripples, [{ tag: 'Event.SpontaneousRoadTrip', about: null }]);
});

test('leave and arrive: people go and come, with a line in tonight\'s thread', () => {
  const state = party();
  const thread = state.threads[state.scenario.threadId];
  const left = apply(state, [{ op: 'leave', who: 'a' }]);
  assert.equal(state.scenario.present.includes('juno'), false);
  assert.deepEqual(ofType(left, 'chat').map((o) => [o.threadId, o.message.text, o.message.system]), [[thread.id, 'Juno left', true]]);
  assert.equal(thread.members.includes('ivy'), false);
  const came = apply(state, [{ op: 'arrive', who: 'x' }], { roles: { x: 'ivy' } });
  assert.equal(state.scenario.present.includes('ivy'), true);
  assert.equal(thread.members.includes('ivy'), true);
  assert.equal(ofType(came, 'chat')[0].message.text, 'Ivy joined');
  assert.deepEqual(apply(state, [{ op: 'arrive', who: 'x' }], { roles: { x: 'ivy' } }), [], 'already here');
  assert.deepEqual(apply(state, [{ op: 'leave', who: 'a' }]), [], 'already gone');
});

test('leave: the player never leaves on their own, and the pet leaves quietly', () => {
  const state = party();
  assert.deepEqual(apply(state, [{ op: 'leave', who: 'p' }]), []);
  assert.equal(state.scenario.present.includes('remy'), true);
  assert.deepEqual(apply(state, [{ op: 'leave', who: 'd' }]), []);
  assert.equal(state.scenario.present.includes('biscuit'), false);
});

test('moment: something the player may post later', () => {
  const state = party();
  const out = apply(state, [{ op: 'moment', caption: '{a} vs the pool', about: ['a'], risk: 'embarrassing' }]);
  const moment = state.moments.at(-1);
  assert.deepEqual(moment, { id: moment.id, caption: 'Juno vs the pool', about: ['juno'], risk: 'embarrassing', scenarioId: 'house_party', day: state.clock.day, posted: false });
  assert.deepEqual(ofType(out, 'moment'), [{ type: 'moment', moment: { id: moment.id, caption: 'Juno vs the pool', about: ['juno'], risk: 'embarrassing' } }]);
});

test('mini: offers a mini-game to the UI', () => {
  const state = party();
  const out = apply(state, [{ op: 'mini', game: 'beer_pong', with: ['a', 'b'] }, { op: 'mini', game: 'dj_booth' }]);
  assert.deepEqual(ofType(out, 'mini'), [{ type: 'mini', game: 'beer_pong', with: ['juno', 'theo'] }, { type: 'mini', game: 'dj_booth', with: [] }]);
  assert.deepEqual(state.scenario.minis, [{ game: 'beer_pong', with: ['juno', 'theo'] }, { game: 'dj_booth', with: [] }]);
});

test('queue: schedules a follow-up with the same people', () => {
  const state = party();
  state.scenario.beatCount = 3;
  apply(state, [{ op: 'queue', beat: 'hp_pool_shoe', in: 2 }, { op: 'queue', beat: 'hp_loud' }]);
  assert.deepEqual(state.scenario.queue, [{ beatId: 'hp_pool_shoe', at: 5, roles: ROLES }, { beatId: 'hp_loud', at: 4, roles: ROLES }]);
});

test('end: the night ends after this beat', () => {
  const solo = soloDirector([
    { id: 't_end', weight: 100, narration: ['Blue lights outside.'], effects: [{ op: 'end' }] },
    { id: 't_other', narration: ['Something else.'] },
  ]);
  const state = solo.newGame({ playerId: 'remy', seed: 2 });
  solo.startScenario(state, 'test_night');
  const out = playNight(solo, state);
  const beats = ofType(nightOnly(out), 'narration').map((o) => o.beatId).filter((id) => id.startsWith('t_'));
  assert.equal(beats.at(-1), 't_end');
  assert.ok(beats.length < 4, 'the phase had four beats to give');
  assert.equal(state.scenario, null);
});

test('offer: puts a scenario on the menu for the next days, marked special', () => {
  const state = idle();
  director.jumpTo(state, '2025-09-01'); // day 14, an ordinary Monday
  const offered = () => director.tonight(state).find((o) => o.scenarioId === 'diner_run');
  assert.equal(offered(), undefined, 'not on the calendar');
  apply(state, [{ op: 'offer', scenario: 'diner_run' }]);
  assert.deepEqual(state.offers, [{ scenarioId: 'diner_run', untilDay: 16 }], 'two days by default');
  assert.equal(offered().special, true);
  assert.equal(offered().label, null);
  assert.equal(director.tonight(state)[0].scenarioId, 'diner_run', 'specials come first');
  apply(state, [{ op: 'offer', scenario: 'diner_run', days: 1 }]);
  assert.deepEqual(state.offers, [{ scenarioId: 'diner_run', untilDay: 16 }], 'a second offer never shortens the first');
  apply(state, [{ op: 'offer', scenario: 'diner_run', days: 5 }, { op: 'offer', scenario: 'no_such_night' }, { op: 'offer', scenario: 'amb_home' }]);
  assert.deepEqual(state.offers, [{ scenarioId: 'diner_run', untilDay: 19 }], 'only a night-out pack can be offered');
});

test('offer: dropped when it expires, and when it is taken', () => {
  const state = idle();
  apply(state, [{ op: 'offer', scenario: 'diner_run', days: 1 }]);
  director.jumpTo(state, '2025-08-19');
  assert.equal(director.tonight(state).some((o) => o.scenarioId === 'diner_run'), true, 'still on the day after');
  director.jumpTo(state, '2025-08-20');
  assert.deepEqual(state.offers, []);
  assert.equal(director.tonight(state).some((o) => o.scenarioId === 'diner_run'), false);
  apply(state, [{ op: 'offer', scenario: 'diner_run' }]);
  director.startScenario(state, 'diner_run');
  assert.deepEqual(state.offers, [], 'taken');
});

test('offer: the fixture house party offers the diner run for the day after', () => {
  const state = director.newGame({ playerId: 'remy', seed: 4 });
  director.jumpTo(state, '2025-09-05'); // day 18, a Friday
  director.startScenario(state, 'house_party');
  playNight(director, state);
  assert.equal(state.clock.day, 19);
  assert.deepEqual(state.offers, [{ scenarioId: 'diner_run', untilDay: 19 }]);
  assert.deepEqual(director.tonight(state).map((o) => [o.scenarioId, o.special]), [['diner_run', true], ['house_party', false], ['pub_night', false]]);
});

test('prop: a detail that sticks to a person for the night', () => {
  const state = party();
  apply(state, [{ op: 'prop', who: 'a', key: 'costume', value: 'a traffic cone' }]);
  assert.deepEqual(state.scenario.props, { juno: { costume: 'a traffic cone' } });
  apply(state, [{ op: 'prop', who: 'a', key: 'costume', oneOf: ['a ghost', 'a pirate'] }]);
  assert.equal(state.scenario.props.juno.costume, 'a traffic cone', 'oneOf is picked once and sticks');
  apply(state, [{ op: 'prop', who: 'a', key: 'costume', value: 'a wet traffic cone' }]);
  assert.equal(state.scenario.props.juno.costume, 'a wet traffic cone', 'a plain value replaces it');
  apply(state, [{ op: 'prop', who: 'b', key: 'costume', oneOf: ['a ghost', 'a pirate'] }]);
  assert.ok(['a ghost', 'a pirate'].includes(state.scenario.props.theo.costume));
  assert.equal(inRun(director, state, (run) => propOf(run, 'theo', 'drink')).result, null);
});

test('prop: the player\'s props are only set by something the player picked', () => {
  const state = party();
  apply(state, [{ op: 'prop', who: 'p', key: 'costume', value: 'a ghost' }]);
  assert.equal(state.scenario.props.remy, undefined);
  apply(state, [{ op: 'prop', who: 'p', key: 'costume', value: 'a ghost' }], { byPlayer: true });
  assert.equal(state.scenario.props.remy.costume, 'a ghost');
});

test('prop: gone with the night, and nothing to set between nights', () => {
  const state = idle();
  apply(state, [{ op: 'prop', who: 'a', key: 'costume', value: 'a ghost' }]);
  assert.equal(inRun(director, state, (run) => propOf(run, 'juno', 'costume')).result, null);
});

const costumeBeats = () => [
  {
    id: 't_dress', weight: 5, max: 3, roles: { a: { where: { noProp: 'costume' } } },
    narration: ['{a} shows up as {a.costume} and commits.'],
    effects: [{ op: 'prop', who: 'a', key: 'costume', oneOf: ['a pirate', 'a ghost', 'a traffic cone'] }],
  },
  { id: 't_callback', roles: { a: {}, b: {} }, narration: ['{b} cannot look at {a} dressed as {a.costume} without losing it.'] },
  { id: 't_strict', roles: { a: { where: { hasProp: 'costume' } } }, narration: ['{a} adjusts the costume.'] },
  {
    id: 't_you', roles: { p: { who: 'player' }, a: {} }, narration: ['{a} asks what you came as.'],
    choice: {
      prompt: 'What did you come as?',
      options: [
        { id: 'ghost', label: 'A ghost', tone: 'chill', narration: 'You are {p.costume}. It is a bedsheet.', effects: [{ op: 'prop', who: 'p', key: 'costume', value: 'a ghost' }] },
        { id: 'none', label: 'Yourself', tone: 'deflect' },
      ],
    },
  },
  { id: 't_you_later', roles: { p: { who: 'player' }, a: {} }, narration: ['{a} tells you that {p.costume} was a strong choice.'] },
];

test('prop: a beat names what it just gave someone, and {a.<key>} renders it later', () => {
  const solo = soloDirector(costumeBeats());
  const state = solo.newGame({ playerId: 'remy', seed: 5 });
  solo.startScenario(state, 'test_night', { present: RESIDENTS });
  assert.equal(play(solo, state, 't_callback'), null, 'nobody has a costume yet: no beat');
  assert.equal(play(solo, state, 't_strict'), null);
  const dressed = play(solo, state, 't_dress');
  const [wearer] = Object.keys(state.scenario.props);
  const costume = state.scenario.props[wearer].costume;
  assert.match(dressed[0].text, new RegExp(`shows up as ${costume} and commits`));
  const later = play(solo, state, 't_callback');
  assert.match(later[0].text, new RegExp(`dressed as ${costume} without`), 'the role went to the one person with a costume');
  assert.ok(play(solo, state, 't_strict'));
  assert.equal(play(solo, state, 't_callback', { a: 'juno' === wearer ? 'theo' : 'juno' })[0].text.includes(costume), true, 'a kept role without the prop is recast');
});

test('prop: where.noProp keeps a costume from being handed out twice', () => {
  const solo = soloDirector(costumeBeats());
  const state = solo.newGame({ playerId: 'remy', seed: 5 });
  solo.startScenario(state, 'test_night', { present: ['olive', 'juno'] });
  assert.ok(play(solo, state, 't_dress'));
  assert.ok(play(solo, state, 't_dress'));
  assert.equal(play(solo, state, 't_dress'), null, 'everybody is dressed');
  assert.deepEqual(Object.keys(state.scenario.props).sort(), ['juno', 'olive']);
});

test('prop: the player gets one from an option, and beats that name it wait until then', () => {
  const solo = soloDirector(costumeBeats());
  const state = solo.newGame({ playerId: 'remy', seed: 5 });
  solo.startScenario(state, 'test_night', { present: RESIDENTS });
  assert.equal(play(solo, state, 't_you_later'), null);
  play(solo, state, 't_you');
  const out = solo.choose(state, 'ghost');
  assert.equal(ofType(out, 'narration')[0].text, 'You are a ghost. It is a bedsheet.');
  assert.match(play(solo, state, 't_you_later')[0].text, /tells you that a ghost was a strong choice/);
});

test('scenario-only effects do nothing between nights', () => {
  const state = idle();
  const out = apply(state, [
    { op: 'flag', set: 'x' }, { op: 'leave', who: 'a' }, { op: 'arrive', who: 'a' }, { op: 'mini', game: 'beer_pong' },
    { op: 'queue', beat: 'hp_loud' }, { op: 'prop', who: 'a', key: 'k', value: 'v' }, { op: 'end' },
  ]);
  assert.deepEqual(out, []);
  assert.equal(state.scenario, null);
});

test('an effect that names nobody does nothing and is reported, never thrown', () => {
  const state = party();
  issues.length = 0;
  const before = JSON.stringify(state);
  const out = apply(state, [{ op: 'pair', a: 'a', b: 'zz', trust: 5 }, { op: 'char', who: 'zz', drunk: 5 }, { op: 'nonsense' }]);
  assert.deepEqual(out, []);
  assert.equal(JSON.stringify(state), before);
  assert.deepEqual(issues.map((i) => [i.kind, i.name]), [['unresolved_ref', 'zz'], ['unresolved_ref', 'zz']]);
});

test('a reply\'s effects are the player\'s own: applyReply resolves a stored question', () => {
  const state = party('pub_night', ['olive', 'juno', 'theo', 'dex']);
  const asked = play(director, state, 'pn_dm');
  const { threadId, message } = ofType(asked, 'chat')[0];
  assert.deepEqual(message.replies.map((r) => r.id), ['stay', 'bail']);
  const stored = state.threads[threadId].messages.at(-1);
  const sender = stored.from;
  const trust = pair(state, 'remy', sender).trust;
  const { out } = inRun(director, state, (run) => applyReply(run, stored, 'stay'));
  assert.equal(pair(state, 'remy', sender).trust, trust + 2);
  assert.equal(stored.answered, 'stay');
  assert.equal(state.playerTones.hype, 1);
  assert.equal(ofType(out, 'chat').length, 1, 'the "then" line follows');
  assert.equal(ofType(out, 'chat')[0].message.from, sender);
  assert.throws(() => inRun(director, state, (run) => applyReply(run, stored, 'bail')), (e) => e instanceof DirectorError && e.code === 'already_answered');
  const again = state.threads[ofType(play(director, state, 'pn_dm'), 'chat')[0].threadId].messages.at(-1);
  assert.throws(() => inRun(director, state, (run) => applyReply(run, again, 'nope')), (e) => e.code === 'unknown_reply');
});
