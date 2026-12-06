// director.react(state, event): one character answers, one bystander reacts, the world moves.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  MOODS, REACTION_DELTAS, RIPPLE_TAGS, createDirector, disposition, pairKey, react, reactionRule, touchPair, validateContent,
} from '../director-core.mjs';
import { HUMANS, clone, fixtureContent, hostedNight, inRun, makeDirector, ofType } from './fixtures.mjs';

const KEYS = [
  'speakerId', 'dialogue', 'internalThought', 'newMood',
  'trustDelta', 'loyaltyDelta', 'dramaDelta', 'houseHeatDelta', 'partyEnergyDelta', 'campusRepDelta',
  'bystanderId', 'bystanderReaction', 'rippleEvent',
];
const DELTA_KEYS = { trust: 'trustDelta', loyalty: 'loyaltyDelta', drama: 'dramaDelta', houseHeat: 'houseHeatDelta', partyEnergy: 'partyEnergyDelta', campusRep: 'campusRepDelta' };
const rules = fixtureContent().reactions.events;
const pair = (state, a, b) => state.pairs[pairKey(a, b)];
const clampAbs = (n, limit) => Math.min(limit, Math.max(-limit, n));

function setPair(director, state, a, b, values) {
  inRun(director, state, (run) => Object.assign(touchPair(run, a, b), values));
}
// How `of` reads `toward` right now, without touching the save.
const readOf = (director, state, of, toward) => inRun(director, clone(state), (run) => disposition(run, of, toward)).result;

// What the contract promises about any Reaction, whatever the event.
function assertReaction(reaction, { cast, playerId, actorId = playerId, label }) {
  assert.deepEqual(Object.keys(reaction), KEYS, `${label}: exactly the thirteen keys`);
  for (const [stat, key] of Object.entries(DELTA_KEYS)) {
    assert.ok(Number.isInteger(reaction[key]), `${label}: ${key} is an integer (${reaction[key]})`);
    assert.ok(Math.abs(reaction[key]) <= REACTION_DELTAS[stat], `${label}: ${key} ${reaction[key]} is within ±${REACTION_DELTAS[stat]}`);
  }
  const { speakerId, bystanderId } = reaction;
  if (speakerId === null) {
    assert.deepEqual([reaction.dialogue, reaction.internalThought, reaction.newMood, reaction.trustDelta, reaction.loyaltyDelta], [null, null, null, 0, 0], label);
  } else {
    assert.ok(cast.has(speakerId), `${label}: ${speakerId} is in the cast`);
    assert.notEqual(speakerId, playerId, `${label}: the player never speaks`);
    assert.notEqual(speakerId, actorId, `${label}: nobody answers their own doing`);
    for (const key of ['dialogue', 'internalThought']) {
      assert.equal(typeof reaction[key], 'string', `${label}: ${key}`);
      assert.ok(reaction[key].length > 0, `${label}: ${key} is not empty`);
    }
    assert.ok(MOODS.includes(reaction.newMood), `${label}: mood ${reaction.newMood}`);
  }
  if (bystanderId === null) assert.equal(reaction.bystanderReaction, null, label);
  else {
    assert.ok(cast.isHuman(bystanderId), `${label}: the bystander is a person`);
    assert.ok(![playerId, actorId, speakerId].includes(bystanderId), `${label}: the bystander is somebody else`);
    assert.ok(typeof reaction.bystanderReaction === 'string' && reaction.bystanderReaction.length > 0, `${label}: the bystander says something`);
  }
  assert.ok(reaction.rippleEvent === null || RIPPLE_TAGS.includes(reaction.rippleEvent), `${label}: ripple ${reaction.rippleEvent}`);
  for (const text of [reaction.dialogue, reaction.internalThought, reaction.bystanderReaction]) {
    if (text !== null) assert.equal(/[{}]/.test(text), false, `${label}: an unfilled slot in "${text}"`);
  }
}

// The deltas a rule promises for this reading of the actor, at this intensity.
function expectedDeltas(rule, read, intensity, hasSpeaker = true) {
  const by = rule.byDisposition?.[read] ?? {};
  const out = {};
  for (const [stat, key] of Object.entries(DELTA_KEYS)) {
    const raw = (Number(rule.deltas?.[stat]) || 0) + (Number(by[stat]) || 0);
    const value = clampAbs(Math.round(raw * intensity), REACTION_DELTAS[stat]) || 0;
    out[key] = !hasSpeaker && (stat === 'trust' || stat === 'loyalty') ? 0 : value;
  }
  return out;
}

// --- the shape, for every fixture rule ---------------------------------------------------------------

for (const type of Object.keys(rules)) {
  for (const intensity of [1, 2, 3]) {
    test(`react ${type} ×${intensity}: thirteen keys, whole numbers inside their bounds, at a party and at home`, () => {
      const director = makeDirector();
      for (const seed of [1, 2, 3]) {
        const night = hostedNight(director, { seed, present: [...HUMANS, 'biscuit'] });
        const home = director.newGame({ playerId: 'remy', seed });
        for (const [where, state] of [['party', night], ['home', home]]) {
          const reaction = director.react(state, { type, targetId: 'dex', intensity });
          assertReaction(reaction, { cast: director.engine.cast, playerId: 'remy', label: `${type} ×${intensity} (${where}, seed ${seed})` });
          assert.deepEqual(clone(state), state, 'the save is still plain JSON');
        }
      }
    });
  }
}

// --- who answers ---------------------------------------------------------------------------------------

test('target explicit: the person the event names answers', () => {
  const director = makeDirector();
  const state = hostedNight(director);
  for (const targetId of ['dex', 'kit', 'olive']) assert.equal(director.react(state, { type: 'spilled_drink', targetId }).speakerId, targetId);
  // Named, but not at the party: they still hear about it.
  assert.equal(director.react(state, { type: 'spilled_drink', targetId: 'ivy' }).speakerId, 'ivy');
});

test('target explicit: with nobody named (or the dog, or the player), the nearest person answers instead', () => {
  const director = makeDirector();
  for (const targetId of [undefined, null, 'biscuit', 'remy']) {
    const state = hostedNight(director);
    setPair(director, state, 'remy', 'milo', { trust: 97, tension: 0 });
    const reaction = director.react(state, { type: 'spilled_drink', targetId });
    assert.equal(reaction.speakerId, 'milo', String(targetId));
  }
});

test('target host: whoever speaks for the house answers, wherever they are', () => {
  const director = makeDirector();
  const state = hostedNight(director);
  assert.equal(director.react(state, { type: 'broke_item' }).speakerId, 'olive');
  assert.equal(director.react(state, { type: 'broke_item', targetId: 'dex' }).speakerId, 'olive', 'a named target does not change who the host is');
  // When the player owns the house, the owner's partner speaks for it.
  const owner = director.newGame({ playerId: 'olive', seed: 2 });
  assert.equal(director.react(owner, { type: 'broke_item' }).speakerId, 'pax');
});

test('target owner: the owner answers; when the owner is the player, the host does', () => {
  const director = makeDirector();
  const state = director.newGame({ playerId: 'remy', seed: 2 });
  assert.equal(director.react(state, { type: 'late_rent' }).speakerId, 'olive');
  assert.equal(director.react(state, { type: 'late_rent', actorId: 'theo' }).speakerId, 'olive');
  const owner = director.newGame({ playerId: 'olive', seed: 2 });
  assert.equal(director.react(owner, { type: 'late_rent', actorId: 'theo' }).speakerId, 'pax');
  // The owner did it: somebody else has to say something.
  const reaction = director.react(state, { type: 'late_rent', actorId: 'olive' });
  assert.ok(reaction.speakerId !== 'olive' && reaction.speakerId !== 'remy' && reaction.speakerId !== null);
});

test('target pet: the dog answers, in asterisks, and it is the dog\'s trust that moves', () => {
  const director = makeDirector();
  const state = hostedNight(director);
  const before = inRun(director, clone(state), (run) => touchPair(run, 'remy', 'biscuit').trust).result;
  const reaction = director.react(state, { type: 'pet_fed', targetId: 'dex' });
  assert.equal(reaction.speakerId, 'biscuit');
  assert.match(reaction.dialogue, /^\*Biscuit .*\*$/);
  assert.equal(reaction.trustDelta, 3);
  assert.equal(pair(state, 'remy', 'biscuit').trust, before + 3);
  assert.ok(HUMANS.includes(reaction.bystanderId), 'a person watches');
  assert.match(state.memories.at(-1).text, /^you fed Biscuit$/);
});

test('target pet: nobody stands in for the dog', () => {
  const director = makeDirector();
  const state = hostedNight(director);
  const reaction = director.react(state, { type: 'pet_fed', actorId: 'biscuit' });
  assert.equal(reaction.speakerId, null);
  assert.deepEqual([reaction.dialogue, reaction.internalThought, reaction.newMood, reaction.trustDelta], [null, null, null, 0]);
});

test('the dog only answers what is about the dog', () => {
  const director = makeDirector();
  for (const type of Object.keys(rules).filter((key) => rules[key].target !== 'pet')) {
    for (let seed = 1; seed <= 5; seed++) {
      const state = hostedNight(director, { seed, present: ['remy', 'biscuit', 'olive'] });
      const reaction = director.react(state, { type, targetId: 'biscuit' });
      assert.notEqual(reaction.speakerId, 'biscuit', type);
      assert.notEqual(reaction.bystanderId, 'biscuit', type);
    }
  }
});

test('target nearest: the person around with the strongest feelings about the actor, warm or not', () => {
  const director = makeDirector();
  const friend = hostedNight(director, { seed: 4 });
  setPair(director, friend, 'remy', 'theo', { trust: 96, tension: 0 });
  assert.equal(director.react(friend, { type: 'made_shots' }).speakerId, 'theo');

  const rival = hostedNight(director, { seed: 4 });
  setPair(director, rival, 'remy', 'theo', { trust: 96, tension: 0 });
  setPair(director, rival, 'remy', 'kit', { trust: 30, tension: 80 });
  const reaction = director.react(rival, { type: 'made_shots' });
  assert.equal(reaction.speakerId, 'kit', 'friction beats warmth when it is stronger');
  assert.equal(reaction.dialogue, 'I am not drinking anything you poured.');
});

test('target nearest: somebody who barely knows the actor does not count as feeling strongly', () => {
  const director = makeDirector();
  const tally = { near: 0, far: 0 };
  for (let seed = 1; seed <= 60; seed++) {
    const state = hostedNight(director, { seed, present: [...HUMANS, 'biscuit'] });
    const { speakerId } = director.react(state, { type: 'made_shots' });
    tally[director.engine.cast.sameGroup(speakerId, 'remy') ? 'near' : 'far'] += 1;
  }
  assert.ok(tally.near > 50, `the player's own crowd answered ${tally.near} of 60 times, the other crew ${tally.far}`);
});

test('target nearest: only people who are there count, and a named person is taken at their word', () => {
  const director = makeDirector();
  const state = hostedNight(director, { present: ['remy', 'olive', 'juno'] });
  setPair(director, state, 'remy', 'ivy', { trust: 99, tension: 0 });
  assert.ok(['olive', 'juno'].includes(director.react(state, { type: 'made_shots' }).speakerId), 'Ivy is not at the party');
  assert.equal(director.react(state, { type: 'made_shots', targetId: 'ivy' }).speakerId, 'ivy');
});

test('between nights the people around are the ones who live at the house', () => {
  const director = makeDirector();
  for (let seed = 1; seed <= 30; seed++) {
    const state = director.newGame({ playerId: 'remy', seed });
    setPair(director, state, 'remy', 'kit', { trust: 99, tension: 0 });
    const reaction = director.react(state, { type: 'made_shots' });
    for (const id of [reaction.speakerId, reaction.bystanderId]) assert.ok(['olive', 'pax', 'juno', 'theo'].includes(id), `${id} lives at the house`);
  }
});

test('the player never answers, even when the event names them', () => {
  const director = makeDirector();
  for (let seed = 1; seed <= 20; seed++) {
    const state = hostedNight(director, { seed });
    for (const type of ['spilled_drink', 'made_shots', 'dj_request_played']) {
      const reaction = director.react(state, { type, actorId: 'theo', targetId: 'remy' });
      assertReaction(reaction, { cast: director.engine.cast, playerId: 'remy', actorId: 'theo', label: `${type} by theo` });
    }
  }
});

test('nobody around: no speaker, no bystander, and only the world moves', () => {
  const director = makeDirector();
  const state = director.newGame({ playerId: 'remy', seed: 3 });
  director.startScenario(state, 'house_party', { present: ['remy'] });
  const energy = state.world.partyEnergy;
  const reaction = director.react(state, { type: 'made_shots', intensity: 2 });
  assert.deepEqual(reaction, {
    speakerId: null, dialogue: null, internalThought: null, newMood: null,
    trustDelta: 0, loyaltyDelta: 0, dramaDelta: 0, houseHeatDelta: 0, partyEnergyDelta: 10, campusRepDelta: 0,
    bystanderId: null, bystanderReaction: null, rippleEvent: null,
  });
  assert.equal(state.world.partyEnergy, energy + 10);
  assert.deepEqual(state.pairs, clone(director.newGame({ playerId: 'remy', seed: 3 }).pairs));
});

test('the bystander is someone else who is around; with only two people there is none', () => {
  const director = makeDirector();
  const state = hostedNight(director, { present: ['remy', 'dex'] });
  const alone = director.react(state, { type: 'spilled_drink', targetId: 'dex' });
  assert.equal(alone.speakerId, 'dex');
  assert.deepEqual([alone.bystanderId, alone.bystanderReaction], [null, null]);

  const three = hostedNight(director, { present: ['remy', 'dex', 'juno'] });
  const seen = director.react(three, { type: 'spilled_drink', targetId: 'dex' });
  assert.equal(seen.bystanderId, 'juno');
});

test('the bystander\'s line comes from how they read the actor themselves', () => {
  const director = makeDirector();
  const lines = { warm: 'Party foul. We forgive you.', neutral: 'Somebody get Dex a towel.', cold: 'Remy strikes again.' };
  const values = { warm: { trust: 90, tension: 0 }, neutral: { trust: 52, tension: 0 }, cold: { trust: 20, tension: 30 } };
  for (const read of ['warm', 'neutral', 'cold']) {
    const state = hostedNight(director, { present: ['remy', 'dex', 'juno'] });
    setPair(director, state, 'remy', 'juno', values[read]);
    assert.equal(director.react(state, { type: 'spilled_drink', targetId: 'dex' }).bystanderReaction, lines[read]);
  }
});

test('the talkative ones are the bystander most often', () => {
  const director = makeDirector();
  const tally = {};
  for (let seed = 1; seed <= 300; seed++) {
    const state = director.newGame({ playerId: 'juno', seed });
    const { bystanderId } = director.react(state, { type: 'late_rent' });
    tally[bystanderId] = (tally[bystanderId] ?? 0) + 1;
  }
  assert.deepEqual(Object.keys(tally).sort(), ['pax', 'remy', 'theo'], 'the housemates, the owner being the one speaking');
  assert.ok(tally.remy > tally.pax && tally.remy > tally.theo, JSON.stringify(tally));
});

// --- what is said, and by how much ---------------------------------------------------------------------

const READS = { warm: { trust: 90, tension: 0 }, neutral: { trust: 52, tension: 0 }, cold: { trust: 20, tension: 30 } };

for (const [read, values] of Object.entries(READS)) {
  test(`disposition ${read}: the line, the thought, the mood and the numbers all come from that reading`, () => {
    const director = makeDirector();
    const state = hostedNight(director);
    setPair(director, state, 'remy', 'dex', values);
    assert.equal(readOf(director, state, 'dex', 'remy'), read);
    const rule = rules.spilled_drink;
    const reaction = director.react(state, { type: 'spilled_drink', targetId: 'dex' });
    assert.equal(reaction.dialogue, rule.byDisposition[read].dialogue[0]);
    assert.equal(reaction.internalThought, rule.byDisposition[read].thought[0].replace('{actor}', 'Remy'));
    assert.equal(reaction.newMood, rule.byDisposition[read].mood);
    assert.equal(state.chars.dex.mood, rule.byDisposition[read].mood);
    const expected = { warm: [-1, 1], neutral: [-2, 1], cold: [-5, 3] }[read];
    assert.deepEqual([reaction.trustDelta, reaction.dramaDelta], expected);
    assert.equal(pair(state, 'remy', 'dex').trust, values.trust + expected[0]);
  });
}

test('warm ≥ neutral ≥ cold holds for the trust every fixture rule hands out', () => {
  const director = makeDirector();
  for (const type of Object.keys(rules)) {
    const trust = Object.keys(READS).map((read) => {
      const state = hostedNight(director);
      for (const id of ['dex', 'olive', 'biscuit']) setPair(director, state, 'remy', id, id === 'biscuit' ? { trust: READS[read].trust } : READS[read]);
      return director.react(state, { type, targetId: 'dex' }).trustDelta;
    });
    assert.ok(trust[0] >= trust[1] && trust[1] >= trust[2], `${type}: ${trust.join(' / ')}`);
  }
});

for (const intensity of [1, 2, 3]) {
  test(`intensity ${intensity}: every number is the rule's, times ${intensity}, clamped`, () => {
    const director = makeDirector();
    for (const type of Object.keys(rules)) {
      for (const read of Object.keys(READS)) {
        const state = hostedNight(director);
        for (const id of ['dex', 'olive']) setPair(director, state, 'remy', id, READS[read]);
        const reaction = director.react(state, { type, targetId: 'dex', intensity });
        const speakerRead = reaction.speakerId === 'biscuit' ? readOf(director, hostedNight(director), 'biscuit', 'remy') : read;
        const expected = expectedDeltas(rules[type], speakerRead, intensity);
        for (const key of Object.values(DELTA_KEYS)) assert.equal(reaction[key], expected[key], `${type} ${read} ×${intensity}: ${key}`);
      }
    }
  });
}

test('intensity: big numbers stop at the documented bounds', () => {
  const director = makeDirector({
    edit: (content) => {
      content.reactions.events.spilled_drink.deltas = { trust: -9, loyalty: 8, drama: 9, houseHeat: 12, partyEnergy: -14, campusRep: 4, mess: 15 };
    },
  });
  const state = hostedNight(director);
  setPair(director, state, 'remy', 'dex', READS.neutral);
  const reaction = director.react(state, { type: 'spilled_drink', targetId: 'dex', intensity: 3 });
  assert.deepEqual(
    [reaction.trustDelta, reaction.loyaltyDelta, reaction.dramaDelta, reaction.houseHeatDelta, reaction.partyEnergyDelta, reaction.campusRepDelta],
    [-10, 10, 10, 15, -15, 5],
  );
});

test('intensity: anything that is not 1, 2 or 3 is brought into range', () => {
  const director = makeDirector();
  const energy = (intensity) => {
    const state = hostedNight(director);
    return director.react(state, { type: 'made_shots', intensity }).partyEnergyDelta;
  };
  assert.deepEqual([undefined, null, 0, 1, 'x', -4].map(energy), [5, 5, 5, 5, 5, 5]);
  assert.deepEqual([2, '2', 1.6].map(energy), [10, 10, 10]);
  assert.deepEqual([3, 7, 2.5, 1e9].map(energy), [15, 15, 15, 15]);
});

// --- what it does to the save --------------------------------------------------------------------------

test('applied: trust with the speaker, their mood and loyalty, and the world all move by what was reported', () => {
  const director = makeDirector();
  const state = hostedNight(director);
  setPair(director, state, 'remy', 'olive', READS.neutral);
  const loyalty = state.chars.olive.traits.loyalty;
  const world = clone(state.world);
  const reaction = director.react(state, { type: 'late_rent', intensity: 2 });
  assert.deepEqual([reaction.speakerId, reaction.trustDelta, reaction.loyaltyDelta, reaction.dramaDelta], ['olive', -4, -2, 2]);
  assert.equal(pair(state, 'remy', 'olive').trust, 48);
  assert.equal(state.chars.olive.traits.loyalty, loyalty - 2);
  assert.equal(state.chars.olive.mood, 'annoyed');
  assert.deepEqual(state.world, { ...world, drama: world.drama + 2 });
});

test('applied: mess moves with the rule though the Reaction has no key for it', () => {
  const director = makeDirector();
  const state = hostedNight(director);
  const { mess, houseHeat } = state.world;
  const reaction = director.react(state, { type: 'broke_item', intensity: 2 });
  assert.equal(reaction.houseHeatDelta, 8);
  assert.equal(state.world.houseHeat, houseHeat + 8);
  assert.equal(state.world.mess, mess + 8);
  assert.equal('messDelta' in reaction, false);
});

test('applied: houseHeat only rises during a night at the house and partyEnergy only exists during a night; the Reaction still says what the event was worth', () => {
  const director = makeDirector();
  const home = director.newGame({ playerId: 'remy', seed: 1 });
  const before = clone(home.world);
  const quiet = director.react(home, { type: 'broke_item' });
  assert.equal(quiet.houseHeatDelta, 4);
  assert.equal(home.world.houseHeat, before.houseHeat);
  const shots = director.react(home, { type: 'made_shots' });
  assert.equal(shots.partyEnergyDelta, 5);
  assert.equal(home.world.partyEnergy, 0);

  const pub = director.newGame({ playerId: 'remy', seed: 1 });
  director.startScenario(pub, 'pub_night', { present: ['remy', 'olive', 'juno'] });
  const heat = pub.world.houseHeat;
  const energy = pub.world.partyEnergy;
  director.react(pub, { type: 'broke_item' });
  director.react(pub, { type: 'made_shots' });
  assert.equal(pub.world.houseHeat, heat);
  assert.equal(pub.world.partyEnergy, energy + 5);
});

test('director.react returns the Reaction and nothing else; the run-level react also gives the outputs', () => {
  const director = makeDirector();
  const state = hostedNight(director);
  const reaction = director.react(state, { type: 'made_shots' });
  assert.equal(Array.isArray(reaction), false);
  assert.deepEqual(Object.keys(reaction), KEYS);

  const again = hostedNight(director);
  const { result, out } = inRun(director, again, (run) => react(run, { type: 'made_shots' }));
  assert.deepEqual(result, reaction);
  assert.deepEqual(out.map((output) => output.type), ['world']);
  assert.deepEqual(out[0].deltas, { partyEnergy: 5, mess: 1 });
});

test('between nights a reaction that raises a ripple: the run-level route plays the same answering scene and leaves the same save', () => {
  const director = makeDirector();
  const viaDirector = director.newGame({ playerId: 'remy', seed: 4 });
  viaDirector.world.houseHeat = 70; // the house warning's `when`
  const viaRun = clone(viaDirector);
  const event = { type: 'spilled_drink', targetId: 'juno' };

  const reaction = director.react(viaDirector, event);
  assert.equal(reaction.rippleEvent, 'Event.KelseyHouseWarning');
  assert.ok(viaDirector.log.some((line) => line.kind === 'beat' && /porch light/.test(line.text)), 'director.react answered the ripple');

  // beginRun, react(run, event), finishRun: the exported finishRun answers a ripple raised outside a night.
  const { result, out } = inRun(director, viaRun, (run) => react(run, event));
  assert.deepEqual(result, reaction);
  assert.deepEqual(out.map((output) => output.type), ['ripple', 'narration', 'world']);
  assert.match(ofType(out, 'narration')[0].text, /porch light/);
  assert.deepEqual(viaRun, viaDirector, 'the two routes leave the same save');
});

// --- memory --------------------------------------------------------------------------------------------

test('memory: the rule\'s clause is kept, with the player as "you" and the verb agreeing', () => {
  const director = makeDirector();
  const state = hostedNight(director);
  director.react(state, { type: 'spilled_drink', targetId: 'dex', intensity: 3 });
  const spill = state.memories.at(-1);
  assert.deepEqual([spill.text, spill.who, spill.tags, spill.weight], ['you spilled a drink on Dex', ['remy', 'dex'], ['react', 'spilled_drink'], 3]);
  director.react(state, { type: 'late_rent' });
  assert.equal(state.memories.at(-1).text, 'you were late on rent');
  director.react(state, { type: 'late_rent', actorId: 'theo' });
  assert.deepEqual([state.memories.at(-1).text, state.memories.at(-1).who], ['Theo was late on rent', ['theo', 'olive']]);
  director.react(state, { type: 'dj_request_played', actorId: 'theo', targetId: 'juno' });
  assert.equal(state.memories.at(-1).text, 'Theo played the song Juno asked for');
  director.react(state, { type: 'broke_item' });
  assert.equal(state.memories.at(-1).text, 'you broke something at the house');
  assert.deepEqual([state.log.at(-1).kind, state.log.at(-1).text], ['react', 'you broke something at the house']);
});

test('memory: a clause that needs someone who is not there is skipped, not mangled', () => {
  const director = makeDirector();
  const state = director.newGame({ playerId: 'remy', seed: 3 });
  director.startScenario(state, 'house_party', { present: ['remy'] });
  const count = state.memories.length;
  director.react(state, { type: 'dj_request_ignored' });
  assert.equal(state.memories.length, count, 'nobody asked for a song');
  assert.deepEqual([state.log.at(-1).kind, state.log.at(-1).text], ['react', 'dj_request_ignored']);
  assert.ok(state.memories.every((memory) => !/[{}]/.test(memory.text)));
});

test('memory: a remembered reaction can be recalled by a beat later', () => {
  const director = makeDirector();
  const state = hostedNight(director);
  director.react(state, { type: 'spilled_drink', targetId: 'dex' });
  const memory = state.memories.at(-1);
  assert.ok(memory.who.includes('dex') && memory.tags.includes('react'));
  assert.equal(memory.day, state.clock.day);
});

// --- ripples -------------------------------------------------------------------------------------------

test('ripple: raised when the rule\'s `when` holds once the deltas are in, and once a night', () => {
  const director = makeDirector();
  const state = hostedNight(director, { seed: 5 });
  state.world.partyEnergy = 72;
  const first = director.react(state, { type: 'made_shots' });
  assert.equal(first.partyEnergyDelta, 5);
  assert.equal(first.rippleEvent, 'Event.CrowdSurge', '72 + 5 is in the surge range');
  const second = director.react(state, { type: 'made_shots' });
  assert.equal(second.rippleEvent, null, 'already raised tonight');

  const calm = hostedNight(director, { seed: 5 });
  assert.equal(director.react(calm, { type: 'made_shots' }).rippleEvent, null, 'not enough energy');
});

test('ripple: during a night the answering beat is queued for the next advance', () => {
  const director = makeDirector();
  const state = hostedNight(director, { seed: 5 });
  state.world.houseHeat = 70;
  const { result, out } = inRun(director, state, (run) => react(run, { type: 'spilled_drink', targetId: 'dex' }));
  assert.equal(result.rippleEvent, 'Event.KelseyHouseWarning');
  assert.deepEqual(ofType(out, 'ripple').map((output) => output.tag), ['Event.KelseyHouseWarning']);
  const next = director.advance(state);
  assert.ok(ofType(next, 'narration').some((output) => output.beatId === 'hp_owner_warning'), 'the house answers on the next beat');
});

test('ripple: outside a night it is answered in the same call', () => {
  const director = makeDirector({
    edit: (content) => {
      content.reactions.events.made_shots.ripple = { tag: 'Event.SpontaneousRoadTrip', when: { world: { campusRep: [0, 100] } } };
    },
  });
  const state = director.newGame({ playerId: 'remy', seed: 5 });
  const reaction = director.react(state, { type: 'made_shots' });
  assert.equal(reaction.rippleEvent, 'Event.SpontaneousRoadTrip');
  const said = Object.values(state.threads).flatMap((thread) => thread.messages).map((message) => message.text.toLowerCase());
  assert.ok(said.some((text) => text.includes('beach tomorrow')), 'the ripple pack answered in the chat');
});

// --- refusals ------------------------------------------------------------------------------------------

test('an event type with no rule is refused with unknown_event, and nothing changes', () => {
  const director = makeDirector();
  const state = hostedNight(director);
  const before = clone(state);
  for (const event of [{ type: 'nope' }, { type: '' }, { type: undefined }, {}, { type: 'toString' }, { type: 'freeTextKeywords' }, { type: 7 }, { type: null }]) {
    assert.throws(() => director.react(state, event), { name: 'DirectorError', code: 'unknown_event' }, JSON.stringify(event));
  }
  assert.throws(() => director.react(state), { code: 'unknown_event' });
  assert.throws(() => director.react(state, null), { code: 'unknown_event' });
  assert.deepEqual(state, before);
});

test('reactionRule: the rule for a type, and null for anything that is not one', () => {
  const director = makeDirector({ edit: (content) => { content.reactions._notes = 'writers read this'; } });
  const state = director.newGame({ playerId: 'remy', seed: 1 });
  assert.equal(reactionRule(director.engine, 'spilled_drink'), director.engine.content.reactions.events.spilled_drink);
  for (const type of ['_notes', 'freeTextKeywords', 'events', 'constructor', 'hasOwnProperty', '', undefined, null, 3]) {
    assert.equal(reactionRule(director.engine, type), null, String(type));
  }
  assert.throws(() => director.react(state, { type: '_notes' }), { code: 'unknown_event' });
});

test('an actor or target who is not in the cast is refused with unknown_character, and nothing changes', () => {
  const director = makeDirector();
  const state = hostedNight(director);
  const before = clone(state);
  assert.throws(() => director.react(state, { type: 'spilled_drink', targetId: 'nobody' }), { code: 'unknown_character' });
  assert.throws(() => director.react(state, { type: 'spilled_drink', actorId: 'nobody', targetId: 'dex' }), { code: 'unknown_character' });
  assert.deepEqual(state, before);
});

// --- the writer seam, determinism ----------------------------------------------------------------------

test('the writer seam sees the dialogue, the thought and the bystander\'s line', () => {
  const seen = [];
  const director = makeDirector({ rewrite: (kind, text, context) => { seen.push({ kind, text, context }); return kind === 'thought' ? `(${text})` : text; } });
  const state = hostedNight(director, { present: ['remy', 'dex', 'juno'] });
  seen.length = 0;
  const reaction = director.react(state, { type: 'spilled_drink', targetId: 'dex' });
  assert.deepEqual(seen.map((call) => call.kind), ['dialogue', 'thought', 'dialogue']);
  assert.deepEqual(seen.map((call) => call.context.from), ['dex', 'dex', 'juno']);
  assert.ok(seen.every((call) => call.context.event === 'spilled_drink'));
  assert.match(reaction.internalThought, /^\(.*\)$/);
});

function reactScript(director, state, viaJson) {
  const results = [];
  let save = state;
  const step = (work) => {
    if (viaJson) save = JSON.parse(JSON.stringify(save));
    results.push(work(save));
  };
  step((s) => director.startScenario(s, 'house_party', { present: [...HUMANS, 'biscuit'] }));
  for (const [n, type] of Object.keys(rules).entries()) {
    step((s) => director.react(s, { type, targetId: HUMANS[(n % 12) + 1], intensity: (n % 3) + 1 }));
  }
  step((s) => director.advance(s));
  step((s) => director.react(s, { type: 'spilled_drink', actorId: 'theo', targetId: 'remy' }));
  return { results, save };
}

test('react: the same seed and the same events give the same reactions', () => {
  const director = makeDirector();
  const one = reactScript(director, director.newGame({ playerId: 'remy', seed: 41 }), false);
  const two = reactScript(director, director.newGame({ playerId: 'remy', seed: 41 }), false);
  assert.deepEqual(two.results, one.results);
  assert.deepEqual(two.save, one.save);
});

test('react: a save sent through JSON between every call behaves the same', () => {
  const director = makeDirector();
  const plain = reactScript(director, director.newGame({ playerId: 'remy', seed: 41 }), false);
  const json = reactScript(director, director.newGame({ playerId: 'remy', seed: 41 }), true);
  assert.deepEqual(json.results, plain.results);
  assert.deepEqual(json.save, plain.save);
});

// --- the real rules ------------------------------------------------------------------------------------
// data/scenarios/reactions.json with the real cast, venues, calendar and lines, and one hosted night
// made up here (the real packs are not this test's business).

const dataFile = (path) => JSON.parse(readFileSync(new URL(`../../data/${path}`, import.meta.url), 'utf8'));

function realWorld() {
  const cast = dataFile('cast_seed.json');
  const venues = dataFile('scenarios/venues.json');
  const house = venues.find((venue) => venue.kind === 'house');
  const pack = {
    id: 'test_house_night', title: 'House night', kind: 'party', venue: house.id, hosted: true,
    offer: { tags: [], blurbs: ['A night at {venue}.', 'Something is on at {venue}.', 'People are coming over.'] },
    cast: { base: 'everyone', size: [30, 40], pet: true },
    phases: [{ id: 'main', label: 'Main', beats: [4, 4] }],
    beats: [{ id: 'thn_noise', max: 9, narration: ['The garage gets louder.'], effects: [{ op: 'world', partyEnergy: 2 }] }],
  };
  const content = {
    venues, calendar: dataFile('scenarios/calendar.json'), reactions: dataFile('scenarios/reactions.json'), lines: dataFile('scenarios/lines.json'), packs: [pack],
  };
  return { cast, content };
}

const real = realWorld();
const realTypes = Object.keys(real.content.reactions.events);
const TARGETS = ['explicit', 'host', 'owner', 'pet', 'nearest'];

test('real rules: the content loads without a single validator error', () => {
  const report = validateContent(real.content, real.cast);
  assert.deepEqual(report.errors, []);
  assert.ok(realTypes.length >= 30, `${realTypes.length} event types`);
});

test('real rules: every way of finding a target is used, and no other', () => {
  const used = new Set(realTypes.map((type) => real.content.reactions.events[type].target));
  assert.deepEqual([...used].sort(), [...TARGETS].sort());
});

for (const type of realTypes) {
  test(`real rules: ${type} gives the thirteen keys with bounded whole numbers at intensity 1, 2 and 3`, () => {
    const issues = [];
    const director = createDirector({ ...real, onIssue: (issue) => issues.push(issue) });
    const { cast } = director.engine;
    const rule = real.content.reactions.events[type];
    const players = cast.eligiblePlayerIds();
    for (const [n, playerId] of [players[0], players.at(-1)].entries()) {
      const others = cast.humanIds.filter((id) => id !== playerId);
      for (const intensity of [1, 2, 3]) {
        const night = director.newGame({ playerId, seed: 10 + n });
        director.startScenario(night, 'test_house_night');
        const home = director.newGame({ playerId, seed: 10 + n });
        for (const [where, state] of [['night', night], ['home', home]]) {
          for (const targetId of [others[intensity], undefined]) {
            const label = `${type} ×${intensity} (${where}, ${targetId ? 'named' : 'nobody named'})`;
            const who = targetId ?? null;
            const before = clone(state);
            const reaction = director.react(state, { type, targetId, intensity });
            assertReaction(reaction, { cast, playerId, label });
            // A rule with `needs` may answer with its `otherwise` instead: those have tests of their own (ground-rules.test.mjs).
            if (rule.needs) continue;

            // The numbers are the rule's own, for how the speaker reads the player, times the intensity.
            const read = reaction.speakerId ? inRun(director, before, (run) => disposition(run, reaction.speakerId, playerId)).result : null;
            const expected = expectedDeltas(rule, read, intensity, reaction.speakerId !== null);
            for (const key of Object.values(DELTA_KEYS)) assert.equal(reaction[key], expected[key], `${label}: ${key}`);
            if (reaction.speakerId) {
              assert.ok(rule.byDisposition[read].dialogue.length > 0 && rule.byDisposition[read].thought.length > 0, `${label}: lines for ${read}`);
              assert.equal(reaction.newMood, rule.byDisposition[read].mood, `${label}: mood`);
            }

            // Each way of finding the target lands on the right kind of speaker.
            if (rule.target === 'pet') assert.equal(reaction.speakerId, cast.petId, label);
            else assert.notEqual(reaction.speakerId, cast.petId, `${label}: the dog only answers what is about the dog`);
            if (rule.target === 'explicit' && who) assert.equal(reaction.speakerId, who, label);
            if (rule.target === 'nearest' && who) assert.equal(reaction.speakerId, who, label);
            if (rule.target === 'owner') assert.equal(reaction.speakerId, cast.ownerId === playerId ? reaction.speakerId : cast.ownerId, label);
            assert.deepEqual(clone(state), state, `${label}: the save is still plain JSON`);
          }
        }
      }
    }
    assert.deepEqual(issues, [], 'every slot in every line had somebody behind it');
  });
}

test('real rules: the same seed gives the same reactions, through JSON or not', () => {
  const director = createDirector(real);
  const playerId = director.engine.cast.eligiblePlayerIds()[0];
  const play = (viaJson) => {
    let save = director.newGame({ playerId, seed: 77 });
    director.startScenario(save, 'test_house_night');
    const reactions = [];
    for (const [n, type] of realTypes.entries()) {
      if (viaJson) save = JSON.parse(JSON.stringify(save));
      reactions.push(director.react(save, { type, intensity: (n % 3) + 1 }));
    }
    return { reactions, save };
  };
  const [one, two, json] = [play(false), play(false), play(true)];
  assert.deepEqual(two, one);
  assert.deepEqual(json, one);
});
