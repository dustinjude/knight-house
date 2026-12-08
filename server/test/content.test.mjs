// The real content (data/cast_seed.json and data/scenarios/**), checked the way the game uses it:
// it validates, every pack survives simulated nights, every ripple has an answer, and the long
// romance arcs, which random play rarely walks to the end, are walked here by hand.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadAllSync } from '../content-loader.mjs';
import * as engine from '../director-core.mjs';
import { simulate } from '../../tools/director/validate-content.mjs';

const { cast, content } = loadAllSync();
const packOf = (id) => content.packs.find((pack) => pack.id === id);
const beatsOf = (pack) => [pack.intro, pack.outro, ...(pack.beats ?? [])].filter(Boolean);
const ripplePacks = content.packs.filter((pack) => pack.kind === 'ripple');
const hasPlayerRole = (beat) => Object.values(beat.roles ?? {}).some((role) => role.who === 'player');

// A director that also reports which beats spoke, through the rewrite hook.
function makeDirector() {
  const heard = [];
  const issues = [];
  const director = engine.createDirector({
    cast, content,
    rewrite: (kind, text, context) => { heard.push(context?.beatId ?? null); return text; },
    onIssue: (issue) => issues.push(issue),
  });
  return { director, heard, issues };
}

function inRun(director, state, work) {
  const run = engine.beginRun(director.engine, state);
  const result = work(run);
  return { result, out: engine.finishRun(run) };
}

const play = (director, state, beatId, prebound = null) => inRun(director, state, (run) => engine.playBeatById(run, beatId, prebound)).result;
const pairOf = (state, a, b) => state.pairs[engine.pairKey(a, b)];
const statusOf = (state, a, b) => pairOf(state, a, b)?.status ?? 'none';

// Raises one side's attraction through the engine, the way a run of beats would.
function warm(director, state, from, to, until) {
  inRun(director, state, (run) => {
    for (let i = 0; i < 12 && engine.attractionOf(run, from, to) < until; i += 1) engine.changePair(run, from, to, { attraction: 15 }, { byPlayer: true });
  });
}

// Two people who are single, can romance each other, and are not the player.
function singlePair(director, state) {
  const { cast: people } = director.engine;
  return inRun(director, state, (run) => {
    const free = people.humanIds.filter((id) => id !== state.playerId && !people.isProtected(id) && engine.partnerOf(run, id) === null);
    for (const a of free) for (const b of free) if (a !== b && engine.canRomance(run, a, b)) return [a, b];
    return null;
  }).result;
}

function startNight(director, { playerId, seed = 7, present = null } = {}) {
  const state = director.newGame({ playerId, seed });
  director.startScenario(state, 'house_party', present ? { present } : undefined);
  while (state.scenario?.choice) director.choose(state, state.scenario.choice.options[0].id);
  return state;
}

const unattachedPlayer = (director) => director.engine.cast.eligiblePlayerIds().find((id) => !director.engine.cast.isProtected(id));

// ---------------------------------------------------------------------------------------- validity

test('the real content validates with no errors', () => {
  const result = engine.validateContent(content, cast);
  assert.deepEqual((result.errors ?? []).map((issue) => `${issue.path}: ${issue.message}`), []);
});

test('the four core packs are there, with the size the brief asks for', () => {
  const sizes = Object.fromEntries(content.packs.map((pack) => [pack.id, (pack.beats ?? []).length]));
  assert.ok(sizes.house_party >= 36, `house_party has ${sizes.house_party} beats`);
  assert.ok(sizes.romance_core >= 22, `romance_core has ${sizes.romance_core} beats`);
  assert.ok(sizes.ambient_core >= 30, `ambient_core has ${sizes.ambient_core} beats`);
  assert.ok(sizes.ripples_core >= 15, `ripples_core has ${sizes.ripples_core} beats`);
  const party = packOf('house_party');
  assert.equal(party.phases.at(-1).id, 'garage_circle');
  assert.ok(party.beats.filter((beat) => [].concat(beat.phase ?? []).includes('garage_circle')).length >= 8);
  assert.ok(party.beats.filter((beat) => beat.choice).length >= 10);
  assert.ok(packOf('romance_core').beats.filter((beat) => beat.choice && hasPlayerRole(beat)).length >= 6);
});

test('no pack names a cast member: people come from roles', () => {
  const names = cast.characters.map((c) => c.name ?? c.firstName).filter(Boolean);
  const ids = new Set(cast.characters.map((c) => c.id));
  const named = [];
  const visit = (node, where, key) => {
    if (typeof key === 'string' && key.startsWith('_')) return;
    if (typeof node === 'string') {
      for (const name of names) if (new RegExp(`\\b${name}\\b`).test(node)) named.push(`${where}: "${name}"`);
      if (['who', 'a', 'b', 'from', 'with'].includes(key) && ids.has(node)) named.push(`${where}: id ${node}`);
    } else if (Array.isArray(node)) node.forEach((item, i) => visit(item, `${where}[${i}]`, key));
    else if (node && typeof node === 'object') for (const [k, value] of Object.entries(node)) visit(value, `${where}.${k}`, k);
  };
  for (const pack of content.packs) for (const beat of beatsOf(pack)) visit(beat, `${pack.id}.${beat.id ?? 'intro/outro'}`, null);
  assert.deepEqual(named, []);
});

// -------------------------------------------------------------------------------------- simulation

test('every pack plays 10 simulated nights without throwing and without bad text', () => {
  const report = simulate({ runs: 10, cast, content, engine });
  assert.deepEqual(report.errors, [], 'thrown errors');
  assert.deepEqual(report.badText, [], 'text with a brace, "undefined", "NaN" or a gendered word');
  assert.equal(report.ok, true);
  const scenarios = content.packs.filter((pack) => !['overlay', 'ambient', 'ripple'].includes(pack.kind));
  assert.ok(scenarios.length >= 1);
  for (const pack of scenarios) {
    const mine = report.packs[pack.id];
    assert.ok(mine.runs >= 10, `${pack.id} was played ${mine.runs} times`);
    assert.equal(mine.nights.length, mine.runs + mine.tourNights, `${pack.id}: every night finished`);
    const beats = mine.nights.map((night) => night.beats);
    assert.ok(beats.reduce((n, x) => n + x, 0) / beats.length >= 12, `${pack.id} nights are full`);
  }
  for (const pack of content.packs.filter((p) => ['overlay', 'ambient'].includes(p.kind))) {
    assert.ok(report.packs[pack.id].total > 0, `${pack.id} never played a beat`);
  }
});

test('a night is still full when every tag is stripped from the cast', () => {
  const report = simulate({ runs: 7, cast, content, engine, stripTags: true });
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.badText, []);
  const nights = report.packs.house_party.nights;
  const planned = nights.reduce((n, night) => n + night.planned, 0);
  const played = nights.reduce((n, night) => n + night.slots, 0);
  assert.ok(played >= planned * 0.9, `played ${played} of ${planned} planned beat slots`);
});

// ----------------------------------------------------------------------------------------- ripples

test('every ripple tag has a scene with a choice and a plain answer with no player in it', () => {
  for (const tag of engine.RIPPLE_TAGS) {
    const answers = ripplePacks.flatMap((pack) => pack.beats).filter((beat) => beat.ripple === tag);
    assert.ok(answers.length >= 3, `${tag} has ${answers.length} answers`);
    assert.ok(answers.some((beat) => beat.choice && hasPlayerRole(beat)), `${tag} has no scene with a choice`);
    const plain = answers.filter((beat) => !beat.choice && !hasPlayerRole(beat) && !beat.when && !beat.cooldownDays);
    assert.ok(plain.length >= 1, `${tag} has no plain answer that is always available`);
    // One of them asks for nobody in particular, and can play again when the event comes twice in a night.
    const anyone = plain.filter((beat) => (beat.max ?? 1) >= 2 && Object.values(beat.roles ?? {}).every((role) => !role.who && !role.where && !role.rel));
    assert.ok(anyone.length >= 1, `${tag} has no answer that anyone at all can be cast in, more than once a night`);
  }
});

test('a ripple raised twice in one day is answered both times, outside a night and during one', () => {
  const { director, heard } = makeDirector();
  const { index } = director.engine;
  const answers = (tag) => heard.filter((id, at) => index.beats[id]?.beat.ripple === tag && heard.indexOf(id) === at);
  for (const playerId of director.engine.cast.eligiblePlayerIds()) {
    for (const tag of engine.RIPPLE_TAGS) {
      const state = director.newGame({ playerId, seed: 5 });
      for (const round of ['first', 'second']) {
        heard.length = 0;
        inRun(director, state, (run) => { engine.raiseRipple(run, tag, 'test'); engine.answerPendingRipples(run); });
        assert.equal(answers(tag).length, 1, `${tag} had no answer the ${round} time for ${playerId} outside a night`);
      }
      director.startScenario(state, 'house_party');
      while (state.scenario?.choice) director.choose(state, state.scenario.choice.options[0].id);
      for (const round of ['first', 'second']) {
        inRun(director, state, (run) => engine.raiseRipple(run, tag, 'test'));
        heard.length = 0;
        director.advance(state);
        assert.equal(answers(tag).length, 1, `${tag} had no answer the ${round} time for ${playerId} at the house party`);
        while (state.scenario?.choice) director.choose(state, state.scenario.choice.options[0].id);
      }
    }
  }
});

test('the house warning has an answer when the host is not in the room', () => {
  const { director, heard } = makeDirector();
  const { index } = director.engine;
  for (const playerId of director.engine.cast.eligiblePlayerIds()) {
    const state = startNight(director, { playerId, seed: 9 });
    const host = inRun(director, state, (run) => engine.hostId(run)).result;
    assert.ok(host, 'a house party has a host');
    state.scenario.present = state.scenario.present.filter((id) => id !== host);
    inRun(director, state, (run) => engine.raiseRipple(run, 'Event.KelseyHouseWarning', 'test'));
    heard.length = 0;
    director.advance(state);
    assert.ok(heard.some((id) => index.beats[id]?.beat.ripple === 'Event.KelseyHouseWarning'), `the warning had no answer for ${playerId} with the host gone`);
  }
});

test('every ripple is answered outside a night, whoever the player is', () => {
  const { director, heard } = makeDirector();
  const { index } = director.engine;
  for (const playerId of director.engine.cast.eligiblePlayerIds()) {
    for (const tag of engine.RIPPLE_TAGS) {
      const state = director.newGame({ playerId, seed: 3 });
      heard.length = 0;
      inRun(director, state, (run) => { engine.raiseRipple(run, tag, 'test'); engine.answerPendingRipples(run); });
      const answered = heard.some((id) => index.beats[id]?.beat.ripple === tag);
      assert.ok(answered, `${tag} had no answer for ${playerId} outside a night`);
    }
  }
});

test('every ripple is answered by the next beat of a house party, whoever the player is', () => {
  const { director, heard } = makeDirector();
  const { index } = director.engine;
  for (const playerId of director.engine.cast.eligiblePlayerIds()) {
    for (const tag of engine.RIPPLE_TAGS) {
      const state = startNight(director, { playerId, seed: 11 });
      inRun(director, state, (run) => engine.raiseRipple(run, tag, 'test'));
      heard.length = 0;
      director.advance(state);
      const answered = heard.some((id) => index.beats[id]?.beat.ripple === tag);
      assert.ok(answered, `${tag} had no answer for ${playerId} at the house party`);
    }
  }
});

test('every beat in the ripple packs can be cast and played at a house party', () => {
  const { director, issues } = makeDirector();
  const players = director.engine.cast.eligiblePlayerIds();
  for (const beat of ripplePacks.flatMap((pack) => pack.beats)) {
    let played = false;
    for (let n = 0; n < players.length * 4 && !played; n += 1) {
      const state = startNight(director, { playerId: players[n % players.length], seed: 30 + n });
      play(director, state, 'hp_sober_driver_called'); // somebody has the prop ride
      played = play(director, state, beat.id);
      while (state.scenario?.choice) director.choose(state, state.scenario.choice.options.at(-1).id);
    }
    assert.ok(played, `${beat.id} could not be cast for any player`);
  }
  assert.deepEqual(issues, [], 'a line could not be played as written');
});

// ----------------------------------------------------------------------------- the romance arcs

test('romance: two people go from noticing to dating, break up, and get back together', () => {
  const { director } = makeDirector();
  const state = startNight(director, { playerId: unattachedPlayer(director) });
  const [a, b] = singlePair(director, state);
  const here = new Set(state.scenario.present);
  if (!here.has(a) || !here.has(b)) inRun(director, state, (run) => { for (const id of [a, b]) if (!here.has(id)) engine.arriveAtScenario(run, id); });

  const before = { ...pairOf(state, a, b)?.attr };
  assert.ok(play(director, state, 'rom_notice', { a, b }), 'rom_notice could not be cast');
  assert.ok(pairOf(state, a, b).attr[a] > (before[a] ?? 0), 'noticing raises attraction');
  warm(director, state, a, b, 55);
  warm(director, state, b, a, 55);
  assert.ok(play(director, state, 'rom_talking', { a, b }), 'rom_talking could not be cast');
  assert.equal(statusOf(state, a, b), 'talking');
  assert.ok(play(director, state, 'rom_dtr', { a, b }), 'rom_dtr could not be cast');
  assert.equal(statusOf(state, a, b), 'dating');
  assert.ok(play(director, state, 'rom_rough_patch', { a, b }), 'rom_rough_patch could not be cast');
  assert.ok(pairOf(state, a, b).tension >= 12, 'a rough patch leaves enough tension for the breakup');
  assert.ok(play(director, state, 'rom_breakup', { a, b }), 'rom_breakup could not be cast');
  assert.equal(statusOf(state, a, b), 'exes');
  assert.ok(play(director, state, 'rom_exes_same_room', { a, b }), 'rom_exes_same_room could not be cast');
  assert.ok(play(director, state, 'rom_back_together', { a, b }), 'rom_back_together could not be cast');
  assert.equal(statusOf(state, a, b), 'dating');
});

test('romance: the player only ever moves by a choice, and can turn someone down kindly', () => {
  const { director } = makeDirector();
  const playerId = unattachedPlayer(director);
  const state = startNight(director, { playerId });
  const a = inRun(director, state, (run) => state.scenario.present.find((id) => id !== playerId && engine.canRomance(run, playerId, id) && engine.partnerOf(run, id) === null)).result;
  assert.ok(a, 'somebody at the party can romance the player');
  const attr = () => ({ ...pairOf(state, playerId, a).attr });

  warm(director, state, a, playerId, 30);
  const start = attr();
  assert.ok(play(director, state, 'rom_p_noticed', { a }), 'rom_p_noticed could not be cast');
  assert.equal(attr()[playerId], start[playerId], 'the beat itself never moves the player');
  assert.ok(attr()[a] > start[a], 'the other person may fall for the player on their own');
  assert.equal(state.scenario.choice.beatId, 'rom_p_noticed');
  director.choose(state, 'stay');
  assert.ok(attr()[playerId] > start[playerId], 'the option the player picked moves the player');
  while (state.scenario.choice) director.choose(state, state.scenario.choice.options[0].id);

  // Turned down kindly: nothing starts, and the other person's feelings cool.
  warm(director, state, a, playerId, 60);
  assert.ok(play(director, state, 'rom_p_confession', { a }), 'rom_p_confession could not be cast');
  assert.ok(state.scenario.choice.options.some((option) => option.id === 'kindly'));
  const told = attr();
  director.choose(state, 'kindly');
  assert.ok(['none', 'crush'].includes(statusOf(state, playerId, a)));
  assert.ok(attr()[a] < told[a], 'being turned down cools the other person');
  assert.equal(attr()[playerId], told[playerId]);

  // Said back: talking, then official, then the whole way round.
  warm(director, state, a, playerId, 60);
  assert.ok(play(director, state, 'rom_p_confession', { a }), 'rom_p_confession could not be cast a second time');
  director.choose(state, 'back');
  assert.equal(statusOf(state, playerId, a), 'talking');
  assert.ok(play(director, state, 'rom_p_dtr', { a }), 'rom_p_dtr could not be cast');
  director.choose(state, 'official');
  assert.equal(statusOf(state, playerId, a), 'dating');
  assert.ok(play(director, state, 'rom_p_jealous', { a }), 'rom_p_jealous could not be cast');
  director.choose(state, 'later');
  // A rough patch needs real friction on the books, and the beat itself moves nothing between the two.
  inRun(director, state, (run) => { engine.touchPair(run, playerId, a).tension = 10; });
  assert.equal(play(director, state, 'rom_p_rough_patch', { a }), false, 'no rough patch between two people with nothing wrong');
  inRun(director, state, (run) => { engine.touchPair(run, playerId, a).tension = 40; });
  assert.ok(play(director, state, 'rom_p_rough_patch', { a }), 'rom_p_rough_patch could not be cast');
  assert.equal(pairOf(state, playerId, a).tension, 40, 'the tension only moves with what the player picks');
  assert.equal(statusOf(state, playerId, a), 'dating', 'a rough patch alone never ends it for the player');
  director.choose(state, 'end');
  assert.equal(statusOf(state, playerId, a), 'exes');
  assert.ok(play(director, state, 'rom_p_ex', { a }), 'rom_p_ex could not be cast');
  director.choose(state, 'mean_it');
  warm(director, state, a, playerId, 40);
  assert.ok(play(director, state, 'rom_p_back_together', { a }), 'rom_p_back_together could not be cast');
  director.choose(state, 'again');
  assert.equal(statusOf(state, playerId, a), 'dating');
});

test('romance: the protected couple is only ever in the two warm beats', () => {
  // Checked on the role definitions. In every other beat, each role that is part of the romance keeps protected people out by its own
  // filter. Roles named w and f are bystanders (a witness, a friend) and may be anybody.
  const warm = ['rom_house_couple', 'rom_p_partner'];
  const bystanders = ['w', 'f'];
  const open = [];
  for (const beat of packOf('romance_core').beats) {
    for (const [name, def] of Object.entries(beat.roles ?? {})) {
      if (def.who === 'player') continue;
      const where = def.where ?? {};
      if (warm.includes(beat.id)) { if (where.protected !== true) open.push(`${beat.id}.${name} should ask for protected: true`); continue; }
      if (bystanders.includes(name)) continue;
      if (where.single !== true && where.protected !== false) open.push(`${beat.id}.${name} could be half of the protected couple`);
    }
  }
  assert.deepEqual(open, []);

  // And played: with each protected couple in the room, the warm beat casts a couple and leaves them as they were.
  const { director } = makeDirector();
  const people = director.engine.cast;
  const couples = cast.social?.protectedCouples ?? [];
  const protectedIds = people.humanIds.filter((id) => people.isProtected(id));
  assert.ok(couples.length >= 1, 'the seed has at least one protected couple');
  assert.equal(protectedIds.length, couples.length * 2, 'each protected couple has two distinct people');
  for (const [a, b] of couples) {
    const state = startNight(director, { playerId: unattachedPlayer(director), present: [...new Set([a, b, ...people.residentIds, people.petId].filter(Boolean))] });
    assert.ok(play(director, state, 'rom_house_couple'), 'the warm beat for the couple could not be cast');
    assert.equal(statusOf(state, a, b), 'dating');
    const single = (id) => inRun(director, state, (run) => engine.matchesWhere(run, id, { single: true })).result;
    assert.deepEqual([single(a), single(b)], [false, false], 'a protected person never passes single: true');
  }
});

// ------------------------------------------------------------------------------- the house party

test('house party: somebody always lines up the shots, with or without the shot maker', () => {
  for (const strip of [false, true]) {
    const playCast = strip ? { ...cast, characters: cast.characters.map((c) => ({ ...c, tags: [] })) } : cast;
    const heard = [];
    const director = engine.createDirector({ cast: playCast, content, rewrite: (kind, text, context) => { heard.push(context?.beatId); return text; } });
    for (const playerId of director.engine.cast.eligiblePlayerIds().slice(0, 4)) {
      const state = director.newGame({ playerId, seed: 5 });
      heard.length = 0;
      director.startScenario(state, 'house_party');
      for (let i = 0; i < 4 && state.scenario; i += 1) {
        if (state.scenario.choice) director.choose(state, state.scenario.choice.options[0].id);
        else director.advance(state);
      }
      const shots = heard.filter((id) => id === 'hp_shots_lineup' || id === 'hp_shots_improvised');
      assert.ok(shots.length >= 1, `no shots to open the night for ${playerId}${strip ? ' (tags stripped)' : ''}`);
      if (strip) assert.ok(!heard.includes('hp_shots_lineup'), 'the tagged beat needs the tag');
    }
  }
});

test('house party: the shot maker can be the player, and then nobody says there is no one here who can make a shot', () => {
  // The shipped seed only lets residents play; widen it so the person tagged shot_maker can be the player.
  const wide = { ...cast, playerSelection: { ...cast.playerSelection, eligible: 'all_humans' } };
  const lines = [];
  const director = engine.createDirector({ cast: wide, content, rewrite: (kind, text, context) => { lines.push({ text, beatId: context?.beatId }); return text; } });
  const people = director.engine.cast;
  const makers = people.humanIds.filter((id) => people.hasTag(id, 'shot_maker'));
  assert.ok(makers.length > 0, 'the seed has someone tagged shot_maker');
  for (const playerId of makers) {
    for (let seed = 1; seed <= 12; seed += 1) {
      const state = director.newGame({ playerId, seed });
      lines.length = 0;
      director.startScenario(state, 'house_party');
      for (let i = 0; i < 4 && state.scenario; i += 1) {
        if (state.scenario.choice) director.choose(state, state.scenario.choice.options[0].id);
        else director.advance(state);
      }
      assert.ok(lines.some((line) => ['hp_shots_lineup', 'hp_shots_improvised'].includes(line.beatId)), `no shots to open the night with ${playerId} playing (seed ${seed})`);
      for (const line of lines) assert.doesNotMatch(line.text, /\b(nobody|no one)\b[^.]*\b(make|pour)s? a (real )?shot/i, `the room denies the player's own tag: "${line.text}"`);
    }
  }
});

test('house party: the last phase is the garage circle, and it opens with the chairs', () => {
  const { director, heard } = makeDirector();
  for (const [n, playerId] of director.engine.cast.eligiblePlayerIds().entries()) {
    const state = director.newGame({ playerId, seed: 21 + n });
    heard.length = 0;
    director.startScenario(state, 'house_party');
    for (let guard = 0; guard < 600 && state.scenario; guard += 1) {
      if (state.scenario.choice) director.choose(state, state.scenario.choice.options[0].id);
      else director.advance(state);
    }
    assert.equal(state.scenario, null, 'the night ended');
    const circle = heard.filter((id) => id?.startsWith('hp_circle_'));
    if (!circle.length) continue; // a night can end before the garage: the player may call it
    assert.ok(['hp_circle_opens', 'hp_circle_after_shutdown'].includes(circle[0]), `the circle started with ${circle[0]} for ${playerId}`);
  }
});

// ------------------------------------------------------------------------- ripples and kept people

// A ripple is answered by "the next beat". When the beat that raises it is the last one of the night,
// the night runs one more beat for the answer before it ends.
test('a ripple raised by the last beat of a night is still answered', () => {
  const { director, heard } = makeDirector();
  const { index } = director.engine;
  const last = packOf('house_party').phases.length - 1;
  // Play nights until one is standing on its last beat (a night can also end early, or skip a slot).
  let state = null;
  for (let seed = 1; seed <= 20 && !state?.scenario; seed += 1) {
    state = director.newGame({ playerId: unattachedPlayer(director), seed });
    director.startScenario(state, 'house_party');
    for (let guard = 0; guard < 600 && state.scenario; guard += 1) {
      const sc = state.scenario;
      if (sc.choice) { director.choose(state, sc.choice.options[0].id); continue; }
      if (sc.phaseIndex === last && sc.beatsLeft <= 0) break; // the last beat has been played
      director.advance(state);
    }
  }
  assert.ok(state.scenario, 'no night was found standing on its last beat');
  inRun(director, state, (run) => engine.raiseRipple(run, 'Event.GrizzlyChaos', 'raised by the last beat'));
  heard.length = 0;
  while (state.scenario) {
    if (state.scenario.choice) director.choose(state, state.scenario.choice.options[0].id);
    else director.advance(state);
  }
  assert.ok(heard.some((id) => index.beats[id]?.beat.ripple === 'Event.GrizzlyChaos'), 'nothing answered the ripple');
});

// A ripple's answer keeps the two people the ripple is about only "when they fit its filters", and
// the same goes for the people a queued follow-up keeps: `where` and `rel` are checked again.
test('people kept for a ripple answer are checked against the role filters', () => {
  const { director } = makeDirector();
  const state = startNight(director, { playerId: unattachedPlayer(director) });
  const people = director.engine.cast;
  const sameGroup = state.scenario.present.filter((id) => id !== state.playerId && id !== people.petId && people.byId[id].group === 'main_crew').slice(0, 2);
  assert.equal(sameGroup.length, 2);
  const { beat } = director.engine.index.beats.rip_clash_referee; // a and b must be from different groups
  const roles = inRun(director, state, (run) => engine.castRoles(run, beat, { a: sameGroup[0], b: sameGroup[1] })).result;
  assert.ok(!roles || !(roles.a === sameGroup[0] && roles.b === sameGroup[1]), 'two people from the same group were cast as a cross-group clash');
});

// ---------------------------------------------------------------------- the day after, and between

// Plays the night out to its end, picking options with a small seeded generator of its own.
function finishNight(director, state, seed) {
  let r = seed >>> 0 || 1;
  const roll = () => { r = (Math.imul(r, 1664525) + 1013904223) >>> 0; return r / 4294967296; };
  const outs = [];
  for (let guard = 0; guard < 600 && state.scenario; guard += 1) {
    const { choice } = state.scenario;
    outs.push(...(choice ? director.choose(state, choice.options[Math.floor(roll() * choice.options.length)].id) : director.advance(state)));
  }
  return outs;
}

test('the morning after matches the night: last night\'s story, told by someone who missed it, posted and checked on by people who were there', () => {
  const lines = [];
  const director = engine.createDirector({ cast, content, rewrite: (kind, text, context) => { lines.push({ kind, text, ...context }); return text; } });
  const seen = { recap: 0, story: 0, check: 0 };
  for (const [n, playerId] of director.engine.cast.eligiblePlayerIds().entries()) {
    for (const seed of [3, 11, 19]) {
      const state = director.newGame({ playerId, seed: seed + n });
      for (let night = 0; night < 4; night += 1) {
        director.jumpTo(state, ['2025-08-22', '2025-09-05', '2025-09-19', '2025-10-03'][night]);
        director.startScenario(state, 'house_party');
        lines.length = 0;
        const outs = finishNight(director, state, seed * 31 + night);
        while (engine.slotOf(state.clock.minutes) !== 'evening') outs.push(...director.passTime(state));
        const { attended, day } = state.lastNight;
        let story = null;
        for (const line of lines) {
          if (line.beatId === 'amb_after_recap' && line.kind === 'chat') {
            seen.recap += 1;
            assert.ok(!attended.includes(line.from), `${line.from} says they were not there, and was`);
            assert.ok(story && !story.who.includes(line.from), `${line.from} says they were not there for a story they are in: ${story?.text}`);
          }
          if (line.beatId === 'amb_after_recap' && line.kind === 'narration') {
            const memory = line.text.split(' is that ')[1].replace(/\.$/, '');
            story = state.memories.find((m) => m.text === memory && m.day === day - 1) ?? null;
            assert.ok(story, `the official version is an old story: ${memory}`);
          }
          if (line.beatId === 'amb_check_on_player' && line.kind === 'chat' && line.from !== playerId) {
            seen.check += 1;
            assert.ok(attended.includes(line.from), `${line.from} checks on the player about a night they were not at`);
          }
        }
        for (const out of outs.filter((o) => o.type === 'feed' && /last night was a movie/.test(o.item.caption))) {
          seen.story += 1;
          assert.ok([out.item.from, ...out.item.with].every((id) => attended.includes(id)), `a story about last night by or with someone who was not there: ${out.item.from} with ${out.item.with}`);
        }
      }
    }
  }
  assert.ok(seen.recap >= 3 && seen.story >= 3 && seen.check >= 3, `the morning-after beats were played: ${JSON.stringify(seen)}`);
});

test('the morning after a hookup: two people leave together, the group talks about it the next day, and only ever speculates', () => {
  const lines = [];
  const director = engine.createDirector({ cast, content, rewrite: (kind, text, context) => { lines.push({ kind, text, ...context }); return text; } });
  const playerId = unattachedPlayer(director);
  const state = director.newGame({ playerId, seed: 41 });
  const [a, b] = singlePair(director, state);
  const people = director.engine.cast;
  const talker = people.humanIds.find((id) => ![playerId, a, b].includes(id) && !people.hasTag(id, 'quiet') && !people.isPet(id));
  director.startScenario(state, 'house_party', { present: [...new Set([...people.residentIds, a, b, talker])] });
  // Not into each other yet: the beat is not for them.
  state.clock.minutes = 1510;
  assert.equal(play(director, state, 'rom_leave_together', { a, b }), false, 'two people with nothing between them do not leave together');
  warm(director, state, a, b, 62);
  warm(director, state, b, a, 62);
  assert.equal(statusOf(state, a, b), 'crush');
  assert.ok(play(director, state, 'rom_leave_together', { a, b }), 'rom_leave_together could not be cast');
  assert.ok(!state.scenario.present.includes(a) && !state.scenario.present.includes(b), 'they left');
  assert.ok(state.rumors.some((rumor) => rumor.about.includes(a) && rumor.about.includes(b) && /left together/.test(rumor.text)));
  const memory = state.memories.find((m) => m.tags.includes('hookup') && m.who.includes(a) && m.who.includes(b));
  assert.ok(memory, 'the night leaves a memory the morning can bring up');

  while (state.scenario) state.scenario.choice ? director.choose(state, state.scenario.choice.options[0].id) : director.advance(state);
  assert.ok(state.lastNight.attended.includes(a) && state.lastNight.attended.includes(b), 'leaving early still counts as having been there');
  const ambient = (id) => packOf('ambient_core').beats.find((x) => x.id === id);
  for (const id of ['amb_after_hookup_talk', 'amb_after_hookup_headline']) {
    assert.ok(inRun(director, state, (run) => engine.whenHolds(run, ambient(id).when)).result, `${id} can play this morning`);
  }
  // Cast fresh, the texting beat finds the two of them by the pair they still are.
  const found = inRun(director, state, (run) => engine.prepare(run, director.engine.index.beats.amb_after_hookup_talk)).result;
  assert.ok(found, 'amb_after_hookup_talk could not be cast this morning');
  assert.deepEqual([found.roles.a, found.roles.b].sort(), [a, b].sort(), 'the one who texts is one of the two');
  assert.equal(found.memory, memory.text);
  lines.length = 0;
  assert.ok(play(director, state, 'amb_after_hookup_talk'), 'amb_after_hookup_talk could not be played');
  assert.ok(play(director, state, 'amb_after_hookup_headline'), 'amb_after_hookup_headline could not be played');
  for (const id of ['amb_after_hookup_talk', 'amb_after_hookup_headline']) {
    const told = lines.find((line) => line.beatId === id && line.kind === 'narration');
    assert.ok(told?.text.includes(memory.text), `the morning brings up last night: ${told?.text}`);
  }
  assert.ok(lines.filter((line) => line.kind === 'chat').every((line) => [a, b].includes(line.from)), 'only the two of them text about it');
  // Two days on, it is old news.
  director.nextDay(state);
  assert.equal(inRun(director, state, (run) => engine.prepare(run, director.engine.index.beats.amb_after_hookup_headline)).result, null);

  // Never anyone the romance guards keep apart, and never someone dating a third person.
  const guarded = packOf('romance_core').beats.find((x) => x.id === 'rom_leave_together').roles;
  assert.equal(guarded.a.where.single, true);
  assert.equal(guarded.b.where.single, true);
  assert.equal(guarded.b.rel[0].canRomance, true);
  const shoes = packOf('ambient_core').beats.find((x) => x.id === 'amb_after_shoes');
  assert.equal(shoes.roles.b.rel[0].canRomance, true);
  assert.ok(shoes.chat.every((line) => line.thread === 'house'), 'the stay-over roast is for the people who live there');
});

test('welcome week: the parking line plays once at most, and never claims a first day of class', () => {
  const lines = [];
  const director = engine.createDirector({ cast, content, rewrite: (kind, text, context) => { lines.push({ text, beatId: context?.beatId }); return text; } });
  const beat = packOf('ambient_core').beats.find((x) => x.id === 'amb_welcome_week');
  for (const text of beat.narration) assert.doesNotMatch(text, /first day/i, 'welcome week runs Monday to Sunday: a variant that says first day plays on the wrong day');
  let played = 0;
  for (const playerId of director.engine.cast.eligiblePlayerIds()) {
    for (let seed = 1; seed <= 6; seed += 1) {
      const state = director.newGame({ playerId, seed });
      lines.length = 0;
      while (state.clock.day < 7) director.passTime(state);
      const times = lines.filter((line) => line.beatId === 'amb_welcome_week').length; // narration only: one line a play
      assert.ok(times <= 1, `${playerId}/${seed}: welcome week was narrated ${times} times in its one week`);
      played += times;
    }
  }
  assert.ok(played > 0, 'the welcome week beat still plays');
});

test('a night that ends with the player leaving on a road trip does not close on the house', () => {
  const { director, heard } = makeDirector();
  let trips = 0;
  for (const playerId of director.engine.cast.eligiblePlayerIds()) {
    for (const answer of ['rip_trip_van', 'rip_trip_springs']) {
      const state = director.newGame({ playerId, seed: 4 });
      director.startScenario(state, 'house_party');
      if (!play(director, state, answer)) continue;
      const go = state.scenario.choice.options.find((option) => ['go', 'in'].includes(option.id));
      heard.length = 0;
      director.choose(state, go.id);
      while (state.scenario) director.advance(state);
      trips += 1;
      assert.ok(!heard.includes('hp_outro'), `the house outro played after the player left on ${answer}`);
    }
  }
  assert.ok(trips >= 4, `trips taken: ${trips}`);
});

// The generic tables go to whoever the engine picks, so every line has to fit every sender.
// feed.npc is said by anyone commenting on a post: people in the picture and people who were at the
// night included. rsvp.* can be sent by the house owner, or to them when they are the planner, and
// the owner is never asked about their own house.
test('generic line tables fit anyone who sends them: no "i wasn\'t there" in feed comments, no "is it cleared" in RSVPs', () => {
  const { lines } = content;
  const absentOnly = /not invited|why wasn'?t i|miss (you|y'?all)|next time i'?m coming|wish i (was|were|had been) there|wasn'?t there|fomo/i;
  for (const text of lines.feed.npc) assert.ok(!absentOnly.test(text), `feed.npc only fits someone who missed it: "${text}"`);
  const rsvp = [lines.rsvp.yes, lines.rsvp.maybe, lines.rsvp.no, ...Object.values(lines.rsvp.yesBecause), ...Object.values(lines.rsvp.noBecause)].flat();
  const asksTheHouse = /cleared with|ok with the house|house (say|said) yes|asked (the house|the owner)|allowed to have/i;
  for (const text of rsvp) assert.ok(!asksTheHouse.test(text), `an RSVP that asks whether the house said yes, sent even when the owner is planning: "${text}"`);
});

// Ground rule 5: a sober driver or a rideshare, always. Every answer to a road trip either casts
// tonight's sober driver (the prop `ride`) or says in its own text that nobody is driving.
test('every road trip says who is driving: tonight\'s sober driver, a rideshare, or nobody', () => {
  const noDriver = /rideshare|nobody has to drive|nobody can drive|nobody here is fit to drive|nobody is sober enough to drive|i'm not driving/i;
  const trips = content.packs.flatMap((pack) => (pack.beats ?? []).filter((beat) => beat.ripple === 'Event.SpontaneousRoadTrip'));
  assert.ok(trips.length >= 3, `road trip answers: ${trips.length}`);
  for (const beat of trips) {
    const soberDriver = Object.values(beat.roles ?? {}).some((role) => role.where?.hasProp === 'ride');
    assert.ok(soberDriver || noDriver.test(beat.narration.join(' ')), `${beat.id}: the scene does not say how anyone gets there`);
    // An option that takes the player along says how they get there as well, and so does its memory.
    for (const option of beat.choice?.options ?? []) {
      if (!(option.effects ?? []).some((fx) => fx.op === 'flag' && fx.set === 'left_on_trip')) continue;
      const memory = (option.effects ?? []).filter((fx) => fx.op === 'memory').map((fx) => fx.text).join(' ');
      assert.ok(soberDriver || /rideshare|van/i.test(`${option.narration} ${memory}`), `${beat.id}/${option.id}: the player leaves with nobody named driving`);
      assert.ok(soberDriver || /rideshare|van/i.test(memory), `${beat.id}/${option.id}: the memory has the group driving off with nobody sober`);
    }
  }
});

test('the planner\'s promises hold on the night: invite only means invited, and a posted address is nobody\'s secret', () => {
  const { director, heard } = makeDirector();
  const people = director.engine.cast;
  let nights = 0;
  for (const playerId of people.eligiblePlayerIds()) {
    for (const seed of [2, 5]) {
      for (const openness of ['invite_only', 'posted']) {
        const state = director.newGame({ playerId, seed });
        director.jumpTo(state, '2025-09-12');
        const others = people.humanIds.filter((id) => id !== playerId);
        const invited = openness === 'posted' ? others : others.filter((id) => people.isResident(id)).concat(others.filter((id) => !people.isResident(id)).slice(0, 4));
        director.party.send(state, { scenarioId: 'house_party', date: '2025-09-12', invited, openness, neighborsWarned: true });
        if (state.party.status !== 'planned') continue;
        while (engine.slotOf(state.clock.minutes) !== 'evening') director.passTime(state);
        heard.length = 0;
        director.party.start(state);
        const allowed = new Set([playerId, people.petId, ...invited]);
        let r = seed;
        for (let guard = 0; guard < 600 && state.scenario; guard += 1) {
          if (openness === 'invite_only') {
            const strangers = state.scenario.present.filter((id) => !allowed.has(id));
            assert.deepEqual(strangers, [], `uninvited at an invite-only night for ${playerId}`);
          }
          const { choice } = state.scenario;
          r = (Math.imul(r, 1664525) + 1013904223) >>> 0;
          if (choice) director.choose(state, choice.options[r % choice.options.length].id);
          else director.advance(state);
        }
        nights += 1;
        if (openness === 'invite_only') {
          assert.ok(!heard.includes('hp_plus_fours') && !heard.includes('hp_late_arrival') && !heard.includes('hp_posted_crowd'), 'strangers at an invite-only night');
        } else {
          assert.ok(!heard.includes('hp_posted_address'), 'the owner asks who posted the address of a party the player posted with permission');
        }
      }
    }
  }
  assert.ok(nights >= 12, `nights planned and played: ${nights}`);
});

// `chatty` is how much someone talks and texts, and the seed says the `quiet` ones do not say much.
// Lines written for one of a person's tags are theirs; everything else is generic chatter.
test('the quiet ones are not the group\'s texters: generic chatter goes to the talkative', () => {
  const lines = [];
  const director = engine.createDirector({ cast, content, rewrite: (kind, text, context) => { if (kind === 'chat') lines.push(context); return text; } });
  const people = director.engine.cast;
  const { index } = director.engine;
  const writtenFor = (beatId, id) => Object.values(index.beats[beatId]?.beat.roles ?? {}).some((role) => {
    const where = role.where ?? {};
    return (where.tag && people.hasTag(id, where.tag)) || (where.tagsAny ?? []).some((tag) => people.hasTag(id, tag));
  });
  for (const [playerId, seed] of [['jason', 1], ['kelsey', 2]]) {
    const state = director.newGame({ playerId, seed });
    for (let d = 0; d < 100; d += 1) {
      const day = state.clock.day;
      director.passTime(state);
      director.passTime(state);
      const offers = director.tonight(state);
      if (offers.length && state.clock.day === day) {
        director.startScenario(state, offers[0].scenarioId);
        finishNight(director, state, seed * 101 + d);
      } else while (state.clock.day === day) director.passTime(state);
    }
  }
  const generic = {};
  for (const line of lines) if (line.from && line.beatId && !writtenFor(line.beatId, line.from)) generic[line.from] = (generic[line.from] ?? 0) + 1;
  const nonResidents = people.humanIds.filter((id) => !people.isResident(id));
  const counts = nonResidents.map((id) => generic[id] ?? 0).sort((a, b) => a - b);
  const median = counts[Math.floor(counts.length / 2)];
  const quiet = nonResidents.filter((id) => people.hasTag(id, 'quiet'));
  assert.ok(quiet.length > 0, 'the seed has someone who does not say much');
  for (const id of quiet) assert.ok((generic[id] ?? 0) < median, `${id} sent ${generic[id]} lines of generic chatter; the median is ${median}`);
});

test('between nights the phone does not go quiet: three weeks of slots, hardly any with nothing in them, never a silent day', () => {
  const { director } = makeDirector();
  for (const [playerId, seed, from] of [['chance', 77, '2012-10-08'], ['kelsey', 5, '2013-02-04'], ['somaya', 8, null], ['sara', 300, '2012-11-12']]) {
    const state = director.newGame({ playerId, seed });
    if (from) director.jumpTo(state, from);
    let empty = 0;
    let slots = 0;
    const perDay = {};
    for (let i = 0; i < 84; i += 1) {
      const out = director.passTime(state);
      const shown = out.filter((o) => o.type !== 'world').length;
      slots += 1;
      if (!shown) empty += 1;
      perDay[state.clock.day] = (perDay[state.clock.day] ?? 0) + shown;
    }
    assert.ok(empty <= slots * 0.1, `${playerId}/${seed}: ${empty} of ${slots} slots had nothing in them`);
    assert.deepEqual(Object.entries(perDay).filter(([, n]) => n === 0), [], `${playerId}/${seed}: a whole day with nothing`);
  }
});
