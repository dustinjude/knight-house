// director.miniGame(state, event): beer pong and the DJ booth reporting back into the night.
import test from 'node:test';
import assert from 'node:assert/strict';
import { pairKey, touchPair } from '../director-core.mjs';
import { clone, hostedNight, inRun, makeDirector, ofType, partyPlan } from './fixtures.mjs';

const REACTION_KEYS = [
  'speakerId', 'dialogue', 'internalThought', 'newMood',
  'trustDelta', 'loyaltyDelta', 'dramaDelta', 'houseHeatDelta', 'partyEnergyDelta', 'campusRepDelta',
  'bystanderId', 'bystanderReaction', 'rippleEvent',
];
const pair = (state, a, b) => state.pairs[pairKey(a, b)];

// A house party where everyone at the table starts out neutral toward the player, so the numbers are exact.
function table({ seed = 5, petty = { juno: 80, theo: 30 } } = {}) {
  const director = makeDirector();
  const state = hostedNight(director, { seed });
  inRun(director, state, (run) => {
    for (const id of ['dex', 'juno', 'theo', 'milo']) Object.assign(touchPair(run, 'remy', id), { trust: 55, tension: 0 });
  });
  for (const [id, value] of Object.entries(petty)) state.chars[id].traits.petty = value;
  return { director, state };
}

const result = (extra = {}) => ({
  game: 'beer_pong', type: 'result', won: true, cupsLeft: 2, partnerId: 'dex', opponentIds: ['juno', 'theo'],
  highlights: { bounces: 1, ballsBack: 0, redemption: false, streak: 1 }, ...extra,
});

// --- beer pong -----------------------------------------------------------------------------------------

test('beer pong, a win: a name on campus, a partner who trusts you more, and opponents who respect it or stay salty', () => {
  const { director, state } = table();
  const { campusRep, partyEnergy } = state.world;
  const out = director.miniGame(state, result());

  assert.equal(pair(state, 'remy', 'dex').trust, 58, 'partner: trust +3');
  // Juno is petty (80) and was the one who answered: no respect, tension up. Theo (30) takes it well.
  assert.equal(pair(state, 'remy', 'juno').tension, 2);
  assert.equal(pair(state, 'remy', 'theo').trust, 57);
  assert.equal(pair(state, 'remy', 'theo').tension, 0);

  const reactions = ofType(out, 'reaction');
  assert.equal(reactions.length, 1);
  const { reaction } = reactions[0];
  assert.deepEqual(Object.keys(reactions[0]), ['type', 'reaction']);
  assert.deepEqual(Object.keys(reaction), REACTION_KEYS);
  assert.equal(reaction.speakerId, 'juno', 'the first opponent answers');
  assert.deepEqual([reaction.partyEnergyDelta, reaction.campusRepDelta], [3, 1], 'an ordinary win: the rule at intensity 1');
  assert.equal(state.world.campusRep, campusRep + 1 + 1, 'one for winning, one from the reaction');
  assert.equal(state.world.partyEnergy, partyEnergy + 3);
  assert.equal(out.at(-1).type, 'world');
  assert.deepEqual(out.at(-1).deltas, { partyEnergy: 3, campusRep: 2 });
});

test('beer pong, a win: a petty opponent who is not the one talking ends up salty', () => {
  const { director, state } = table({ petty: { juno: 30, theo: 80 } });
  director.miniGame(state, result());
  assert.equal(state.chars.theo.mood, 'salty');
  assert.equal(pair(state, 'remy', 'theo').tension, 2);
  assert.equal(pair(state, 'remy', 'theo').trust, 55);
  assert.equal(pair(state, 'remy', 'juno').trust, 55 + 2 + 1, 'respect, and the neutral reaction\'s own +1');
});

const BIG = [
  ['a redemption shot', { highlights: { redemption: true, streak: 1 } }, 1],
  ['four cups to spare', { cupsLeft: 4 }, 1],
  ['a streak of three', { highlights: { redemption: false, streak: 3 } }, 1],
  ['all three at once', { cupsLeft: 6, highlights: { redemption: true, streak: 5 } }, 3],
];

for (const [what, extra, big] of BIG) {
  test(`beer pong, a big win (${what}): the reaction is twice as strong and the salt runs deeper`, () => {
    const { director, state } = table({ petty: { juno: 30, theo: 80 } });
    const out = director.miniGame(state, result(extra));
    const { reaction } = ofType(out, 'reaction')[0];
    assert.deepEqual([reaction.partyEnergyDelta, reaction.campusRepDelta], [6, 2]);
    assert.equal(pair(state, 'remy', 'theo').tension, 2 + big);
    assert.equal(state.memories.at(-1).weight, 2);
  });
}

test('beer pong, a loss: no bragging rights, but everybody still had a game', () => {
  const { director, state } = table();
  const { campusRep } = state.world;
  const out = director.miniGame(state, result({ won: false, cupsLeft: 3 }));
  assert.equal(pair(state, 'remy', 'dex').trust, 56, 'partner: trust +1');
  assert.equal(pair(state, 'remy', 'juno').trust, 56);
  assert.equal(pair(state, 'remy', 'theo').trust, 56);
  assert.equal(pair(state, 'remy', 'juno').tension, 0);
  const { reaction } = ofType(out, 'reaction')[0];
  assert.equal(reaction.speakerId, 'juno');
  assert.equal(reaction.dialogue, 'Sit down. Winners stay.');
  assert.equal(reaction.campusRepDelta, -1);
  assert.equal(state.world.campusRep, campusRep - 1);
  assert.deepEqual(state.memories.at(-1).tags, ['beer_pong', 'loss']);
});

const STORIES = [
  [{}, 'you and Dex beat Juno and Theo at beer pong'],
  [{ cupsLeft: 4 }, 'you and Dex beat Juno and Theo at beer pong with 4 cups to spare'],
  [{ cupsLeft: 5, highlights: { redemption: true } }, 'you and Dex beat Juno and Theo at beer pong on a redemption shot'],
  [{ partnerId: undefined, opponentIds: ['juno'] }, 'you beat Juno at beer pong'],
  [{ opponentIds: ['juno', 'theo', 'milo'] }, 'you and Dex beat Juno, Theo and Milo at beer pong'],
  [{ opponentIds: [] }, 'you and Dex won at beer pong'],
  [{ partnerId: null, opponentIds: undefined, cupsLeft: 6 }, 'you won at beer pong with 6 cups to spare'],
  [{ won: false }, 'Juno and Theo beat you and Dex at beer pong'],
  [{ won: false, partnerId: undefined }, 'Juno and Theo beat you at beer pong'],
  [{ won: false, opponentIds: [] }, 'you and Dex lost at beer pong'],
  [{ won: false, partnerId: undefined, opponentIds: [] }, 'you lost at beer pong'],
];

for (const [extra, story] of STORIES) {
  test(`beer pong: the story is "${story}"`, () => {
    const { director, state } = table();
    const count = state.memories.length;
    director.miniGame(state, result(extra));
    assert.equal(state.memories.length, count + 1, 'one memory for one game');
    const memory = state.memories.at(-1);
    assert.equal(memory.text, story);
    assert.equal(memory.who[0], 'remy');
    assert.deepEqual(memory.tags, ['beer_pong', extra.won === false ? 'loss' : 'win']);
  });
}

test('beer pong: the player, the dog and a name given twice are not opponents', () => {
  const { director, state } = table();
  director.miniGame(state, result({ partnerId: 'remy', opponentIds: ['juno', 'remy', 'biscuit', 'juno'] }));
  const memory = state.memories.at(-1);
  assert.equal(memory.text, 'you beat Juno at beer pong');
  assert.deepEqual(memory.who, ['remy', 'juno']);
});

test('beer pong: a partner listed among the opponents is still the partner', () => {
  const { director, state } = table();
  director.miniGame(state, result({ opponentIds: ['dex', 'juno'] }));
  assert.equal(state.memories.at(-1).text, 'you and Dex beat Juno at beer pong');
  assert.equal(pair(state, 'remy', 'dex').trust, 58);
});

test('beer pong: with nobody across the table the partner answers', () => {
  const { director, state } = table();
  const out = director.miniGame(state, result({ opponentIds: [] }));
  assert.equal(ofType(out, 'reaction')[0].reaction.speakerId, 'dex');
});

test('beer pong: the offer is used up once the game is played', () => {
  const director = makeDirector();
  const state = director.newGame({ playerId: 'remy', seed: 3 });
  director.party.send(state, partyPlan({ date: '2025-08-18', extras: ['beer_pong', 'dj'] }));
  director.party.start(state);
  assert.deepEqual(director.view(state).scenario.minis.map((mini) => mini.game), ['beer_pong', 'dj_booth']);
  director.miniGame(state, result({ partnerId: undefined, opponentIds: [] }));
  assert.deepEqual(director.view(state).scenario.minis.map((mini) => mini.game), ['dj_booth']);
  director.miniGame(state, result({ partnerId: undefined, opponentIds: [] }));
  assert.deepEqual(director.view(state).scenario.minis.map((mini) => mini.game), ['dj_booth'], 'a rematch needs no offer');
});

test('beer pong: content with no rule for it still takes the result, with no reaction in the outputs', () => {
  const director = makeDirector({
    edit: (content) => {
      delete content.reactions.events.beer_pong_win;
      delete content.reactions.events.beer_pong_loss;
    },
  });
  const state = hostedNight(director);
  const { campusRep } = state.world;
  const out = director.miniGame(state, result());
  assert.deepEqual(ofType(out, 'reaction'), []);
  assert.equal(state.world.campusRep, campusRep + 1);
  assert.equal(state.memories.at(-1).text, 'you and Dex beat Juno and Theo at beer pong');
});

test('beer pong: a game on a quiet afternoon counts too', () => {
  const director = makeDirector();
  const state = director.newGame({ playerId: 'remy', seed: 5 });
  const out = director.miniGame(state, result());
  assert.equal(ofType(out, 'reaction').length, 1);
  assert.equal(state.world.partyEnergy, 0, 'there is no party to have energy');
  assert.equal(state.memories.at(-1).text, 'you and Dex beat Juno and Theo at beer pong');
});

// --- the DJ booth: tick -------------------------------------------------------------------------------

const tick = (energy, noiseDb = 70) => ({ game: 'dj_booth', type: 'tick', energy, noiseDb });

test('dj tick: the room moves a third of the way toward the booth, up or down', () => {
  const director = makeDirector();
  const state = hostedNight(director);
  assert.equal(state.world.partyEnergy, 40);
  let out = director.miniGame(state, tick(100));
  assert.equal(state.world.partyEnergy, 60);
  assert.deepEqual(out, [{ type: 'world', world: { ...state.world }, deltas: { partyEnergy: 20 } }]);
  director.miniGame(state, tick(100));
  assert.equal(state.world.partyEnergy, 73);
  assert.equal(state.scenario.energyPeak, 73);
  director.miniGame(state, tick(10));
  assert.equal(state.world.partyEnergy, 52);
  assert.equal(state.scenario.energyPeak, 73, 'the peak stays the peak');
  out = director.miniGame(state, tick(52));
  assert.deepEqual(out, [], 'already there: nothing to report');
  director.miniGame(state, tick(900));
  assert.equal(state.world.partyEnergy, 68, 'energy is read as 0-100');
  director.miniGame(state, tick(-50));
  assert.equal(state.world.partyEnergy, 45);
});

test('dj tick: late and loud at the house is how the neighbours get involved', () => {
  const director = makeDirector();
  const heatAfter = (minutes, noiseDb, prepare = () => {}) => {
    const state = hostedNight(director);
    state.clock.minutes = minutes;
    prepare(state);
    const before = state.world.houseHeat;
    director.miniGame(state, tick(40, noiseDb));
    return state.world.houseHeat - before;
  };
  assert.equal(heatAfter(1380, 110), 0, 'before midnight nobody minds');
  assert.equal(heatAfter(1440, 85), 0, 'at the limit is fine');
  assert.equal(heatAfter(1440, 86), 1);
  assert.equal(heatAfter(1500, 90), 1);
  assert.equal(heatAfter(1500, 91), 2);
  assert.equal(heatAfter(1500, 100), 3);
  assert.equal(heatAfter(1500, 140), 5, 'five a tick at most');
  assert.equal(heatAfter(1500, 100, (state) => { state.scenario.flags.neighbors_warned = true; }), 2, 'warned neighbours: half, rounded up');
});

test('dj tick: away from the house there is no heat, and with no night there is nothing to move', () => {
  const director = makeDirector();
  const pub = director.newGame({ playerId: 'remy', seed: 1 });
  director.startScenario(pub, 'pub_night', { present: ['remy', 'juno', 'theo'] });
  pub.clock.minutes = 1500;
  const heat = pub.world.houseHeat;
  director.miniGame(pub, tick(90, 120));
  assert.equal(pub.world.houseHeat, heat);
  assert.equal(pub.world.partyEnergy, 35 + Math.round((90 - 35) / 3));

  const home = director.newGame({ playerId: 'remy', seed: 1 });
  const before = clone(home);
  assert.deepEqual(director.miniGame(home, tick(90, 120)), []);
  assert.deepEqual(home, before);
});

// --- the DJ booth: moments ----------------------------------------------------------------------------

const moment = (kind, extra = {}) => ({ game: 'dj_booth', type: 'moment', kind, ...extra });

const DJ_REACTIONS = [
  ['drop_hit', 'dj_drop_hit', { partyEnergyDelta: 5, campusRepDelta: 1 }, 'you hit a perfect drop on the decks at the house'],
  ['trainwreck', 'dj_trainwreck', { partyEnergyDelta: -4, campusRepDelta: -1, dramaDelta: 1 }, 'you trainwrecked a mix at the house'],
];

for (const [kind, type, deltas, story] of DJ_REACTIONS) {
  test(`dj moment ${kind}: a react of type ${type}, in the outputs`, () => {
    const { director, state } = table();
    const world = clone(state.world);
    const out = director.miniGame(state, moment(kind));
    const [{ reaction }] = ofType(out, 'reaction');
    assert.deepEqual(Object.keys(reaction), REACTION_KEYS);
    for (const [key, value] of Object.entries(deltas)) assert.equal(reaction[key], value, key);
    assert.ok(reaction.speakerId && reaction.speakerId !== 'remy');
    assert.equal(state.world.partyEnergy, world.partyEnergy + deltas.partyEnergyDelta);
    assert.equal(state.world.campusRep, world.campusRep + deltas.campusRepDelta);
    assert.equal(state.memories.at(-1).text, story);
    assert.deepEqual(state.memories.at(-1).tags, ['react', type]);
  });
}

test('dj moment request_played / request_ignored: whoever asked for the song is the one who answers', () => {
  const { director, state } = table();
  const played = ofType(director.miniGame(state, moment('request_played', { requesterId: 'milo' })), 'reaction')[0].reaction;
  assert.equal(played.speakerId, 'milo');
  assert.equal(played.dialogue, 'Oh nice, thanks.');
  assert.equal(played.trustDelta, 2);
  assert.equal(pair(state, 'remy', 'milo').trust, 57);
  assert.equal(state.memories.at(-1).text, 'you played the song Milo asked for');

  const ignored = ofType(director.miniGame(state, moment('request_ignored', { requesterId: 'milo' })), 'reaction')[0].reaction;
  assert.equal(ignored.speakerId, 'milo');
  assert.equal(ignored.trustDelta, -2);
  assert.equal(pair(state, 'remy', 'milo').trust, 55);
  assert.equal(state.memories.at(-1).text, 'you ignored a song request from Milo');
});

test('dj moment request_*: with nobody named, somebody in the room takes it personally', () => {
  const { director, state } = table();
  const { reaction } = ofType(director.miniGame(state, moment('request_ignored')), 'reaction')[0];
  assert.ok(state.scenario.present.includes(reaction.speakerId));
  assert.notEqual(reaction.speakerId, 'remy');
});

test('dj moment peak and floor_cleared: the room and the name move, and nobody has to say anything', () => {
  const { director, state } = table();
  const world = clone(state.world);
  const peak = director.miniGame(state, moment('peak'));
  assert.deepEqual(peak, [{ type: 'world', world: { ...state.world }, deltas: { partyEnergy: 6, campusRep: 1 } }]);
  const cleared = director.miniGame(state, moment('floor_cleared'));
  assert.deepEqual(cleared.at(-1).deltas, { partyEnergy: -8, campusRep: -1 });
  assert.deepEqual(ofType(cleared, 'reaction'), []);
  assert.deepEqual(state.world, { ...world, partyEnergy: world.partyEnergy - 2 });
});

// --- the DJ booth: the end of the set -------------------------------------------------------------------

const SETS = [
  [{ avgEnergy: 85, trainwrecks: 0 }, 2, 'you played a set that had the whole place moving', ['dj_booth', 'win'], 2],
  [{ avgEnergy: 70, trainwrecks: 2 }, 2, 'you played a set that had the whole place moving', ['dj_booth', 'win'], 2],
  [{ avgEnergy: 69, trainwrecks: 0 }, 1, 'you played a solid set on the decks', ['dj_booth', 'win'], 1],
  [{ avgEnergy: 50, trainwrecks: 1 }, 1, 'you played a solid set on the decks', ['dj_booth', 'win'], 1],
  [{ avgEnergy: 40, trainwrecks: 0 }, 0, 'you played a set nobody will remember', ['dj_booth'], 1],
  [{ avgEnergy: 30, trainwrecks: 0 }, 0, 'you played a set nobody will remember', ['dj_booth'], 1],
  [{ avgEnergy: 29, trainwrecks: 0 }, -1, 'you cleared the floor with a set', ['dj_booth', 'loss', 'embarrassing'], 2],
  [{ avgEnergy: 85, trainwrecks: 3 }, 1, 'you trainwrecked your way through a whole set', ['dj_booth', 'win'], 2],
  [{ avgEnergy: 55, trainwrecks: 4 }, 0, 'you trainwrecked your way through a whole set', ['dj_booth'], 1],
  [{ avgEnergy: 10, trainwrecks: 5 }, -2, 'you trainwrecked your way through a whole set', ['dj_booth', 'loss', 'embarrassing'], 2],
  [{}, -1, 'you cleared the floor with a set', ['dj_booth', 'loss', 'embarrassing'], 2],
];

for (const [numbers, rep, story, tags, weight] of SETS) {
  test(`dj set_end ${JSON.stringify(numbers)}: campusRep ${rep >= 0 ? '+' : ''}${rep}, and "${story}"`, () => {
    const { director, state } = table();
    const world = clone(state.world);
    const out = director.miniGame(state, { game: 'dj_booth', type: 'set_end', peakEnergy: 90, ...numbers });
    assert.deepEqual(state.world, { ...world, campusRep: world.campusRep + rep });
    assert.deepEqual(out, rep ? [{ type: 'world', world: { ...state.world }, deltas: { campusRep: rep } }] : []);
    const memory = state.memories.at(-1);
    assert.deepEqual([memory.text, memory.who, memory.tags, memory.weight], [story, ['remy'], tags, weight]);
  });
}

test('dj set_end: the booth\'s offer is used up', () => {
  const director = makeDirector();
  const state = director.newGame({ playerId: 'remy', seed: 3 });
  director.party.send(state, partyPlan({ date: '2025-08-18', extras: ['beer_pong', 'dj'] }));
  director.party.start(state);
  director.miniGame(state, tick(80));
  director.miniGame(state, moment('peak'));
  assert.equal(state.scenario.minis.length, 2, 'still on while the set runs');
  director.miniGame(state, { game: 'dj_booth', type: 'set_end', avgEnergy: 80, peakEnergy: 95, trainwrecks: 0 });
  assert.deepEqual(state.scenario.minis, [{ game: 'beer_pong', with: [] }]);
});

// --- refusals -----------------------------------------------------------------------------------------

const UNKNOWN = [
  undefined, null, {}, { game: 'beer_pong' }, { type: 'result' }, { game: 'beer_pong', type: 'tick' }, { game: 'dj_booth', type: 'result' },
  { game: 'darts', type: 'result' }, { game: 'dj_booth', type: 'moment' }, { game: 'dj_booth', type: 'moment', kind: 'encore' },
  { game: 'dj_booth', type: 'moment', kind: 'toString' }, { game: 'constructor', type: 'constructor' },
];

test('an event the engine does not know is refused with unknown_event, and nothing changes', () => {
  const { director, state } = table();
  const before = clone(state);
  for (const event of UNKNOWN) {
    assert.throws(() => director.miniGame(state, event), { name: 'DirectorError', code: 'unknown_event' }, JSON.stringify(event));
  }
  assert.deepEqual(state, before);
});

test('somebody who is not in the cast is refused with unknown_character, and nothing changes', () => {
  const { director, state } = table();
  const before = clone(state);
  assert.throws(() => director.miniGame(state, result({ partnerId: 'nobody' })), { code: 'unknown_character' });
  assert.throws(() => director.miniGame(state, result({ opponentIds: ['juno', 'nobody'] })), { code: 'unknown_character' });
  assert.throws(() => director.miniGame(state, moment('request_played', { requesterId: 'nobody' })), { code: 'unknown_character' });
  assert.deepEqual(state, before);
});

// --- determinism --------------------------------------------------------------------------------------

function gameScript(director, state, viaJson) {
  const outputs = [];
  let save = state;
  const step = (work) => {
    if (viaJson) save = JSON.parse(JSON.stringify(save));
    outputs.push(work(save));
  };
  step((s) => director.party.send(s, partyPlan({ date: '2025-08-18', extras: ['beer_pong', 'dj'] })));
  step((s) => director.party.start(s));
  step((s) => director.miniGame(s, result({ cupsLeft: 5 })));
  step((s) => director.advance(s));
  for (const energy of [70, 90, 95]) step((s) => director.miniGame(s, tick(energy, 92)));
  for (const kind of ['drop_hit', 'request_played', 'peak', 'trainwreck', 'request_ignored', 'floor_cleared']) {
    step((s) => director.miniGame(s, moment(kind, { requesterId: 'milo' })));
  }
  step((s) => director.miniGame(s, { game: 'dj_booth', type: 'set_end', avgEnergy: 72, peakEnergy: 95, trainwrecks: 1 }));
  step((s) => director.miniGame(s, result({ won: false })));
  step((s) => director.advance(s));
  return { outputs, save };
}

test('mini-games: the same seed and the same events give the same night', () => {
  const director = makeDirector();
  const one = gameScript(director, director.newGame({ playerId: 'remy', seed: 51 }), false);
  const two = gameScript(director, director.newGame({ playerId: 'remy', seed: 51 }), false);
  assert.deepEqual(two.outputs, one.outputs);
  assert.deepEqual(two.save, one.save);
});

test('mini-games: a save sent through JSON between every call behaves the same', () => {
  const director = makeDirector();
  const plain = gameScript(director, director.newGame({ playerId: 'remy', seed: 51 }), false);
  const json = gameScript(director, director.newGame({ playerId: 'remy', seed: 51 }), true);
  assert.deepEqual(json.outputs, plain.outputs);
  assert.deepEqual(json.save, plain.save);
});
