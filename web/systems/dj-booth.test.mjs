// Unit tests for the pure DJ booth model. Run: node --test web/systems/dj-booth.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CRATE,
  DJ_TUNING as T,
  MOMENT_KINDS,
  buildPattern,
  createDjModel,
  crossfadeGain,
  mulberry32,
  wrapPhase,
} from './dj-booth.mjs';

const DT = 1 / 60;
const CAST = [
  { id: 'c_one', name: 'Avery', group: 'main_crew' },
  { id: 'c_two', name: 'Blake', group: 'main_crew' },
  { id: 'c_three', name: 'Devon', group: 'other_crew' },
];

const near = (actual, expected, eps = 1e-6, msg) =>
  assert.ok(Math.abs(actual - expected) <= eps, msg || `expected ${actual} to be within ${eps} of ${expected}`);

function run(m, seconds) {
  const n = Math.round(seconds / DT);
  for (let i = 0; i < n; i++) m.step(DT);
}

/** Steps until the deck's beat position passes the next multiple of `every` (plus offset). */
function untilBeat(m, deck, every, offset = 0) {
  const d = m.state.decks[deck];
  const target = (Math.floor((d.beatPos - offset) / every + 1e-9) + 1) * every + offset;
  let guard = 0;
  while (d.beatPos < target && guard++ < 60 * 240) m.step(DT);
  assert.ok(d.beatPos >= target, 'deck never reached the target beat');
}

function collect(m) {
  return m.drainEvents();
}

/** A custom two-track crate with round numbers for clock maths. */
const SIMPLE = [
  { id: 'one', title: 'One', artist: 'Test', bpm: 120, energy: 60, genre: 'house', key: 'Am' },
  { id: 'two', title: 'Two', artist: 'Test', bpm: 120, energy: 66, genre: 'edm', key: 'Am' },
  { id: 'fast', title: 'Fast', artist: 'Test', bpm: 150, energy: 64, genre: 'hiphop', key: 'Am' },
];

// ─── Crate ───────────────────────────────────────────────────────────────────

test('crate: about a dozen tracks, unique ids, sane fields', () => {
  assert.ok(CRATE.length >= 10 && CRATE.length <= 16, `crate size ${CRATE.length}`);
  assert.equal(new Set(CRATE.map((t) => t.id)).size, CRATE.length, 'ids are unique');
  assert.equal(new Set(CRATE.map((t) => t.title)).size, CRATE.length, 'titles are unique');
  for (const t of CRATE) {
    for (const f of ['id', 'title', 'artist', 'genre', 'key']) assert.equal(typeof t[f], 'string', `${t.id}.${f}`);
    assert.ok(t.title.length > 0 && t.artist.length > 0);
    assert.ok(Number.isFinite(t.bpm));
    assert.ok(t.energy >= 0 && t.energy <= 100, `${t.id} energy`);
    assert.match(t.key, /^[A-G](#|b)?m?$/, `${t.id} key`);
  }
});

test('crate: BPM ranges per genre and every genre present', () => {
  const ranges = {
    house: (b) => b >= 122 && b <= 128,
    edm: (b) => b >= 128 && b <= 132,
    hiphop: (b) => (b >= 88 && b <= 100) || (b >= 140 && b <= 150),
    reggaeton: (b) => b >= 92 && b <= 100,
    throwback: (b) => b >= 105 && b <= 120,
  };
  const seen = new Set();
  for (const t of CRATE) {
    assert.ok(ranges[t.genre], `unknown genre ${t.genre}`);
    assert.ok(ranges[t.genre](t.bpm), `${t.id}: ${t.bpm} BPM is out of range for ${t.genre}`);
    seen.add(t.genre);
  }
  assert.deepEqual([...seen].sort(), Object.keys(ranges).sort());
  assert.ok(CRATE.some((t) => t.genre === 'hiphop' && t.bpm >= 140), 'has a halftime trap track');
  assert.ok(CRATE.some((t) => t.genre === 'hiphop' && t.bpm <= 100), 'has a slow hip-hop track');
});

test('crate: every track can be beat-matched to some other track within the tempo range', () => {
  for (const a of CRATE) {
    const reachable = CRATE.some((b) => b.id !== a.id && Math.abs(a.bpm / b.bpm - 1) * 100 <= T.tempoRangePct);
    assert.ok(reachable, `${a.id} has no mixable neighbour`);
  }
});

// ─── Clocks and phase ────────────────────────────────────────────────────────

test('seeded rng is deterministic and in range', () => {
  const a = mulberry32(42);
  const b = mulberry32(42);
  const c = mulberry32(43);
  const xs = Array.from({ length: 50 }, () => a());
  assert.deepEqual(xs, Array.from({ length: 50 }, () => b()));
  assert.notDeepEqual(xs, Array.from({ length: 50 }, () => c()));
  assert.ok(xs.every((x) => x >= 0 && x < 1));
});

test('beat position advances with BPM and tempo', () => {
  const m = createDjModel({ seed: 1, crate: SIMPLE });
  assert.equal(m.load('A', 'one'), true);
  assert.equal(m.state.decks.A.bpmEffective, 120);
  m.step(1);
  assert.equal(m.state.decks.A.beatPos, 0, 'a stopped deck does not move');
  m.play('A');
  m.step(1);
  near(m.state.decks.A.beatPos, 2, 1e-9); // 120 BPM = 2 beats per second
  m.setTempo('A', 5);
  near(m.state.decks.A.bpmEffective, 126, 1e-9);
  m.step(10);
  near(m.state.decks.A.beatPos, 2 + 21, 1e-6);
  m.pause('A');
  m.step(3);
  near(m.state.decks.A.beatPos, 23, 1e-6);
  m.cue('A');
  assert.equal(m.state.decks.A.beatPos, 0);
  assert.equal(m.state.decks.A.playing, false);
});

test('step(dt) gives the same clock whether called in big or small slices', () => {
  const a = createDjModel({ seed: 1, crate: SIMPLE });
  const b = createDjModel({ seed: 1, crate: SIMPLE });
  for (const m of [a, b]) {
    m.load('A', 'one');
    m.setTempo('A', -3.5);
    m.play('A');
  }
  a.step(7.5);
  for (let i = 0; i < 450; i++) b.step(1 / 60);
  near(a.state.decks.A.beatPos, b.state.decks.A.beatPos, 1e-6);
  near(a.state.decks.A.beatPos, 7.5 * (120 * 0.965) / 60, 1e-6);
});

test('tempo is clamped to the slider range', () => {
  const m = createDjModel({ seed: 1, crate: SIMPLE });
  m.load('A', 'one');
  assert.equal(m.setTempo('A', 20), T.tempoRangePct);
  assert.equal(m.setTempo('A', -20), -T.tempoRangePct);
  near(m.state.decks.A.bpmEffective, 120 * 0.92, 1e-9);
  assert.throws(() => m.setTempo('C', 1), RangeError);
});

test('wrapPhase and phaseOffsetBeats: sign, range and wrap-around', () => {
  near(wrapPhase(0.25), 0.25);
  near(wrapPhase(0.75), -0.25);
  near(wrapPhase(-0.75), 0.25);
  near(wrapPhase(1.1), 0.1, 1e-9);
  assert.equal(wrapPhase(0.5), -0.5);
  assert.equal(wrapPhase(-0.5), -0.5);
  for (let x = -3; x <= 3; x += 0.0625) {
    const w = wrapPhase(x);
    assert.ok(w >= -0.5 && w < 0.5, `wrapPhase(${x}) = ${w}`);
  }

  const m = createDjModel({ seed: 1, crate: SIMPLE });
  assert.equal(m.phaseOffsetBeats(), 0, 'no tracks loaded');
  m.load('A', 'one');
  m.load('B', 'two');
  const { A, B } = m.state.decks;
  A.beatPos = 4.25;
  B.beatPos = 9.0;
  near(m.phaseOffsetBeats(), 0.25); // A is a quarter beat ahead
  A.beatPos = 4.9;
  B.beatPos = 12.1;
  near(m.phaseOffsetBeats(), -0.2, 1e-9); // wraps: A is 0.2 behind, not 0.8 ahead
  A.beatPos = 7.1;
  B.beatPos = 3.9;
  near(m.phaseOffsetBeats(), 0.2, 1e-9);
  A.beatPos = 2.5;
  B.beatPos = 6.0;
  assert.equal(m.phaseOffsetBeats(), -0.5);
});

test('phase drifts when BPMs differ and holds when they match', () => {
  const m = createDjModel({ seed: 1, crate: SIMPLE });
  m.load('A', 'one');
  m.load('B', 'two');
  m.play('A');
  m.play('B');
  m.step(20);
  near(m.phaseOffsetBeats(), 0, 1e-6);
  m.setTempo('B', 1); // 121.2 BPM: B gains 0.02 beat per second
  m.step(5);
  near(m.phaseOffsetBeats(), -0.1, 1e-6);
});

test('nudge pushes phase by a small clamped amount', () => {
  const m = createDjModel({ seed: 1, crate: SIMPLE });
  m.load('A', 'one');
  m.load('B', 'two');
  m.state.decks.A.beatPos = 8;
  m.state.decks.B.beatPos = 8;
  m.nudge('B', 0.1);
  near(m.phaseOffsetBeats(), -0.1, 1e-9);
  m.nudge('B', -0.1);
  near(m.phaseOffsetBeats(), 0, 1e-9);
  m.nudge('A', 5); // clamped
  near(m.state.decks.A.beatPos, 8 + T.nudgeMax, 1e-9);
  m.cue('A');
  m.nudge('A', -0.1); // never before the first beat, same phase
  near(m.state.decks.A.beatPos, 0.9, 1e-9);
  assert.equal(m.nudge('A', 0.01), true);
  const empty = createDjModel({ seed: 1, crate: SIMPLE });
  assert.equal(empty.nudge('A', 0.1), false);
});

test('sync matches tempo and phase, then has a cooldown', () => {
  const m = createDjModel({ seed: 1, crate: SIMPLE });
  m.load('A', 'one');
  m.load('B', 'two');
  m.setTempo('A', 3);
  m.play('A');
  m.play('B');
  m.step(3.3);
  assert.ok(Math.abs(m.phaseOffsetBeats()) > 0.01);
  assert.equal(m.sync('B'), true);
  near(m.state.decks.B.bpmEffective, m.state.decks.A.bpmEffective, 1e-9);
  near(m.phaseOffsetBeats(), 0, 1e-9);
  assert.equal(m.state.sync.cooldown, T.syncCooldown);

  m.setTempo('B', 0);
  assert.equal(m.sync('B'), false, 'still cooling down');
  near(m.state.decks.B.bpmEffective, 120, 1e-9);
  m.step(T.syncCooldown + 0.1);
  assert.equal(m.state.sync.cooldown, 0);
  assert.equal(m.sync('B'), true);

  // Out of the +/-8 % range: refuses and does not spend the cooldown.
  const far = createDjModel({ seed: 1, crate: SIMPLE });
  far.load('A', 'one');
  far.load('B', 'fast');
  assert.equal(far.sync('B'), false);
  assert.equal(far.state.sync.cooldown, 0);
  assert.equal(far.state.decks.B.tempoPct, 0);
  assert.equal(createDjModel({ seed: 1, crate: SIMPLE }).sync('A'), false, 'nothing loaded');
});

test('crossfader: equal-power gains, clamped, decides what is audible', () => {
  near(crossfadeGain('A', -1), 1);
  assert.equal(crossfadeGain('B', -1), 0);
  assert.equal(crossfadeGain('A', 1), 0);
  near(crossfadeGain('B', 1), 1);
  near(crossfadeGain('A', 0), Math.SQRT1_2);
  near(crossfadeGain('A', 0) ** 2 + crossfadeGain('B', 0) ** 2, 1);

  const m = createDjModel({ seed: 1, crate: SIMPLE });
  assert.equal(m.state.crossfader, -1);
  assert.equal(m.setCrossfader(4), 1);
  assert.equal(m.setCrossfader(-4), -1);
  m.load('A', 'one');
  m.load('B', 'two');
  m.play('A');
  m.play('B');
  m.step(0.1);
  assert.equal(m.state.liveDeck, 'A');
  assert.equal(m.state.levels.B, 0);
  assert.equal(m.state.mix.both, false);
  m.setCrossfader(0);
  m.step(0.1);
  assert.equal(m.state.mix.both, true);
  m.setVolume('A', 0);
  m.step(0.1);
  assert.equal(m.state.liveDeck, 'B');
});

test('load: resets the deck, rejects unknown tracks and never yanks the live track', () => {
  const m = createDjModel({ seed: 1, crate: SIMPLE });
  assert.equal(m.load('A', 'nope'), false);
  assert.equal(m.play('A'), false, 'cannot play an empty deck');
  m.load('A', 'one');
  m.setTempo('A', 4);
  m.play('A');
  m.step(2);
  assert.equal(m.load('A', 'two'), false, 'deck A is what the room hears');
  assert.equal(m.state.decks.A.trackId, 'one');
  m.pause('A');
  assert.equal(m.load('A', 'two'), true);
  assert.deepEqual(
    { ...m.state.decks.A },
    { trackId: 'two', playing: false, tempoPct: 0, volume: 0.85, lowKill: false, beatPos: 0, bpmEffective: 120 },
  );
  // A deck that plays silently (crossfader on the other side) may be reloaded.
  m.load('B', 'one');
  m.play('B');
  m.step(1);
  assert.equal(m.load('B', 'fast'), true);
});

// ─── Mixing ──────────────────────────────────────────────────────────────────

/** Starts deck B locked to deck A on a phrase start and blends across over `beats`. */
function blendAcross(m, from, to, beats = 16) {
  untilBeat(m, from, 16);
  m.play(to);
  m.nudge(to, wrapPhase(m.state.decks[from].beatPos - m.state.decks[to].beatPos));
  m.setLowKill(to, true);
  const fromSide = from === 'A' ? -1 : 1;
  const start = m.state.decks[from].beatPos;
  let swapped = false;
  let guard = 0;
  while (guard++ < 60 * 120) {
    const p = Math.min(1, (m.state.decks[from].beatPos - start) / beats);
    m.setCrossfader(fromSide * (1 - 2 * p));
    if (!swapped && p >= 0.5) {
      swapped = true;
      m.setLowKill(from, true);
      m.setLowKill(to, false);
    }
    m.step(DT);
    if (p >= 1) break;
  }
  m.pause(from);
  m.setLowKill(from, false);
  m.step(DT);
}

test('a locked blend that completes is a clean mix', () => {
  const m = createDjModel({ seed: 3, crate: SIMPLE, partyEnergy: 50 });
  m.load('A', 'one');
  m.play('A');
  run(m, 20);
  collect(m);
  m.load('B', 'two');
  const before = m.state.crowd.energy;
  blendAcross(m, 'A', 'B', 16);
  const events = collect(m);
  const clean = events.find((e) => e.kind === 'clean_mix');
  assert.ok(clean, `expected a clean_mix, got ${events.map((e) => e.kind).join(',')}`);
  assert.equal(clean.type, 'dj_moment');
  assert.ok(clean.delta > 0);
  assert.equal(m.state.counters.cleanMixes, 1);
  assert.equal(m.state.counters.trainwrecks, 0);
  assert.equal(m.state.counters.muddySec, 0, 'lows were swapped, no mud');
  assert.equal(m.state.liveDeck, 'B');
  assert.ok(m.state.crowd.energy > before + 4, `energy ${before} -> ${m.state.crowd.energy}`);
  assert.ok(m.state.score >= 100);
});

test('swapping back and forth right away earns nothing (no farming)', () => {
  // One genre only, so no request can muddy the numbers.
  const crate = SIMPLE.slice(0, 2).map((t) => ({ ...t, genre: 'house' }));
  const m = createDjModel({ seed: 3, crate, partyEnergy: 50 });
  m.load('A', 'one');
  m.load('B', 'two');
  m.play('A');
  run(m, 26);
  blendAcross(m, 'A', 'B', 12); // a fair first mix
  assert.equal(m.state.counters.cleanMixes, 1);
  const scoreAfterFirst = m.state.score;
  collect(m);
  let gained = 0;
  for (let i = 0; i < 4; i++) {
    const [from, to] = i % 2 === 0 ? ['B', 'A'] : ['A', 'B'];
    blendAcross(m, from, to, 12); // locked and tidy, but only about 8 s after the last swap
    gained += collect(m)
      .filter((e) => e.kind === 'clean_mix' || e.kind === 'pick_good')
      .reduce((sum, e) => sum + e.delta, 0);
  }
  assert.equal(m.state.counters.cleanMixes, 5, 'they still count as clean mixes');
  assert.ok(gained < 1, `ping-pong mixes gained ${gained}`);
  assert.equal(m.state.counters.requestsPlayed, 0);
  assert.ok(m.state.score - scoreAfterFirst < 150, `and barely score (${m.state.score - scoreAfterFirst})`);
});

test('a blend that is locked for too few beats is not a clean mix', () => {
  const m = createDjModel({ seed: 3, crate: SIMPLE });
  m.load('A', 'one');
  m.play('A');
  run(m, 5);
  m.load('B', 'two');
  blendAcross(m, 'A', 'B', 4);
  assert.equal(m.state.counters.cleanMixes, 0);
  assert.equal(m.state.counters.trainwrecks, 0);
});

test('both decks audible and out of phase for more than a couple of beats is a trainwreck', () => {
  const m = createDjModel({ seed: 3, crate: SIMPLE });
  m.load('A', 'one');
  m.load('B', 'two');
  m.play('A');
  run(m, 4);
  m.play('B');
  m.nudge('B', 0.25);
  m.nudge('B', 0.1); // 0.35 beat apart, same BPM
  collect(m);
  m.setCrossfader(0);
  run(m, 0.9); // 1.8 beats: not yet
  assert.equal(m.state.counters.trainwrecks, 0);
  assert.equal(m.state.mix.clashing, true);
  const before = m.state.crowd.energy;
  run(m, 0.6); // past 2.5 beats
  assert.equal(m.state.counters.trainwrecks, 1);
  const wreck = collect(m).find((e) => e.kind === 'trainwreck');
  assert.ok(wreck && wreck.type === 'dj_moment');
  assert.ok(m.state.crowd.energy <= before - T.trainwreckHit + 1);
  run(m, 5); // keeps going: more wrecks, more drain
  assert.ok(m.state.counters.trainwrecks >= 2);
  // Finishing a wrecked blend is never a clean mix.
  m.setCrossfader(1);
  run(m, 0.5);
  assert.equal(m.state.counters.cleanMixes, 0);
});

test('a BPM mismatch beyond the threshold wrecks even when started in phase', () => {
  const m = createDjModel({ seed: 3, crate: SIMPLE });
  m.load('A', 'one');
  m.load('B', 'two');
  m.setTempo('B', 6); // 127.2 vs 120
  m.play('A');
  m.play('B');
  m.setCrossfader(0);
  run(m, 3);
  assert.ok(m.state.counters.trainwrecks >= 1);
});

test('small drift inside the tolerance does not wreck', () => {
  const m = createDjModel({ seed: 3, crate: SIMPLE });
  m.load('A', 'one');
  m.load('B', 'two');
  m.play('A');
  m.play('B');
  m.nudge('B', 0.08);
  m.setLowKill('B', true);
  m.setCrossfader(0);
  run(m, 8);
  assert.equal(m.state.counters.trainwrecks, 0);
  assert.equal(m.state.mix.matched, true);
  assert.ok(m.state.mix.matchedBeats >= 15);
});

test('muddy bass: both lows up through a blend costs energy, a low kill avoids it', () => {
  const play = (kill) => {
    const m = createDjModel({ seed: 3, crate: SIMPLE, partyEnergy: 60 });
    m.load('A', 'one');
    m.load('B', 'two');
    m.play('A');
    m.play('B');
    m.setLowKill('B', kill);
    m.setCrossfader(0);
    run(m, 10);
    return m;
  };
  const clean = play(true);
  const muddy = play(false);
  assert.equal(clean.state.counters.muddySec, 0);
  assert.ok(muddy.state.counters.muddySec > 7);
  assert.ok(muddy.state.crowd.energy < clean.state.crowd.energy - 6, `${muddy.state.crowd.energy} vs ${clean.state.crowd.energy}`);
  assert.ok(muddy.state.noiseDb > clean.state.noiseDb, 'low end is louder for the house');
});

test('whiplash: an unprepared big BPM jump hurts, the same cut on the phrase does not', () => {
  const cut = (onPhrase) => {
    const m = createDjModel({ seed: 3, crate: SIMPLE, partyEnergy: 60 });
    m.load('A', 'one');
    m.load('B', 'fast');
    m.play('A');
    run(m, 3);
    untilBeat(m, 'A', 16, onPhrase ? 0 : 6);
    collect(m);
    const before = m.state.crowd.energy;
    m.play('B');
    m.setCrossfader(1);
    m.pause('A');
    run(m, 0.2);
    return { m, delta: m.state.crowd.energy - before, kinds: collect(m).map((e) => e.kind) };
  };
  const bad = cut(false);
  const good = cut(true);
  assert.ok(bad.kinds.includes('whiplash'), bad.kinds.join(','));
  assert.equal(bad.m.state.counters.whiplashes, 1);
  assert.ok(bad.delta < -3, `whiplash delta ${bad.delta}`);
  assert.ok(good.kinds.includes('phrase_cut'), good.kinds.join(','));
  assert.equal(good.m.state.counters.whiplashes, 0);
  assert.ok(good.delta > bad.delta + 5);
  assert.ok(!bad.kinds.includes('pick_good'), 'no credit for the pick after a whiplash');
  for (const k of ['whiplash', 'phrase_cut']) assert.ok(!MOMENT_KINDS.includes(k), 'booth-only notes are not host moments');
});

test('whiplash: a big energy jump counts too, and a cut right after a landed drop is prepared', () => {
  const crate = [
    { id: 'low', title: 'Low', artist: 'Test', bpm: 120, energy: 30, genre: 'house', key: 'Am' },
    { id: 'high', title: 'High', artist: 'Test', bpm: 120, energy: 90, genre: 'edm', key: 'Am' },
  ];
  const start = () => {
    const m = createDjModel({ seed: 3, crate, partyEnergy: 60 });
    m.load('A', 'low');
    m.load('B', 'high');
    m.play('A');
    return m;
  };
  const swap = (m) => {
    m.play('B');
    m.setCrossfader(1);
    m.pause('A');
    run(m, 0.2);
  };
  const off = start();
  untilBeat(off, 'A', 16, 5);
  swap(off);
  assert.equal(off.state.counters.whiplashes, 1, 'same BPM, but energy 30 to 90 mid-phrase');

  const afterDrop = start();
  untilBeat(afterDrop, 'A', 16, 8);
  afterDrop.drop();
  untilBeat(afterDrop, 'A', 16);
  assert.equal(afterDrop.drop(), 'landed');
  run(afterDrop, 1.5); // three beats later, off the phrase, but riding the drop
  swap(afterDrop);
  assert.equal(afterDrop.state.counters.whiplashes, 0);
  assert.equal(afterDrop.state.counters.phraseCuts, 1);
});

test('the model needs no DOM and no WebAudio (the audio layer simply is not there in Node)', async () => {
  assert.equal(typeof document, 'undefined');
  assert.equal(typeof AudioContext, 'undefined');
  const { createDjAudio, mount } = await import('./dj-booth.mjs');
  assert.equal(typeof mount, 'function');
  assert.equal(createDjAudio(createDjModel({ seed: 1 })), null);
});

test('dead air drains the room and reports once per silence', () => {
  const m = createDjModel({ seed: 3, crate: SIMPLE, partyEnergy: 60 });
  run(m, 5);
  assert.equal(m.state.counters.deadAirSec, 0, 'no penalty before the set starts');
  assert.equal(m.state.crowd.energy, 60);
  m.load('A', 'one');
  m.play('A');
  run(m, 3);
  collect(m);
  const before = m.state.crowd.energy;
  m.pause('A');
  run(m, 6);
  const events = collect(m).filter((e) => e.kind === 'dead_air');
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'dj_moment');
  near(m.state.counters.deadAirSec, 6, 0.05);
  assert.ok(m.state.crowd.energy < before - 12, `${before} -> ${m.state.crowd.energy}`);
  assert.equal(m.state.liveDeck, null);
  // A deck playing with the crossfader on the other side is still dead air.
  m.load('B', 'two');
  m.play('B');
  run(m, 2);
  assert.ok(m.state.counters.deadAirSec > 7.9);
});

test('a track left on goes stale after about a minute', () => {
  const m = createDjModel({ seed: 3, crate: SIMPLE, partyEnergy: 60 });
  m.load('A', 'one');
  m.play('A');
  run(m, 55);
  assert.equal(m.state.stale, 0);
  const fresh = m.state.crowd.energy;
  run(m, 25); // t = 80 s: fully stale for 5 s
  assert.equal(m.state.stale, 1);
  assert.ok(collect(m).some((e) => e.kind === 'stale'));
  const dropA = fresh - m.state.crowd.energy;
  assert.ok(dropA > 8, `stale drain ${dropA}`);
  // Swapping to the same tired track on the other deck does not reset it.
  m.load('B', 'one');
  m.play('B');
  m.setCrossfader(1);
  m.pause('A');
  run(m, 1);
  assert.equal(m.state.stale, 1);
});

// ─── Drop ────────────────────────────────────────────────────────────────────

test('drop: a build released on a 16-beat boundary lands, 32 pays more', () => {
  const m = createDjModel({ seed: 5, crate: SIMPLE, partyEnergy: 50 });
  assert.equal(m.drop(), 'no_music');
  m.load('A', 'one');
  m.play('A');
  untilBeat(m, 'A', 16, 8); // beat 8
  collect(m);
  assert.equal(m.drop(), 'build');
  assert.equal(m.state.drop.phase, 'build');
  untilBeat(m, 'A', 16); // beat 16
  const before = m.state.crowd.energy;
  assert.equal(m.drop(), 'landed');
  const e16 = collect(m).find((e) => e.kind === 'drop_landed');
  assert.ok(e16 && e16.type === 'dj_moment');
  near(m.state.crowd.energy - before, T.dropGain16, 1e-6);
  assert.equal(m.state.counters.drops, 1);
  assert.equal(m.state.drop.phase, 'idle');
  assert.equal(m.drop(), 'cooldown');
  assert.equal(m.state.drop.phase, 'idle');

  run(m, T.dropCooldown);
  untilBeat(m, 'A', 32, 24); // 8 beats before a 32 boundary
  assert.equal(m.drop(), 'build');
  untilBeat(m, 'A', 32);
  const before32 = m.state.crowd.energy;
  assert.equal(m.drop(), 'landed');
  near(m.state.crowd.energy - before32, T.dropGain32, 1e-6);
  assert.equal(m.state.counters.drops, 2);
});

test('drop: off the phrase, too short a build, or left hanging all miss', () => {
  const start = () => {
    const m = createDjModel({ seed: 5, crate: SIMPLE, partyEnergy: 50 });
    m.load('A', 'one');
    m.play('A');
    return m;
  };
  // Off the phrase.
  let m = start();
  untilBeat(m, 'A', 16, 2);
  m.drop();
  untilBeat(m, 'A', 16, 9);
  const before = m.state.crowd.energy;
  assert.equal(m.drop(), 'missed');
  near(m.state.crowd.energy - before, -T.dropMiss, 1e-6);
  assert.equal(m.state.counters.drops, 0);
  assert.equal(m.state.counters.dropsMissed, 1);
  assert.ok(collect(m).some((e) => e.kind === 'drop_missed' && e.type === 'dj_moment'));

  // On the phrase but with no build-up.
  m = start();
  untilBeat(m, 'A', 16, 14);
  m.drop();
  untilBeat(m, 'A', 16);
  assert.equal(m.drop(), 'missed');

  // Never released.
  m = start();
  run(m, 2);
  m.drop();
  run(m, (T.dropMaxBuild + 2) / 2);
  assert.equal(m.state.drop.phase, 'idle');
  assert.equal(m.state.counters.dropsMissed, 1);

  // Music stops under the build.
  m = start();
  run(m, 2);
  m.drop();
  m.pause('A');
  run(m, 0.1);
  assert.equal(m.state.counters.dropsMissed, 1);
});

// ─── Requests ────────────────────────────────────────────────────────────────

function waitForRequest(m) {
  let guard = 0;
  while (!m.state.request && guard++ < 60 * 60) m.step(DT);
  assert.ok(m.state.request, 'a request should have arrived within a minute');
  return m.state.request;
}

test('requests: a cast member asks for another genre; playing it in time pays', () => {
  const m = createDjModel({ seed: 11, cast: CAST, partyEnergy: 50 });
  m.load('A', 'lanai-afterglow');
  m.play('A');
  const r = waitForRequest(m);
  assert.ok(CAST.some((c) => c.id === r.by && c.name === r.name));
  assert.notEqual(r.genre, 'house', 'asks for something that is not already playing');
  assert.ok(r.text.startsWith(`${r.name} wants `));
  assert.ok(m.state.time >= T.requestFirstMin && m.state.time <= T.requestFirstMin + T.requestFirstSpan + 1);
  assert.equal(r.timeLeft, T.requestWindow);
  collect(m);

  const pick = CRATE.find((t) => t.genre === r.genre);
  m.load('B', pick.id);
  untilBeat(m, 'A', 16); // cut on the phrase
  m.play('B');
  m.setCrossfader(1);
  m.pause('A');
  const before = m.state.crowd.energy;
  run(m, 5);
  const played = collect(m).find((e) => e.kind === 'request_played');
  assert.ok(played, 'request_played fired');
  assert.equal(played.type, 'dj_moment');
  assert.equal(played.requestBy, r.by);
  assert.equal(m.state.request, null);
  assert.equal(m.state.counters.requestsPlayed, 1);
  assert.ok(m.state.crowd.energy > before + 4);
});

test('requests: ignoring one costs a little and reports who gave up', () => {
  const m = createDjModel({ seed: 11, cast: CAST, partyEnergy: 50 });
  m.load('A', 'lanai-afterglow');
  m.play('A');
  const r = waitForRequest(m);
  collect(m);
  run(m, T.requestWindow - 1);
  assert.ok(m.state.request, 'still open just before the window closes');
  run(m, 1.5);
  assert.equal(m.state.request, null);
  const ignored = collect(m).find((e) => e.kind === 'request_ignored');
  assert.ok(ignored && ignored.type === 'dj_moment');
  assert.equal(ignored.requestBy, r.by);
  assert.ok(ignored.delta < 0 && ignored.delta >= -T.requestMiss);
  assert.equal(m.state.counters.requestsIgnored, 1);
  assert.equal(m.state.counters.requestsPlayed, 0);
  // And another one comes along later.
  waitForRequest(m);
});

test('requests: fulfilled beats ignored on the same seed', () => {
  const play = (fulfil) => {
    const m = createDjModel({ seed: 21, cast: CAST, partyEnergy: 50 });
    m.load('A', 'lanai-afterglow');
    m.play('A');
    const r = waitForRequest(m);
    if (fulfil) {
      m.load('B', CRATE.find((t) => t.genre === r.genre).id);
      untilBeat(m, 'A', 16);
      m.play('B');
      m.setCrossfader(1);
      m.pause('A');
    }
    run(m, 10);
    return m.state.counters;
  };
  assert.equal(play(true).requestsPlayed, 1);
  assert.equal(play(false).requestsPlayed, 0);
});

test('requests work without a cast and never use pronouns', () => {
  const m = createDjModel({ seed: 4 });
  m.load('A', 'lanai-afterglow');
  m.play('A');
  const r = waitForRequest(m);
  assert.equal(r.by, null);
  assert.equal(r.name, 'Someone');
  run(m, T.requestWindow + 1);
  const events = collect(m);
  const ignored = events.find((e) => e.kind === 'request_ignored');
  assert.ok(ignored);
  assert.ok(!('requestBy' in ignored));
  for (const e of events) {
    if (e.text) assert.doesNotMatch(e.text, /\b(he|she|him|her|his|hers)\b/i, e.text);
  }
});

// ─── Whole sets ──────────────────────────────────────────────────────────────

/** A careful DJ: fresh picks a step above the room, locked blends, phrase cuts, drops on the phrase. */
function carefulSet(seed, seconds, opts = {}) {
  const m = createDjModel({ seed, clockMinutes: 300, partyEnergy: 50, cast: CAST, ...opts });
  const s = m.state;
  let live = 'A';
  const other = () => (live === 'A' ? 'B' : 'A');
  const energyLog = [];

  const choose = () => {
    const liveDeck = s.decks[live];
    const fresh = m.crate.filter((t) => t.id !== liveDeck.trackId && (s.wear[t.id] || 0) < 5);
    const reachable = (t) => Math.abs(liveDeck.bpmEffective / t.bpm - 1) * 100 <= T.tempoRangePct;
    const fit = (t) => {
      const step = t.energy - s.crowd.energy;
      let v = -Math.abs(step - 12);
      if (step >= T.pickStepMin && step <= T.pickStepMax) v += 30;
      if (reachable(t)) v += 15;
      if (s.request && s.request.genre === t.genre) v += 100;
      return v;
    };
    return fresh.sort((a, b) => fit(b) - fit(a))[0];
  };

  m.load('A', 'roller-rink-summer');
  m.play('A');
  let liveSince = 0;
  let dropped = false;
  while (s.time < seconds) {
    const d = s.decks[live];
    const beatInPhrase = d.beatPos % 16;
    const sinceSwap = s.time - liveSince;
    // One drop per track: build from beat 8 of a phrase, release on the boundary.
    if (!dropped && sinceSwap > 6 && sinceSwap < 22 && s.drop.cooldown === 0 && beatInPhrase >= 8 && beatInPhrase < 8.2) {
      dropped = true;
      assert.equal(m.drop(), 'build');
      untilBeat(m, live, 16);
      assert.equal(m.drop(), 'landed');
      continue;
    }
    if (sinceSwap > 30) {
      const next = choose();
      const to = other();
      m.pause(to);
      assert.equal(m.load(to, next.id), true);
      const pct = (d.bpmEffective / next.bpm - 1) * 100;
      if (Math.abs(pct) <= T.tempoRangePct) {
        m.setTempo(to, pct);
        blendAcross(m, live, to, 16);
      } else {
        untilBeat(m, live, 16); // too far apart to blend: cut on the phrase instead
        m.play(to);
        m.setCrossfader(to === 'A' ? -1 : 1);
        m.pause(live);
      }
      live = to;
      liveSince = s.time;
      dropped = false;
      continue;
    }
    m.step(DT);
    energyLog.push(s.crowd.energy);
  }
  return { m, energyLog };
}

/** A careless DJ: a trainwreck, some dead air, then one loop left on until it rots. */
function carelessSet(seed, seconds, opts = {}) {
  const m = createDjModel({ seed, clockMinutes: 300, partyEnergy: 50, cast: CAST, ...opts });
  m.load('A', 'roller-rink-summer');
  m.play('A');
  run(m, 10);
  m.load('B', 'mosquito-season'); // 144 over 112, nowhere near
  m.play('B');
  m.setCrossfader(0);
  run(m, 12);
  m.pause('A');
  m.pause('B');
  run(m, 8);
  m.setCrossfader(-1);
  m.play('A');
  run(m, seconds - m.state.time);
  return { m };
}

test('good set vs bad set: careful mixing holds the room, careless mixing empties it', () => {
  const good = carefulSet(101, 180);
  const bad = carelessSet(101, 180);
  const g = good.m.state;
  const b = bad.m.state;

  assert.ok(g.counters.cleanMixes >= 3, `clean mixes ${g.counters.cleanMixes}`);
  assert.ok(g.counters.drops >= 3, `drops ${g.counters.drops}`);
  assert.equal(g.counters.trainwrecks, 0);
  assert.equal(g.counters.whiplashes, 0);
  near(g.counters.deadAirSec, 0, 0.5);
  assert.ok(g.crowd.energy >= 75, `careful set ended at ${g.crowd.energy}`);

  assert.ok(b.counters.trainwrecks >= 2, `trainwrecks ${b.counters.trainwrecks}`);
  assert.ok(b.counters.deadAirSec >= 7.5);
  assert.ok(b.counters.staleSec > 30);
  assert.equal(b.counters.cleanMixes, 0);
  assert.ok(b.crowd.energy <= 30, `careless set ended at ${b.crowd.energy}`);

  assert.ok(g.crowd.energy - b.crowd.energy >= 45, `gap ${g.crowd.energy - b.crowd.energy}`);
  assert.ok(g.score > b.score * 3, `scores ${g.score} vs ${b.score}`);
});

test('tuning: a careful set stays at 75+ once warmed up, across seeds and start energies', () => {
  for (const seed of [1, 7, 2024]) {
    const { m, energyLog } = carefulSet(seed, 240);
    const tail = energyLog.slice(Math.floor(energyLog.length * 0.4));
    const min = Math.min(...tail);
    assert.ok(min >= 75, `seed ${seed}: dipped to ${min.toFixed(1)} after warm-up`);
    assert.ok(m.state.counters.requestsPlayed >= 1, `seed ${seed}: played a request`);
  }
  const cold = carefulSet(9, 180, { partyEnergy: 25 });
  assert.ok(cold.m.state.crowd.energy >= 75, `from a cold room: ${cold.m.state.crowd.energy}`);
});

test('tuning: leaving one track on sinks the room under 30 within three minutes', () => {
  for (const start of [50, 70]) {
    const m = createDjModel({ seed: 5, partyEnergy: start, cast: CAST });
    m.load('A', 'citrus-circuit');
    m.play('A');
    let under30At = null;
    while (m.state.time < 180) {
      m.step(DT);
      if (under30At === null && m.state.crowd.energy < 30) under30At = m.state.time;
    }
    assert.ok(under30At !== null && under30At <= 180, `from ${start}: never sank (${m.state.crowd.energy})`);
    assert.ok(under30At >= 75, `from ${start}: sank too fast, at ${under30At}s`);
  }
  // The careless script gets there too, inside the same window.
  const { m } = carelessSet(3, 150);
  assert.ok(m.state.crowd.energy < 30);
});

// ─── Determinism, state shape, events ────────────────────────────────────────

test('determinism: same seed and inputs give identical state, another seed differs', () => {
  const a = carefulSet(77, 120).m;
  const b = carefulSet(77, 120).m;
  assert.equal(JSON.stringify(a.state), JSON.stringify(b.state));
  assert.deepEqual(a.snapshot(), b.snapshot());

  const requests = (seed) => {
    const m = createDjModel({ seed, cast: CAST });
    m.load('A', 'lanai-afterglow');
    m.play('A');
    const seen = [];
    let lastId = 0;
    while (m.state.time < 400) {
      m.step(DT);
      if (m.state.request && m.state.request.id !== lastId) {
        lastId = m.state.request.id;
        seen.push(`${round(m.state.time)}:${m.state.request.by}:${m.state.request.genre}`);
      }
    }
    return seen;
  };
  const round = (v) => Math.round(v * 10) / 10;
  const r1 = requests(1);
  assert.ok(r1.length >= 4);
  assert.deepEqual(r1, requests(1));
  assert.notDeepEqual(r1, requests(2));
});

test('state is plain serialisable data with the documented shape', () => {
  const { m } = carefulSet(5, 60);
  const s = m.state;
  assert.deepEqual(JSON.parse(JSON.stringify(s)), structuredClone(s));
  for (const id of ['A', 'B']) {
    const d = s.decks[id];
    assert.deepEqual(Object.keys(d).sort(), ['beatPos', 'bpmEffective', 'lowKill', 'playing', 'tempoPct', 'trackId', 'volume']);
  }
  assert.ok(s.crossfader >= -1 && s.crossfader <= 1);
  for (const k of ['energy', 'desiredBpm', 'mood']) assert.ok(k in s.crowd);
  for (const k of ['cleanMixes', 'trainwrecks', 'drops', 'requestsPlayed', 'deadAirSec']) {
    assert.equal(typeof s.counters[k], 'number', k);
  }
  assert.equal(typeof s.score, 'number');
  assert.equal(typeof s.noiseDb, 'number');
  assert.ok('request' in s);
  assert.ok(s.crowd.energy >= 0 && s.crowd.energy <= 100);
  // A snapshot is detached from the live state.
  const snap = m.snapshot();
  snap.decks.A.beatPos = -1;
  assert.notEqual(s.decks.A.beatPos, -1);
});

test('events: a tick about every 10 s of play with the documented fields', () => {
  const seen = [];
  const m = createDjModel({ seed: 9, cast: CAST, onEvent: (e) => seen.push(e) });
  run(m, 30);
  assert.equal(seen.filter((e) => e.type === 'dj_set_tick').length, 0, 'no ticks while nothing plays');
  m.load('A', 'citrus-circuit');
  m.play('A');
  run(m, 35);
  const ticks = seen.filter((e) => e.type === 'dj_set_tick');
  assert.equal(ticks.length, 3);
  for (const k of ['energy', 'bpm', 'noiseDb', 'cleanMixes', 'trainwrecks', 'drops', 'requestsPlayed', 'minutes']) {
    assert.equal(typeof ticks[0][k], 'number', k);
  }
  assert.equal(ticks[0].bpm, 127);
  near(ticks[0].minutes, 10 / 60, 0.01);
  near(ticks[2].minutes, 0.5, 0.01);
  assert.ok(ticks[0].noiseDb > 80 && ticks[0].noiseDb < 110);
  // drainEvents returns the same things once.
  const drained = m.drainEvents();
  assert.equal(drained.length, seen.length);
  assert.equal(m.drainEvents().length, 0);
  // Host-facing moments only use the documented kinds.
  for (const e of seen) if (e.type === 'dj_moment') assert.ok(MOMENT_KINDS.includes(e.kind), e.kind);
});

test('a throwing listener never breaks the clock', () => {
  const m = createDjModel({
    seed: 9,
    onEvent: () => {
      throw new Error('host bug');
    },
  });
  m.load('A', 'citrus-circuit');
  m.play('A');
  assert.doesNotThrow(() => run(m, 25));
  assert.ok(m.state.decks.A.beatPos > 50);
});

test('crowd read: desired BPM follows the hour, mood follows energy', () => {
  const at = (clockMinutes, partyEnergy = 50) => createDjModel({ seed: 1, clockMinutes, partyEnergy }).state.crowd;
  assert.ok(at(60).desiredBpm < at(240).desiredBpm, 'early evening is slower than 10 pm');
  assert.ok(at(240).desiredBpm < at(400).desiredBpm, 'peak is after midnight');
  assert.ok(at(560).desiredBpm < at(400).desiredBpm, 'winds down late');
  assert.ok(at(300, 90).desiredBpm > at(300, 20).desiredBpm, 'a hot room wants it faster');
  assert.equal(at(300, 5).mood, 'dead');
  assert.equal(at(300, 50).mood, 'warming up');
  assert.equal(at(300, 95).mood, 'peaking');
});

test('track pick: a step above the room beats a vibe killer', () => {
  const pick = (id) => {
    const m = createDjModel({ seed: 1, partyEnergy: 80, clockMinutes: 300 });
    m.load('A', id);
    m.play('A');
    m.step(DT);
    return m.state.crowd.energy - 80;
  };
  assert.ok(pick('voltage-bloom') > 0, 'energy 84 at a room of 80');
  assert.ok(pick('slow-dance-machine') < -4, 'energy 40 at a room of 80');
});

test('noise: rises with level and low end, and the limit drops after midnight', () => {
  const settle = (setup, opts) => {
    const m = createDjModel({ seed: 1, ...opts });
    m.load('A', 'citrus-circuit');
    m.play('A');
    setup(m);
    run(m, 5);
    return m.state;
  };
  const full = settle((m) => m.setVolume('A', 1));
  const quiet = settle((m) => m.setVolume('A', 0.5));
  const killed = settle((m) => {
    m.setVolume('A', 1);
    m.setLowKill('A', true);
  });
  const silent = createDjModel({ seed: 1 }).state;
  assert.ok(full.noiseDb > quiet.noiseDb + 5, `${full.noiseDb} vs ${quiet.noiseDb}`);
  assert.ok(full.noiseDb > killed.noiseDb + 3, `${full.noiseDb} vs ${killed.noiseDb}`);
  assert.ok(silent.noiseDb < 75 && silent.noiseDb > 50, `room chatter ${silent.noiseDb}`);
  assert.ok(full.noiseDb > 90 && full.noiseDb < 100, `full volume ${full.noiseDb}`);

  const evening = settle((m) => m.setVolume('A', 1), { clockMinutes: 200 });
  const late = settle((m) => m.setVolume('A', 1), { clockMinutes: 400 });
  assert.equal(evening.noiseLimitDb, T.noiseLimitEveningDb);
  assert.equal(late.noiseLimitDb, T.noiseLimitLateDb);
  assert.equal(evening.houseHeat, 0);
  assert.ok(late.houseHeat > 0, 'full volume after midnight heats the house');
});

test('too quiet to dance to costs energy', () => {
  const play = (vol) => {
    const m = createDjModel({ seed: 1, partyEnergy: 60 });
    m.load('A', 'citrus-circuit');
    m.setVolume('A', vol);
    m.play('A');
    run(m, 20);
    return m.state.crowd.energy;
  };
  assert.ok(play(0.3) < play(0.8) - 8);
});

// ─── Patterns (pure, used by audio and by the beat grid) ─────────────────────

test('patterns: each genre gets its own rhythm', () => {
  const byId = Object.fromEntries(CRATE.map((t) => [t.id, t]));
  const steps = (arr, bar = 0) => arr.slice(bar * 16, bar * 16 + 16).flatMap((v, i) => (v ? [i] : []));

  const house = buildPattern(byId['citrus-circuit']);
  assert.equal(house.steps, 64);
  assert.deepEqual(steps(house.kick), [0, 4, 8, 12], 'four on the floor');

  const edm = buildPattern(byId['voltage-bloom']);
  assert.deepEqual(steps(edm.kick), [0, 4, 8, 12]);

  const dembow = buildPattern(byId['calle-naranja']);
  assert.equal(dembow.style, 'reggaeton');
  assert.deepEqual(steps(dembow.kick), [0, 4, 8, 12]);
  assert.deepEqual(steps(dembow.snare), [3, 6, 11, 14], 'dembow backbeat');

  const trap = buildPattern(byId['mosquito-season']);
  assert.equal(trap.style, 'trap');
  assert.deepEqual(steps(trap.snare), [8], 'halftime backbeat');
  assert.ok(trap.roll.some((r) => r >= 2), 'hat rolls');

  const boombap = buildPattern(byId['corner-store-gospel']);
  assert.equal(boombap.style, 'boombap');
  assert.deepEqual(steps(boombap.snare), [4, 12]);
  assert.ok(boombap.swing > 0);

  for (const t of CRATE) {
    const p = buildPattern(t);
    assert.equal(buildPattern(t), p, 'memoised');
    assert.ok(p.kick[0] > 0, `${t.id} has a downbeat kick`);
    assert.ok(p.bass.some(Boolean) && p.lead.some(Boolean), `${t.id} has bass and a lead`);
    for (const n of p.bass) if (n) assert.ok(n.midi >= 28 && n.midi <= 60, `${t.id} bass note ${n.midi}`);
    for (const n of p.lead) if (n) for (const midi of n.midis) assert.ok(midi >= 48 && midi <= 96, `${t.id} lead note ${midi}`);
  }
});
