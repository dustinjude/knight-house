// The party planner: director.party.preview / send / cancel / start.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CONFLICT_KINDS, LIMITS, OWNER_MOODS, PARTY_EXTRAS, PARTY_OPENNESS, PARTY_SUPPLIES, RSVP_ANSWERS, RSVP_REASONS, changePair, changeWorld, setStatus, touchPair,
  whenHolds,
} from '../director-core.mjs';
import { HUMANS, clone, fixtureContent, inRun, makeDirector, ofType, partyPlan, play, styledAll } from './fixtures.mjs';

const lines = fixtureContent().lines;
const TODAY = '2025-08-18'; // a Monday in Welcome Week (a labelled week, not a named day)
const FRIDAY = '2025-08-29'; // a plain Friday: partyPlan()'s date
const HALLOWEEN = '2025-10-31';
const GUESTS = HUMANS.filter((id) => id !== 'remy');
const OTHER_CREW = ['wren', 'lark', 'sam_dex', 'kit'];
const answerIn = (forecast, id) => RSVP_ANSWERS.find((answer) => forecast[answer].includes(id));
const beef = (director, state, a, b) => inRun(director, state, (run) => changePair(run, a, b, { tension: 90 }, { limit: 100 }));
const setPair = (director, state, a, b, values) => inRun(director, state, (run) => Object.assign(touchPair(run, a, b), values));
// One director for the whole file: it keeps nothing between calls, the save is the only state.
const shared = makeDirector();
const fresh = (seed = 1, playerId = 'remy') => ({ director: shared, state: shared.newGame({ playerId, seed }) });

// --- preview -------------------------------------------------------------------------------------------

test('preview: the forecast has exactly the documented keys, with sane values', () => {
  for (let seed = 1; seed <= 20; seed++) {
    const { director, state } = fresh(seed);
    const forecast = director.party.preview(state, partyPlan({ extras: ['dj', 'pool'], openness: 'plus_ones' }));
    assert.deepEqual(Object.keys(forecast), ['expected', 'yes', 'maybe', 'no', 'vibe', 'dramaRisk', 'heatRisk', 'conflicts', 'ownerMood', 'notes']);
    assert.deepEqual([...forecast.yes, ...forecast.maybe, ...forecast.no].sort(), [...GUESTS].sort(), 'every invitee is in exactly one list');
    for (const list of [forecast.yes, forecast.maybe, forecast.no]) {
      assert.deepEqual(list, GUESTS.filter((id) => list.includes(id)), 'in cast order');
    }
    for (const key of ['vibe', 'dramaRisk', 'heatRisk']) {
      assert.ok(Number.isInteger(forecast[key]) && forecast[key] >= 0 && forecast[key] <= 100, `${key} ${forecast[key]}`);
    }
    assert.ok(Number.isInteger(forecast.expected) && forecast.expected >= forecast.yes.length);
    assert.ok(OWNER_MOODS.includes(forecast.ownerMood));
    assert.ok(forecast.notes.every((note) => typeof note === 'string' && note.length > 0 && !/[{}]/.test(note)));
    for (const conflict of forecast.conflicts) {
      assert.deepEqual(Object.keys(conflict), ['a', 'b', 'kind', 'text']);
      assert.ok(CONFLICT_KINDS.includes(conflict.kind));
    }
    assert.ok(forecast.conflicts.length <= 10);
  }
});

test('preview: it reads the save and never changes it, and never rolls', () => {
  for (let seed = 1; seed <= 10; seed++) {
    const { director, state } = fresh(seed);
    beef(director, state, 'nico', 'ivy');
    const before = clone(state);
    for (const plan of [partyPlan(), partyPlan({ openness: 'posted', extras: [...PARTY_EXTRAS], neighborsWarned: true }), partyPlan({ date: HALLOWEEN, invited: [] })]) {
      const copy = clone(plan);
      director.party.preview(state, plan);
      assert.deepEqual(plan, copy, 'nor the plan it was handed');
    }
    assert.deepEqual(state, before);
  }
});

test('preview: the same plan in the same save always gets the same forecast, through JSON as well', () => {
  const { director, state } = fresh(7);
  const plan = partyPlan({ extras: ['beer_pong'], openness: 'posted' });
  const first = director.party.preview(state, plan);
  for (let n = 0; n < 5; n++) assert.deepEqual(director.party.preview(state, plan), first);
  assert.deepEqual(director.party.preview(JSON.parse(JSON.stringify(state)), JSON.parse(JSON.stringify(plan))), first);
  // Other things going on do not move it: the answer is tied to the plan and the person, not to the dice.
  director.sendChat(state, { threadId: 'crew', text: 'who is around' });
  director.sendChat(state, { threadId: 'dm:kit', text: 'hello?' });
  assert.deepEqual(director.party.preview(state, plan), first);
  // The order the guest list was written in does not matter either.
  assert.deepEqual(director.party.preview(state, { ...plan, invited: [...plan.invited].reverse() }), first);
});

test('preview: a different save, date or guest list gives a different forecast', () => {
  const { director, state } = fresh(7);
  const base = director.party.preview(state, partyPlan());
  const other = makeDirector().newGame({ playerId: 'remy', seed: 8 });
  assert.notDeepEqual(director.party.preview(other, partyPlan()), base);
  assert.notDeepEqual(director.party.preview(state, partyPlan({ date: '2025-09-05' })).yes, base.yes);
});

test('preview: only scenarioId and date are needed; the rest has defaults', () => {
  const { director, state } = fresh(3);
  const forecast = director.party.preview(state, { scenarioId: 'house_party', date: FRIDAY });
  assert.deepEqual([forecast.expected, forecast.yes, forecast.maybe, forecast.no, forecast.conflicts], [0, [], [], [], []]);
  assert.ok(forecast.notes.includes('Nobody is on the list yet.'));
  const full = director.party.preview(state, { scenarioId: 'house_party', date: FRIDAY, invited: GUESTS });
  assert.deepEqual(full, director.party.preview(state, partyPlan()), 'invite_only, byob, no extras, nobody warned');
});

test('preview: the player and the dog are not guests', () => {
  const { director, state } = fresh(3);
  const forecast = director.party.preview(state, partyPlan({ invited: ['remy', 'biscuit', 'olive', 'olive', 'dex'] }));
  assert.deepEqual([...forecast.yes, ...forecast.maybe, ...forecast.no].sort(), ['dex', 'olive']);
});

const BAD_PLANS = [
  ['no plan', undefined, 'bad_plan'],
  ['a plan that is a list', [], 'bad_plan'],
  ['a scenario that does not exist', partyPlan({ scenarioId: 'yacht_party' }), 'unknown_scenario'],
  ['no scenario', { date: FRIDAY }, 'unknown_scenario'],
  ['a night the house does not host', partyPlan({ scenarioId: 'pub_night' }), 'bad_plan'],
  ['an overlay pack', partyPlan({ scenarioId: 'ov_messy' }), 'unknown_scenario'],
  ['a date that is not a date', partyPlan({ date: 'friday' }), 'bad_date'],
  ['no date', partyPlan({ date: undefined }), 'bad_date'],
  ['a date before the school year', partyPlan({ date: '2025-08-01' }), 'bad_date'],
  ['a guest list that is not a list', partyPlan({ invited: 'everyone' }), 'bad_plan'],
  ['a guest who is not in the cast', partyPlan({ invited: ['olive', 'nobody'] }), 'unknown_character'],
  ['an openness nobody defined', partyPlan({ openness: 'secret' }), 'bad_plan'],
  ['an extra nobody defined', partyPlan({ extras: ['dj', 'bouncy_castle'] }), 'bad_plan'],
  ['extras that are not a list', partyPlan({ extras: 'dj' }), 'bad_plan'],
  ['supplies nobody defined', partyPlan({ supplies: 'catered' }), 'bad_plan'],
];

for (const [what, plan, code] of BAD_PLANS) {
  test(`preview and send: ${what} is refused with ${code}, and nothing changes`, () => {
    const { director, state } = fresh(2);
    const before = clone(state);
    assert.throws(() => director.party.preview(state, plan), { name: 'DirectorError', code });
    assert.throws(() => director.party.send(state, plan), { name: 'DirectorError', code });
    assert.deepEqual(state, before);
  });
}

test('preview and send: a date that has passed is refused; today is fine', () => {
  const { director, state } = fresh(2);
  director.nextDay(state);
  assert.throws(() => director.party.preview(state, partyPlan({ date: TODAY })), { code: 'bad_date' });
  assert.throws(() => director.party.send(state, partyPlan({ date: TODAY })), { code: 'bad_date' });
  assert.ok(director.party.preview(state, partyPlan({ date: '2025-08-19' })));
});

test('preview: the vocabularies are exported', () => {
  assert.deepEqual(PARTY_OPENNESS, ['invite_only', 'plus_ones', 'posted']);
  assert.deepEqual(PARTY_EXTRAS, ['beer_pong', 'dj', 'pool', 'firepit', 'movie_room']);
  assert.deepEqual(PARTY_SUPPLIES, ['byob', 'chip_in', 'host_covers']);
  assert.deepEqual(RSVP_ANSWERS, ['yes', 'maybe', 'no']);
  assert.deepEqual([...CONFLICT_KINDS].sort(), ['beef', 'cross_group', 'exes', 'namesakes']);
  assert.deepEqual(OWNER_MOODS, ['fine', 'wary', 'no']);
  assert.deepEqual(RSVP_REASONS, { yes: ['partner', 'family', 'friend', 'special'], no: ['beef', 'exes', 'busy', 'otherGroup'] });
  assert.deepEqual(Object.keys(lines.rsvp.yesBecause), RSVP_REASONS.yes, 'the keys of the line tables');
  assert.deepEqual(Object.keys(lines.rsvp.noBecause), RSVP_REASONS.no);
});

// --- the forecast's numbers ---------------------------------------------------------------------------

test('forecast: expected is the yeses, half the maybes, and walk-ins when the door is open', () => {
  const { director, state } = fresh(4);
  const closed = director.party.preview(state, partyPlan());
  assert.equal(closed.expected, closed.yes.length + Math.round(closed.maybe.length / 2));
  const plus = director.party.preview(state, partyPlan({ openness: 'plus_ones' }));
  assert.equal(plus.expected, closed.expected + Math.round(closed.yes.length * 0.25));
  const posted = director.party.preview(state, partyPlan({ openness: 'posted' }));
  assert.equal(posted.expected, plus.expected + 3);
  assert.deepEqual([plus.yes, posted.yes], [closed.yes, closed.yes], 'who answers what does not depend on the door');
});

test('forecast: extras, supplies and an open door raise the vibe; an open door and a DJ raise the heat', () => {
  const { director, state } = fresh(4);
  const plain = director.party.preview(state, partyPlan());
  for (const extra of PARTY_EXTRAS) {
    const withExtra = director.party.preview(state, partyPlan({ extras: [extra] }));
    assert.ok(withExtra.vibe > plain.vibe, `${extra} adds to the vibe`);
    assert.ok(withExtra.heatRisk >= plain.heatRisk, `${extra} never lowers the heat`);
  }
  assert.ok(director.party.preview(state, partyPlan({ extras: ['dj'] })).heatRisk > director.party.preview(state, partyPlan({ extras: ['movie_room'] })).heatRisk);
  assert.ok(director.party.preview(state, partyPlan({ extras: ['movie_room'] })).dramaRisk < plain.dramaRisk);
  assert.ok(director.party.preview(state, partyPlan({ supplies: 'host_covers' })).vibe > plain.vibe);
  const posted = director.party.preview(state, partyPlan({ openness: 'posted' }));
  assert.ok(posted.heatRisk > plain.heatRisk && posted.dramaRisk > plain.dramaRisk);
  assert.ok(posted.notes.some((note) => note.startsWith('Posted publicly')));
});

test('forecast: warning the neighbors takes the edge off the heat', () => {
  const { director, state } = fresh(4);
  state.world.houseHeat = 50;
  const loud = director.party.preview(state, partyPlan({ extras: ['dj'], openness: 'posted' }));
  const warned = director.party.preview(state, partyPlan({ extras: ['dj'], openness: 'posted', neighborsWarned: true }));
  assert.ok(warned.heatRisk <= loud.heatRisk - 10, `${warned.heatRisk} against ${loud.heatRisk}`);
  assert.ok(warned.notes.some((note) => note.includes('neighbors have been warned')));
  assert.ok(loud.notes.includes('Nobody has warned the neighbors.'));
});

test('forecast: conflicts name the pairs who are trouble in one room, worst first', () => {
  const { director, state } = fresh(4);
  const calm = director.party.preview(state, partyPlan());
  assert.deepEqual(calm.conflicts, [{ a: 'sam_home', b: 'sam_dex', kind: 'namesakes', text: 'two people called Sam are on the list' }]);

  beef(director, state, 'nico', 'ivy');
  inRun(director, state, (run) => {
    setStatus(run, 'juno', 'theo', 'dating');
    setStatus(run, 'juno', 'theo', 'exes');
    Object.assign(touchPair(run, 'milo', 'kit'), { tension: 40 });
  });
  beef(director, state, 'remy', 'lark');
  const { conflicts, dramaRisk, vibe } = director.party.preview(state, partyPlan());
  assert.deepEqual(conflicts.map((conflict) => conflict.kind), ['beef', 'beef', 'exes', 'cross_group', 'namesakes']);
  assert.deepEqual(conflicts.map((conflict) => conflict.text), [
    'you and Lark have beef', 'Nico and Ivy have beef', 'Juno and Theo are exes', 'Milo and Kit do not get along', 'two people called Sam are on the list',
  ]);
  assert.ok(dramaRisk > calm.dramaRisk + 30);
  assert.ok(vibe < calm.vibe);
  // Only pairs who are both on the list count.
  const without = director.party.preview(state, partyPlan({ invited: GUESTS.filter((id) => id !== 'ivy') }));
  assert.equal(without.conflicts.some((conflict) => conflict.text.includes('Ivy')), false);
});

// --- the owner -----------------------------------------------------------------------------------------

test('owner: fine when the house is calm, wary when it is not, and a no when houseHeat and mess are high', () => {
  for (let seed = 1; seed <= 30; seed++) {
    const { director, state } = fresh(seed);
    const mood = (houseHeat, mess) => {
      Object.assign(state.world, { houseHeat, mess });
      return director.party.preview(state, partyPlan()).ownerMood;
    };
    assert.equal(mood(10, 15), 'fine', `seed ${seed}`);
    assert.equal(mood(60, 60), 'wary', `seed ${seed}`);
    assert.equal(mood(85, 85), 'no', `seed ${seed}`);
    assert.equal(mood(100, 100), 'no', `seed ${seed}`);
    const order = [[0, 0], [30, 30], [50, 50], [70, 70], [90, 90]].map(([heat, mess]) => OWNER_MOODS.indexOf(mood(heat, mess)));
    assert.deepEqual(order, [...order].sort((x, y) => x - y), 'never more relaxed as the house gets worse');
  }
});

test('owner: trust with the player, a public post and a word with the neighbors all weigh in', () => {
  const { director, state } = fresh(3);
  Object.assign(state.world, { houseHeat: 80, mess: 75 });
  const mood = (plan = {}) => director.party.preview(state, partyPlan(plan)).ownerMood;
  setPair(director, state, 'remy', 'olive', { trust: 50 });
  assert.equal(mood(), 'no');
  setPair(director, state, 'remy', 'olive', { trust: 95 });
  assert.equal(mood(), 'wary', 'the owner stretches for someone they trust');
  Object.assign(state.world, { houseHeat: 35, mess: 35 });
  setPair(director, state, 'remy', 'olive', { trust: 62 });
  assert.equal(mood(), 'fine');
  assert.equal(mood({ openness: 'posted' }), 'wary');
  assert.equal(mood({ openness: 'posted', neighborsWarned: true }), 'fine');
});

test('owner: when the player owns the house it is always fine, and nobody is asked', () => {
  const { director, state } = fresh(3, 'olive');
  Object.assign(state.world, { houseHeat: 100, mess: 100 });
  const plan = partyPlan({ invited: HUMANS.filter((id) => id !== 'olive'), openness: 'posted' });
  assert.equal(director.party.preview(state, plan).ownerMood, 'fine');
  const out = director.party.send(state, plan);
  assert.equal(state.party.status, 'planned');
  assert.equal(state.party.approval, null);
  assert.equal(ofType(out, 'chat').some((chat) => chat.threadId.startsWith('dm:')), false);
  assert.equal(director.view(state).party.approval, null);
});

test('owner says no: a DM with the answer, a toast, and no invites', () => {
  const { director, state } = fresh(3);
  Object.assign(state.world, { houseHeat: 90, mess: 90 });
  const out = director.party.send(state, partyPlan());
  assert.deepEqual(out.map((output) => output.type), ['chat', 'toast']);
  const [dm] = ofType(out, 'chat');
  assert.deepEqual([dm.threadId, dm.message.from], ['dm:olive', 'olive']);
  assert.ok(styledAll(director, state, 'olive', lines.owner.no).includes(dm.message.text), dm.message.text);
  assert.equal(out[1].text, 'Olive said no. No invites went out.');
  assert.equal(state.party.status, 'refused');
  assert.deepEqual(state.party.approval, { answer: 'no', text: dm.message.text, conditions: [] });
  assert.deepEqual(state.party.rsvps, {});
  assert.equal(Object.keys(state.threads).some((id) => id.startsWith('plan:')), false);
  assert.deepEqual(ofType(out, 'rsvp'), []);
  assert.deepEqual(state.feed, []);
});

test('owner says no: the party cannot be started, and a new plan can be sent once the house has calmed down', () => {
  const { director, state } = fresh(3);
  Object.assign(state.world, { houseHeat: 90, mess: 90 });
  director.party.send(state, partyPlan({ date: TODAY }));
  assert.throws(() => director.party.start(state), { name: 'DirectorError', code: 'party_refused' });
  assert.equal(state.scenario, null);
  Object.assign(state.world, { houseHeat: 10, mess: 10 });
  const out = director.party.send(state, partyPlan({ date: TODAY }));
  assert.equal(state.party.status, 'planned');
  assert.equal(state.party.approval.answer, 'fine');
  assert.ok(ofType(out, 'rsvp').length > 0);
});

test('owner is wary: it goes ahead, on a condition, and the night starts on thin ice', () => {
  const { director, state } = fresh(3);
  Object.assign(state.world, { houseHeat: 60, mess: 60 });
  const out = director.party.send(state, partyPlan({ date: TODAY }));
  const [dm] = ofType(out, 'chat');
  assert.ok(styledAll(director, state, 'olive', lines.owner.wary).includes(dm.message.text), dm.message.text);
  assert.deepEqual(state.party.approval, { answer: 'wary', text: dm.message.text, conditions: ['one_warning'] });
  assert.equal(state.party.status, 'planned');
  const heat = state.world.houseHeat;
  director.party.start(state);
  assert.equal(state.scenario.flags.owner_wary, true);
  assert.equal(state.world.houseHeat, heat + 5);
});

// --- who comes -----------------------------------------------------------------------------------------

test('RSVP: someone with beef toward another guest is much less likely to come', () => {
  const tally = { calm: { yes: 0, maybe: 0, no: 0 }, beef: { yes: 0, maybe: 0, no: 0 }, apart: { yes: 0, maybe: 0, no: 0 } };
  for (let seed = 1; seed <= 150; seed++) {
    const { director, state } = fresh(seed);
    tally.calm[answerIn(director.party.preview(state, partyPlan()), 'nico')] += 1;
    beef(director, state, 'nico', 'ivy');
    tally.beef[answerIn(director.party.preview(state, partyPlan()), 'nico')] += 1;
    // The beef only matters when the other one is invited too.
    tally.apart[answerIn(director.party.preview(state, partyPlan({ invited: GUESTS.filter((id) => id !== 'ivy') })), 'nico')] += 1;
  }
  assert.ok(tally.calm.yes > 30, `without the beef Nico said yes ${tally.calm.yes} times of 150`);
  assert.ok(tally.beef.yes < tally.calm.yes / 4, `with it: ${tally.beef.yes} yes against ${tally.calm.yes}`);
  assert.ok(tally.beef.no > tally.calm.no + 60, `with it: ${tally.beef.no} no against ${tally.calm.no}`);
  assert.ok(tally.apart.yes > tally.beef.yes + 20, `with Ivy off the list: ${tally.apart.yes} yes`);
});

test('RSVP: for one person in one save, beef never makes the answer better', () => {
  const rank = { yes: 2, maybe: 1, no: 0 };
  for (let seed = 1; seed <= 60; seed++) {
    const { director, state } = fresh(seed);
    const calm = director.party.preview(state, partyPlan());
    beef(director, state, 'nico', 'ivy');
    const tense = director.party.preview(state, partyPlan());
    for (const id of ['nico', 'ivy']) assert.ok(rank[answerIn(tense, id)] <= rank[answerIn(calm, id)], `seed ${seed}: ${id}`);
  }
});

test('RSVP: the other crew comes far more often when the bridge is invited', () => {
  const tally = { with: { yes: 0, maybe: 0, no: 0 }, without: { yes: 0, maybe: 0, no: 0 } };
  for (let seed = 1; seed <= 150; seed++) {
    const { director, state } = fresh(seed);
    const withBridge = director.party.preview(state, partyPlan());
    const withoutBridge = director.party.preview(state, partyPlan({ invited: GUESTS.filter((id) => id !== 'dex') }));
    for (const id of OTHER_CREW) {
      tally.with[answerIn(withBridge, id)] += 1;
      tally.without[answerIn(withoutBridge, id)] += 1;
    }
    if (OTHER_CREW.every((id) => withoutBridge.no.includes(id))) {
      assert.ok(withoutBridge.notes.includes('Without Dex the other crew mostly stays home.'), `seed ${seed}`);
    }
    assert.equal(withBridge.notes.some((note) => note.startsWith('Without Dex')) && !withBridge.no.includes('dex'), false);
  }
  const coming = (side) => side.yes + side.maybe;
  assert.ok(coming(tally.with) > coming(tally.without) * 3, `with Dex ${coming(tally.with)} of 600 might come, without ${coming(tally.without)}`);
  assert.ok(tally.with.yes > tally.without.yes + 40, `yes: ${tally.with.yes} against ${tally.without.yes}`);
  assert.ok(tally.without.no > 500, `without Dex ${tally.without.no} of 600 said no`);
});

test('RSVP: the home crew does not care whether the bridge is invited', () => {
  for (let seed = 1; seed <= 40; seed++) {
    const { director, state } = fresh(seed);
    const withBridge = director.party.preview(state, partyPlan());
    const withoutBridge = director.party.preview(state, partyPlan({ invited: GUESTS.filter((id) => id !== 'dex') }));
    for (const id of ['olive', 'pax', 'juno', 'theo', 'nico', 'ivy', 'sam_home']) {
      assert.equal(answerIn(withoutBridge, id), answerIn(withBridge, id), `seed ${seed}: ${id}`);
    }
  }
});

test('RSVP: a named day brings more people out than a plain Friday; a labelled week is not a named day', () => {
  let [friday, halloween, welcomeWeek] = [0, 0, 0];
  for (let seed = 1; seed <= 100; seed++) {
    const { director, state } = fresh(seed);
    friday += director.party.preview(state, partyPlan()).yes.length;
    const big = director.party.preview(state, partyPlan({ date: HALLOWEEN }));
    halloween += big.yes.length;
    assert.ok(big.notes.includes('It is Halloween: people make the effort.'));
    const week = director.party.preview(state, partyPlan({ date: '2025-08-22' }));
    welcomeWeek += week.yes.length;
    assert.equal(week.notes.some((note) => note.startsWith('It is ')), false);
  }
  assert.ok(halloween > friday * 1.3, `${halloween} yeses on Halloween against ${friday} on a Friday`);
  assert.ok(welcomeWeek < friday * 1.15, `a Friday in Welcome Week is just a Friday: ${welcomeWeek} against ${friday}`);
});

test('RSVP: the people who live there and the sociable ones come most; trust with the player pulls people in', () => {
  const yes = Object.fromEntries(GUESTS.map((id) => [id, 0]));
  let [close, distant] = [0, 0];
  for (let seed = 1; seed <= 150; seed++) {
    const { director, state } = fresh(seed);
    const forecast = director.party.preview(state, partyPlan());
    for (const id of forecast.yes) yes[id] += 1;
    setPair(director, state, 'remy', 'ivy', { trust: 95 });
    close += director.party.preview(state, partyPlan()).yes.includes('ivy') ? 1 : 0;
    setPair(director, state, 'remy', 'ivy', { trust: 15 });
    distant += director.party.preview(state, partyPlan()).yes.includes('ivy') ? 1 : 0;
  }
  const average = (ids) => ids.reduce((sum, id) => sum + yes[id], 0) / ids.length;
  assert.ok(average(['juno', 'theo']) > average(['nico', 'ivy', 'sam_home']) + 30, 'housemates against friends');
  assert.ok(average(['nico', 'ivy', 'sam_home']) > average(OTHER_CREW) + 20, 'the home crew against the other one');
  assert.ok(close > distant + 50, `Ivy said yes ${close} times as a close friend and ${distant} times as a stranger`);
});

test('RSVP: the reason given fits who is on the list', () => {
  const seen = new Set();
  for (let seed = 1; seed <= 60; seed++) {
    const { director, state } = fresh(seed);
    beef(director, state, 'nico', 'ivy');
    director.party.send(state, partyPlan({ date: HALLOWEEN, invited: GUESTS.filter((id) => id !== 'dex') }));
    director.jumpTo(state, '2025-08-20');
    for (let n = 0; n < 4; n++) director.passTime(state);
    const { rsvps } = state.party;
    assert.equal(Object.keys(rsvps).length, GUESTS.length - 1);
    for (const [id, rsvp] of Object.entries(rsvps)) {
      seen.add(`${rsvp.answer}:${rsvp.reason}`);
      if (rsvp.answer === 'maybe') assert.equal(rsvp.reason, null);
      if (rsvp.answer === 'yes') assert.ok(rsvp.reason === null || RSVP_REASONS.yes.includes(rsvp.reason), `yes because ${rsvp.reason}`);
      if (rsvp.answer === 'no') assert.ok(RSVP_REASONS.no.includes(rsvp.reason), `no because ${rsvp.reason}`);
      if (rsvp.reason === 'partner') assert.deepEqual([id, rsvp.about].sort(), ['olive', 'pax']);
      if (rsvp.reason === 'family') assert.deepEqual([id, rsvp.about].sort(), ['lark', 'wren']);
      if (rsvp.reason === 'beef') assert.deepEqual([id, rsvp.about].sort(), ['ivy', 'nico']);
      if (rsvp.reason === 'otherGroup') assert.ok(OTHER_CREW.includes(id), 'only the other crew stays away for that');
      if (rsvp.reason === 'friend') assert.ok(rsvp.about && rsvp.about !== 'remy' && rsvp.about !== id);
      if (['special', 'busy', 'otherGroup', null].includes(rsvp.reason)) assert.equal(rsvp.about, null);
    }
  }
  for (const combo of ['yes:null', 'yes:partner', 'yes:special', 'maybe:null', 'no:beef', 'no:otherGroup']) assert.ok(seen.has(combo), `never saw ${combo}`);
});

// --- sending -------------------------------------------------------------------------------------------

test('send: the owner answers first, then the invites go out as a thread and the first RSVPs come straight back', () => {
  const { director, state } = fresh(3);
  const out = director.party.send(state, partyPlan());
  const types = out.map((output) => output.type);
  assert.deepEqual(types.slice(0, 2), ['chat', 'chat']);
  assert.equal(out[0].threadId, 'dm:olive');
  assert.ok(styledAll(director, state, 'olive', lines.owner.fine).includes(out[0].message.text));

  const { party } = state;
  assert.deepEqual(Object.keys(party), ['id', 'plan', 'rsvps', 'approval', 'status', 'slots', 'threadId']);
  assert.equal(party.status, 'planned');
  assert.equal(party.threadId, `plan:${party.id}`);
  assert.deepEqual(party.plan, { scenarioId: 'house_party', date: FRIDAY, invited: GUESTS, openness: 'invite_only', extras: [], supplies: 'byob', neighborsWarned: false });

  const thread = state.threads[party.threadId];
  assert.deepEqual([thread.kind, thread.name, thread.members], ['plan', 'House party · Friday', HUMANS]);
  assert.deepEqual([out[1].threadId, out[1].message.from, out[1].message.system, out[1].message.text], [party.threadId, 'remy', true, 'House party at the house, Friday']);

  const rsvps = ofType(out, 'rsvp');
  assert.ok(rsvps.length > 0 && rsvps.length < GUESTS.length, `${rsvps.length} answers at once`);
  assert.deepEqual(types.slice(2), rsvps.flatMap(() => ['rsvp', 'chat']), 'each answer is an rsvp and a line in the thread');
  assert.deepEqual(Object.keys(party.rsvps), rsvps.map((rsvp) => rsvp.charId));
  assert.equal(state.feed.length, 0, 'invite only: nothing on the feed');
});

test('send: each RSVP is an output with the documented keys and a chat line from the right table', () => {
  let checked = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const { director, state } = fresh(seed);
    beef(director, state, 'nico', 'ivy');
    const out = [...director.party.send(state, partyPlan({ date: HALLOWEEN }))];
    director.jumpTo(state, '2025-08-20');
    for (let n = 0; n < 3; n++) out.push(...director.passTime(state));
    const threadId = state.party.threadId;
    for (const [at, output] of out.entries()) {
      if (output.type !== 'rsvp') continue;
      assert.deepEqual(Object.keys(output), ['type', 'charId', 'answer', 'reason']);
      const stored = state.party.rsvps[output.charId];
      assert.deepEqual([output.answer, output.reason], [stored.answer, stored.reason]);
      const chat = out[at + 1];
      assert.deepEqual([chat.type, chat.threadId, chat.message.from], ['chat', threadId, output.charId]);
      const table = !output.reason ? lines.rsvp[output.answer] : output.answer === 'yes' ? lines.rsvp.yesBecause[output.reason] : lines.rsvp.noBecause[output.reason];
      const ctx = { roles: stored.about ? { a: stored.about } : {}, venueId: 'home', extra: { date: 'Halloween' } };
      assert.ok(styledAll(director, state, output.charId, table, ctx).includes(chat.message.text), `${output.charId} ${output.answer}/${output.reason}: "${chat.message.text}"`);
      assert.equal(/[{}]/.test(chat.message.text), false);
      checked += 1;
    }
    assert.equal(ofType(out, 'rsvp').length, GUESTS.length, `seed ${seed}: everyone answered exactly once`);
  }
  assert.equal(checked, 40 * GUESTS.length);
});

test('send: about half answer at once, the rest over the day, and a toast says when everyone has', () => {
  let atOnce = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const { director, state } = fresh(seed);
    const sent = director.party.send(state, partyPlan());
    atOnce += ofType(sent, 'rsvp').length;
    const counts = [Object.keys(state.party.rsvps).length];
    const toasts = ofType(sent, 'toast');
    for (let n = 0; n < 3; n++) {
      toasts.push(...ofType(director.passTime(state), 'toast'));
      counts.push(Object.keys(state.party.rsvps).length);
    }
    assert.deepEqual(counts, [...counts].sort((x, y) => x - y), 'answers only ever come in');
    assert.equal(counts.at(-1), GUESTS.length, `seed ${seed}: everyone has answered by the next morning`);
    const done = toasts.filter((toast) => toast.text.startsWith('Everyone has answered'));
    assert.equal(done.length, 1);
    const tally = (answer) => Object.values(state.party.rsvps).filter((rsvp) => rsvp.answer === answer).length;
    assert.equal(done[0].text, `Everyone has answered: ${tally('yes')} yes, ${tally('maybe')} maybe, ${tally('no')} no.`);
    assert.deepEqual(ofType(director.passTime(state), 'rsvp'), [], 'and nobody answers twice');
  }
  const share = atOnce / (60 * GUESTS.length);
  assert.ok(share > 0.33 && share < 0.57, `${Math.round(share * 100)}% answered at once`);
});

test('send: the answers that come back at once are the ones the preview promised', () => {
  for (let seed = 1; seed <= 40; seed++) {
    const { director, state } = fresh(seed);
    const plan = partyPlan({ openness: 'plus_ones', extras: ['firepit'] });
    const forecast = director.party.preview(state, plan);
    const out = director.party.send(state, plan);
    for (const rsvp of ofType(out, 'rsvp')) assert.equal(rsvp.answer, answerIn(forecast, rsvp.charId), `seed ${seed}: ${rsvp.charId}`);
    assert.deepEqual(director.view(state).party.forecast, forecast, 'and the forecast has not moved');
  }
});

test('send: posted publicly, the invite also goes on the feed as the player\'s post', () => {
  const { director, state } = fresh(3);
  const out = director.party.send(state, partyPlan({ openness: 'posted' }));
  const [feed] = ofType(out, 'feed');
  assert.deepEqual([feed.item.from, feed.item.kind, feed.item.caption, feed.item.scene.tags], ['remy', 'post', 'House party at the house, Friday', ['party']]);
  assert.equal(state.feed[0].seen, true);
});

test('send: the day of a named date is what the invite calls it', () => {
  const { director, state } = fresh(3);
  director.party.send(state, partyPlan({ date: HALLOWEEN }));
  const thread = state.threads[state.party.threadId];
  assert.equal(thread.name, 'House party · Halloween');
  assert.equal(thread.messages[0].text, 'House party at the house, Halloween');
});

test('send: one plan at a time', () => {
  const { director, state } = fresh(3);
  director.party.send(state, partyPlan());
  const before = clone(state);
  assert.throws(() => director.party.send(state, partyPlan({ date: HALLOWEEN })), { name: 'DirectorError', code: 'party_exists' });
  assert.deepEqual(state, before);
});

test('send: old plan threads do not pile up (LIMITS.planThreads, the three newest)', () => {
  const { director, state } = fresh(3);
  assert.equal(LIMITS.planThreads, 3, 'the bound a host reads is the one the save keeps');
  const kept = [];
  for (let n = 0; n < 6; n++) {
    director.party.send(state, partyPlan());
    kept.push(Object.values(state.threads).filter((thread) => thread.kind === 'plan').length);
    director.party.cancel(state);
  }
  assert.deepEqual(kept, [1, 2, 3, 3, 3, 3]);
  const plans = Object.values(state.threads).filter((thread) => thread.kind === 'plan');
  assert.equal(plans.length, LIMITS.planThreads);
  assert.equal(plans.at(-1).messages.at(-1).text, 'House party is off');
});

// --- cancelling ----------------------------------------------------------------------------------------

test('cancel: whoever had said yes is a little annoyed, and nobody else is', () => {
  for (let seed = 1; seed <= 20; seed++) {
    const { director, state } = fresh(seed);
    director.party.send(state, partyPlan());
    director.passTime(state);
    const { rsvps, threadId } = state.party;
    const saidYes = Object.keys(rsvps).filter((id) => rsvps[id].answer === 'yes');
    assert.ok(saidYes.length > 0, `seed ${seed}: somebody said yes`);
    const trustBefore = Object.fromEntries(GUESTS.map((id) => [id, inRun(director, clone(state), (run) => touchPair(run, 'remy', id).trust).result]));
    const moods = Object.fromEntries(GUESTS.map((id) => [id, state.chars[id].mood]));

    const out = director.party.cancel(state);
    assert.equal(state.party, null);
    for (const id of GUESTS) {
      const now = inRun(director, clone(state), (run) => touchPair(run, 'remy', id).trust).result;
      if (saidYes.includes(id)) {
        assert.equal(now, trustBefore[id] - 2, `seed ${seed}: ${id} said yes`);
        assert.equal(state.chars[id].mood, 'annoyed');
      } else {
        assert.equal(now, trustBefore[id], `seed ${seed}: ${id} had not said yes`);
        assert.equal(state.chars[id].mood, moods[id]);
      }
    }
    assert.deepEqual(out.map((output) => output.type), ['chat', 'toast']);
    assert.deepEqual([out[0].threadId, out[0].message.from, out[0].message.system, out[0].message.text], [threadId, 'remy', true, 'House party is off']);
    assert.equal(out[1].text, 'House party is cancelled.');
    assert.equal(director.view(state).party, null);
  }
});

test('cancel: with nothing planned it is refused; afterwards a new plan can go out', () => {
  const { director, state } = fresh(3);
  assert.throws(() => director.party.cancel(state), { name: 'DirectorError', code: 'no_party' });
  director.party.send(state, partyPlan());
  director.party.cancel(state);
  assert.throws(() => director.party.cancel(state), { code: 'no_party' });
  director.party.send(state, partyPlan({ date: HALLOWEEN }));
  assert.equal(state.party.plan.date, HALLOWEEN);
});

test('cancel: a plan the owner refused can be cleared, and costs nothing', () => {
  const { director, state } = fresh(3);
  Object.assign(state.world, { houseHeat: 90, mess: 90 });
  director.party.send(state, partyPlan());
  const pairs = clone(state.pairs);
  const out = director.party.cancel(state);
  assert.deepEqual(out.map((output) => output.type), ['toast']);
  assert.equal(state.party, null);
  assert.deepEqual(state.pairs, pairs);
});

// --- starting ------------------------------------------------------------------------------------------

// A plan for tonight, sent and started: the outputs of both, and who had said what.
function thrown(seed, plan = {}) {
  const { director, state } = fresh(seed);
  const sent = director.party.send(state, partyPlan({ date: TODAY, ...plan }));
  const started = director.party.start(state);
  const answers = Object.fromEntries([...ofType(sent, 'rsvp'), ...ofType(started, 'rsvp')].map((rsvp) => [rsvp.charId, rsvp.answer]));
  return { director, state, sent, started, answers };
}

test('start: the night begins with everyone who said yes, nobody who said no, and some of the maybes', () => {
  let [maybes, came] = [0, 0];
  for (let seed = 1; seed <= 80; seed++) {
    const { state, started, answers } = thrown(seed);
    assert.deepEqual(Object.keys(answers).sort(), [...GUESTS].sort(), 'whoever had not answered yet does so now');
    const { present } = state.scenario;
    assert.ok(present.includes('remy'), 'the player is at their own party');
    assert.ok(present.includes('biscuit'), 'and so is the dog');
    for (const id of GUESTS) {
      if (answers[id] === 'yes') assert.ok(present.includes(id), `seed ${seed}: ${id} said yes`);
      if (answers[id] === 'no') assert.equal(present.includes(id), false, `seed ${seed}: ${id} said no`);
      if (answers[id] === 'maybe') {
        maybes += 1;
        came += present.includes(id) ? 1 : 0;
      }
    }
    assert.equal(state.party, null, 'the plan is used up');
    assert.equal(state.scenario.id, 'house_party');
    assert.equal(state.scenario.playerHost, true);
    const [start] = ofType(started, 'scenario');
    assert.deepEqual([start.event, start.scenarioId], ['start', 'house_party']);
    assert.deepEqual(state.threads[state.scenario.threadId].members, present.filter((id) => id !== 'biscuit'));
  }
  const share = came / maybes;
  assert.ok(share > 0.35 && share < 0.65, `${came} of ${maybes} maybes turned up`);
});

test('start: invite only means nobody who was not invited', () => {
  for (let seed = 1; seed <= 40; seed++) {
    const invited = ['olive', 'juno', 'theo', 'dex', 'nico'];
    const { state } = thrown(seed, { invited });
    for (const id of state.scenario.present) assert.ok(['remy', 'biscuit', ...invited].includes(id), `seed ${seed}: ${id} was not invited`);
  }
});

test('start: with plus-ones welcome, a guest sometimes brings their partner or a close friend, never someone who said no', () => {
  let broughtPartner = 0;
  let olives = 0;
  for (let seed = 1; seed <= 150; seed++) {
    const invited = ['olive', 'juno', 'theo', 'dex', 'nico', 'sam_dex'];
    const { state, answers } = thrown(seed, { invited, openness: 'plus_ones' });
    const { present } = state.scenario;
    const extra = present.filter((id) => !['remy', 'biscuit', ...invited].includes(id));
    const guests = present.filter((id) => invited.includes(id));
    assert.ok(extra.length <= guests.length, 'one each at most');
    for (const id of invited) if (answers[id] === 'no') assert.equal(present.includes(id), false, `seed ${seed}: ${id} said no`);
    if (present.includes('olive')) {
      olives += 1;
      broughtPartner += present.includes('pax') ? 1 : 0;
    } else assert.equal(present.includes('pax') && extra.length === 1 && guests.length === 0, false);
  }
  assert.ok(olives > 60);
  assert.ok(broughtPartner > olives * 0.12 && broughtPartner < olives * 0.6, `Olive came ${olives} times and Pax came along ${broughtPartner} times`);
});

test('start: posted publicly, people nobody invited turn up', () => {
  let crashers = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const invited = ['olive', 'juno', 'theo', 'dex'];
    const { state } = thrown(seed, { invited, openness: 'posted' });
    const uninvited = state.scenario.present.filter((id) => !['remy', 'biscuit', ...invited].includes(id));
    assert.ok(uninvited.length >= 2, `seed ${seed}: ${uninvited.length} crashers`);
    assert.ok(uninvited.every((id) => HUMANS.includes(id)));
    crashers += uninvited.length;
    assert.equal(state.scenario.flags.posted, true);
  }
  assert.ok(crashers / 60 > 2.5 && crashers / 60 < 7, `${(crashers / 60).toFixed(1)} uninvited people a night`);
});

test('start: posting it publicly costs heat before anything has happened', () => {
  const quiet = thrown(9);
  const posted = thrown(9, { openness: 'posted' });
  assert.equal(posted.state.world.houseHeat, quiet.state.world.houseHeat + 6);
});

test('start: every extra is a flag on the night; beer pong and the DJ are offered as mini-games', () => {
  const { state, started } = thrown(5, { extras: [...PARTY_EXTRAS], neighborsWarned: true });
  assert.deepEqual(Object.keys(state.scenario.flags).sort(), ['extra_beer_pong', 'extra_dj', 'extra_firepit', 'extra_movie_room', 'extra_pool', 'invite_only', 'neighbors_warned']);
  assert.deepEqual(ofType(started, 'mini'), [{ type: 'mini', game: 'beer_pong', with: [] }, { type: 'mini', game: 'dj_booth', with: [] }]);
  assert.deepEqual(state.scenario.minis, [{ game: 'beer_pong', with: [] }, { game: 'dj_booth', with: [] }]);

  const plain = thrown(5);
  assert.deepEqual(plain.state.scenario.flags, { invite_only: true }, 'who may turn up is a flag too');
  assert.deepEqual(ofType(plain.started, 'mini'), []);
  assert.deepEqual(plain.state.scenario.minis, []);
});

// Against a plain byob party with no extras. (Who pays also changes who comes; the extras do not.)
const EXTRA_EFFECTS = [
  [{ extras: ['pool'] }, { mess: 4, partyEnergy: 4 }],
  [{ extras: ['firepit'] }, { mess: 2, partyEnergy: 3 }],
  [{ extras: ['pool', 'firepit'] }, { mess: 6, partyEnergy: 7 }],
  [{ extras: ['movie_room'] }, { drama: -2 }],
  [{ extras: ['beer_pong', 'dj'] }, {}],
  [{ supplies: 'host_covers' }, { partyEnergy: 5, mess: -2 }],
  [{ supplies: 'chip_in' }, { mess: -2 }],
];

for (const [plan, moved] of EXTRA_EFFECTS) {
  test(`start: ${JSON.stringify(plan)} moves the night by ${JSON.stringify(moved)}`, () => {
    const base = thrown(6).state;
    const { state } = thrown(6, plan);
    if (plan.extras) assert.deepEqual(state.scenario.present, base.scenario.present, 'the same people came');
    for (const stat of ['mess', 'partyEnergy', 'drama', 'houseHeat', 'campusRep']) {
      assert.equal(state.world[stat] - base.world[stat], moved[stat] ?? 0, stat);
    }
    assert.ok(state.scenario.energyPeak >= state.world.partyEnergy);
  });
}

test('start: with the neighbors warned, the house heats up half as fast all night', () => {
  const loud = thrown(6);
  const warned = thrown(6, { neighborsWarned: true });
  assert.equal(warned.state.world.houseHeat, loud.state.world.houseHeat);
  const rise = ({ director, state }) => {
    const before = state.world.houseHeat;
    play(director, state, 'hp_loud'); // houseHeat +12
    return state.world.houseHeat - before;
  };
  assert.equal(rise(loud), 12);
  assert.equal(rise(warned), 6);
  // It holds for everything that heats the house, an odd rise rounds up, and cooling is never halved.
  const { director, state } = warned;
  const moved = (work) => {
    const before = state.world.houseHeat;
    work();
    return state.world.houseHeat - before;
  };
  assert.equal(moved(() => director.react(state, { type: 'broke_item' })), 2, 'a reaction worth +4');
  assert.equal(moved(() => inRun(director, state, (run) => changeWorld(run, 'houseHeat', 5))), 3);
  assert.equal(moved(() => inRun(director, state, (run) => changeWorld(run, 'houseHeat', 1))), 1);
  assert.equal(moved(() => inRun(director, state, (run) => changeWorld(run, 'houseHeat', -8))), -8);
});

test('start: only on the day, only once, and only when there is something to start', () => {
  const { director, state } = fresh(3);
  assert.throws(() => director.party.start(state), { name: 'DirectorError', code: 'no_party' });
  director.party.send(state, partyPlan({ date: '2025-08-19' }));
  const before = clone(state);
  assert.throws(() => director.party.start(state), { code: 'bad_date' });
  assert.deepEqual(state, before, 'too early: nothing happens');
  director.nextDay(state);
  director.startScenario(state, 'pub_night');
  assert.throws(() => director.party.start(state), { code: 'scenario_running' });
  director.endScenario(state);
  assert.equal(state.party, null, 'the night out ran past the date: the plan is gone');
  assert.throws(() => director.party.start(state), { code: 'no_party' });
});

test('start: a party planned days ahead starts on its date with the answers that came in', () => {
  const { director, state } = fresh(12);
  director.party.send(state, partyPlan({ date: '2025-08-22', extras: ['beer_pong'] }));
  for (let day = 0; day < 4; day++) director.nextDay(state);
  assert.equal(director.view(state).date.iso, '2025-08-22');
  const { rsvps } = state.party;
  assert.equal(Object.keys(rsvps).length, GUESTS.length);
  const out = director.party.start(state);
  assert.deepEqual(ofType(out, 'rsvp'), [], 'everyone had answered already');
  for (const id of GUESTS) {
    if (rsvps[id].answer === 'yes') assert.ok(state.scenario.present.includes(id), id);
    if (rsvps[id].answer === 'no') assert.equal(state.scenario.present.includes(id), false, id);
  }
  assert.equal(state.scenario.startDay, 4);
  assert.deepEqual(director.view(state).scenario.minis, [{ game: 'beer_pong', with: [] }]);
});

test('start: content can tell it is the player\'s own party, and what was laid on', () => {
  const { director, state } = fresh(3);
  const holds = (save, when) => inRun(director, save, (run) => whenHolds(run, when)).result;
  director.party.send(state, partyPlan({ date: TODAY, extras: ['firepit'] }));
  director.party.start(state);
  assert.equal(holds(state, { playerIs: 'host' }), true);
  assert.equal(holds(state, { flags: ['extra_firepit'] }), true);
  assert.equal(holds(state, { flags: ['extra_pool'] }), false);
  assert.equal(holds(state, { notFlags: ['posted', 'neighbors_warned', 'owner_wary'] }), true);

  const other = director.newGame({ playerId: 'remy', seed: 3 });
  director.startScenario(other, 'house_party');
  assert.equal(holds(other, { playerIs: 'host' }), false, 'not at a party somebody else threw');
  assert.equal(holds(other, { flags: ['extra_firepit'] }), false);
});

// --- a plan that never happened ---------------------------------------------------------------------------

test('a plan whose date goes by is dropped the next morning, with a toast', () => {
  const { director, state } = fresh(3);
  director.party.send(state, partyPlan({ date: TODAY }));
  const trust = clone(state.pairs);
  for (let n = 0; n < 3; n++) assert.deepEqual(ofType(director.passTime(state), 'toast').filter((toast) => toast.text.includes('came and went')), []);
  assert.ok(state.party, 'still on until the day is over');
  const out = director.passTime(state);
  assert.equal(state.party, null);
  assert.deepEqual(ofType(out, 'toast').map((toast) => toast.text), ['House party: Monday came and went, and the plan with it.']);
  assert.deepEqual(Object.keys(state.pairs).filter((key) => trust[key] && state.pairs[key].trust < trust[key].trust - 1), [], 'nobody holds it against the player');
  assert.equal(director.view(state).party, null);
});

test('a plan whose date goes by: nextDay drops it too, and a refused plan just lapses', () => {
  const { director, state } = fresh(3);
  director.party.send(state, partyPlan({ date: TODAY }));
  const out = director.nextDay(state);
  assert.equal(state.party, null);
  assert.equal(ofType(out, 'toast').filter((toast) => toast.text.includes('came and went')).length, 1);

  const refused = fresh(3);
  Object.assign(refused.state.world, { houseHeat: 90, mess: 90 });
  refused.director.party.send(refused.state, partyPlan({ date: TODAY }));
  const quiet = refused.director.nextDay(refused.state);
  assert.equal(refused.state.party, null);
  assert.deepEqual(ofType(quiet, 'toast').filter((toast) => toast.text.includes('came and went')), []);
});

test('a plan for a later date survives the days before it', () => {
  const { director, state } = fresh(3);
  director.party.send(state, partyPlan({ date: '2025-08-21' }));
  for (let day = 0; day < 3; day++) {
    director.nextDay(state);
    assert.ok(state.party, `day ${day + 1}`);
  }
  director.nextDay(state);
  assert.equal(state.party, null);
});

// --- determinism ----------------------------------------------------------------------------------------

function partyScript(director, state, viaJson) {
  const outputs = [];
  let save = state;
  const step = (work) => {
    if (viaJson) save = JSON.parse(JSON.stringify(save));
    outputs.push(work(save));
  };
  const plan = partyPlan({ date: '2025-08-19', openness: 'posted', extras: ['beer_pong', 'dj', 'pool'], supplies: 'host_covers', neighborsWarned: true });
  step((s) => director.party.preview(s, plan));
  step((s) => director.party.send(s, plan));
  step((s) => director.party.cancel(s));
  step((s) => director.party.send(s, plan));
  step((s) => director.party.preview(s, plan));
  step((s) => director.passTime(s));
  step((s) => director.view(s).party);
  step((s) => director.nextDay(s));
  step((s) => director.party.start(s));
  step((s) => director.advance(s));
  step((s) => director.view(s).scenario);
  return { outputs, save };
}

test('planner: the same seed and the same plan give the same party', () => {
  const director = makeDirector();
  const one = partyScript(director, director.newGame({ playerId: 'remy', seed: 61 }), false);
  const two = partyScript(director, director.newGame({ playerId: 'remy', seed: 61 }), false);
  assert.deepEqual(two.outputs, one.outputs);
  assert.deepEqual(two.save, one.save);
  const other = partyScript(director, director.newGame({ playerId: 'remy', seed: 62 }), false);
  assert.notDeepEqual(other.outputs, one.outputs);
});

test('planner: a save sent through JSON between every call behaves the same', () => {
  const director = makeDirector();
  const plain = partyScript(director, director.newGame({ playerId: 'remy', seed: 61 }), false);
  const json = partyScript(director, director.newGame({ playerId: 'remy', seed: 61 }), true);
  assert.deepEqual(json.outputs, plain.outputs);
  assert.deepEqual(json.save, plain.save);
});
