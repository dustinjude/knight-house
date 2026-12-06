/**
 * Knight House: DJ booth mini-game for the house-party aux corner.
 *
 * Two decks, a crossfader, tempo control and a crowd that reacts to how well you mix.
 * Plain ES module: no build step, no dependencies, no assets, no network.
 *
 * Layers (kept apart on purpose):
 *   1. Pure model   createDjModel(opts)   beat clocks, phase math, crowd energy, scoring.
 *                                         Deterministic from a numeric seed, advanced with
 *                                         model.step(dt). Never touches DOM or audio, so it
 *                                         runs in Node tests and in a silent headless browser.
 *   2. Pure pattern buildPattern(track)   turns a crate entry into a 4-bar step pattern.
 *   3. Audio        createDjAudio(model)  WebAudio follower: a lookahead scheduler on
 *                                         AudioContext.currentTime that plays what the model
 *                                         says is happening. Created only after a user gesture.
 *   4. UI           mount(root, ctx)      DOM + Canvas 2D, pointer events, keyboard shortcuts.
 *
 * Host contract:
 *   mount(root, ctx) -> { destroy(), getState() }
 *   ctx = { player:{id,name}, cast?:[{id,name,group}], partyEnergy?, clockMinutes?, seed?,
 *           onEvent?(evt), onClose?() }
 *   Events: { type:'dj_set_tick', energy, bpm, noiseDb, cleanMixes, trainwrecks, drops,
 *             requestsPlayed, minutes }  roughly every 10 s of play, and
 *           { type:'dj_moment', kind, energy, requestBy? } with kind one of clean_mix,
 *             trainwreck, drop_landed, drop_missed, request_played, request_ignored, dead_air.
 *
 * All track titles and artists below are invented for this prototype.
 */

// ─────────────────────────────────────────────────────────────────────────────
// 1. Crate
// ─────────────────────────────────────────────────────────────────────────────

const track = (id, title, artist, bpm, energy, genre, key) =>
  Object.freeze({ id, title, artist, bpm, energy, genre, key });

/** Fictional tracks. BPM ranges per genre are checked by the unit tests. */
export const CRATE = Object.freeze([
  track('slow-dance-machine', 'Slow Dance Machine', 'The Prom Committee', 106, 40, 'throwback', 'C'),
  track('porchlight-static', 'Porchlight Static', 'Velvet Antenna', 122, 46, 'house', 'Am'),
  track('corner-store-gospel', 'Corner Store Gospel', 'Tre Halloway', 92, 48, 'hiphop', 'Dm'),
  track('lanai-afterglow', 'Lanai Afterglow', 'Marlowe Vex', 124, 58, 'house', 'Fm'),
  track('roller-rink-summer', 'Roller Rink Summer', 'Glitter Avenue', 112, 60, 'throwback', 'G'),
  track('lowrider-lullaby', 'Lowrider Lullaby', 'Big Cypress Collective', 96, 62, 'hiphop', 'Gm'),
  track('calle-naranja', 'Calle Naranja', 'Los Marea Alta', 94, 68, 'reggaeton', 'Am'),
  track('citrus-circuit', 'Citrus Circuit', 'Ondine Parkway', 127, 70, 'house', 'Gm'),
  track('mixtape-for-marisol', 'Mixtape for Marisol', 'Paper Satellites', 118, 74, 'throwback', 'D'),
  track('mosquito-season', 'Mosquito Season', 'Swampline', 142, 80, 'hiphop', 'Cm'),
  track('tostones-a-medianoche', 'Tostones a Medianoche', 'La Brisa 407', 98, 80, 'reggaeton', 'Em'),
  track('voltage-bloom', 'Voltage Bloom', 'Halcyon Runner', 128, 84, 'edm', 'Dm'),
  track('neon-monsoon', 'Neon Monsoon', 'Arcade Saints', 132, 95, 'edm', 'F#m'),
]);

/** Display names for genres, and how a request phrases them. */
export const GENRES = Object.freeze({
  house: Object.freeze({ label: 'house', ask: 'house' }),
  edm: Object.freeze({ label: 'EDM', ask: 'EDM' }),
  hiphop: Object.freeze({ label: 'hip-hop', ask: 'hip-hop' }),
  reggaeton: Object.freeze({ label: 'reggaeton', ask: 'reggaeton' }),
  throwback: Object.freeze({ label: 'throwback', ask: 'a throwback' }),
});

const genreLabel = (g) => (GENRES[g] ? GENRES[g].label : String(g));
const genreAsk = (g) => (GENRES[g] ? GENRES[g].ask : String(g));

// ─────────────────────────────────────────────────────────────────────────────
// 2. Tuning (every number the crowd model uses lives here)
// ─────────────────────────────────────────────────────────────────────────────

export const DJ_TUNING = Object.freeze({
  tempoRangePct: 8, // tempo slider range, +/- percent
  audibleLevel: 0.12, // deck level (volume x crossfader gain) above which the room hears it
  dominantHysteresis: 0.08,

  // Beat matching while both decks are audible
  matchBpm: 0.01, // effective BPMs within 1 %
  matchPhase: 0.1, // |phase| <= 0.10 beat counts as locked
  clashBpm: 0.03, // more than 3 % apart is a clash whatever the phase
  clashPhase: 0.2, // |phase| > 0.20 beat is a clash
  clashBeats: 2.5, // this many clashing beats in a row = trainwreck
  clashRepeatBeats: 8, // and another one every 8 clashing beats after that
  trainwreckHit: 8,
  trainwreckDrain: 1, // energy per second while the wreck keeps going

  // Clean mix = overlap that stayed locked, then the fade completed onto the other deck
  cleanMinBeats: 8,
  cleanFullBeats: 16,
  cleanShare: 0.6, // locked beats must be at least this share of the overlap
  cleanGain: 6,
  cleanFullGain: 8,
  tightPhase: 0.04, // average phase error for the score bonus
  // Swapping tracks back and forth must not farm energy: a transition only pays in full once
  // the outgoing track has had this much air time since the previous swap.
  minAirSec: 12, // below this a transition earns nothing
  fullAirSec: 24, // from here it earns everything

  // One track on too long
  staleStartSec: 60,
  staleFullSec: 75,
  staleDrain: 0.8, // energy per second once fully stale
  wearRecover: 0.5, // seconds of wear a resting track sheds per second
  wearCap: 120,
  repeatWearSec: 45, // bringing back a track this worn is a "they just heard that"
  repeatPenalty: 3,

  // A fresh track drags the room toward its own energy
  pullFreshSec: 40, // full pull until here, fading out by staleStartSec
  pullUp: 0.008, // per point of (track energy - crowd energy), per second
  pullUpMax: 0.2,
  pullDown: 0.01,
  pullDownSlack: 10,
  pullDownMax: 0.3,

  // Background decay: a room always needs feeding, more so when it is high
  decayBase: 0.03,
  decayHigh: 0.2, // times (energy/100)^2
  softCapFrom: 70, // gains shrink above this...
  softCapMin: 0.4, // ...down to this share at 100

  deadAirGrace: 1,
  deadAirDrain: 2,
  deadAirMomentSec: 3,
  deadAirHit: 5,

  quietLevel: 0.4, // master level below which nobody can dance to it
  quietDrain: 0.5,

  muddyGraceBeats: 4, // both decks' lows up together for longer than this
  muddyDrain: 1.2, // per second at an even blend

  // Switching tracks without a locked blend
  whipBpm: 0.06,
  whipEnergy: 25,
  whipOne: 6,
  whipBoth: 9,
  cutGapSec: 4, // silence longer than this resets the comparison
  phraseCutTol: 0.6, // beats from a 16-beat boundary that still counts as "on the phrase"
  phraseCutGain: 2,
  sloppyCut: 2,

  // Track pick, judged when a track takes over the room
  pickStepMin: 4,
  pickStepMax: 25,
  pickBuild: 4,
  pickHoldFrom: 70,
  pickHoldSlack: 12,
  pickHold: 2,
  pickTooHot: 40,
  pickTooHotHit: 2,
  pickKiller: 30,
  pickKillerHit: 5,
  moodBpm: 0.06,
  pickMood: 3,

  // Drop: drop() starts a build, drop() again releases it
  dropMinBuild: 4,
  dropMaxBuild: 34,
  dropTol: 0.5, // beats from the phrase boundary
  dropGain16: 7,
  dropGain32: 10,
  dropMiss: 4,
  dropCooldown: 16,
  postDropBeats: 8, // a cut this soon after a landed drop is "prepared"

  // Requests
  requestFirstMin: 12,
  requestFirstSpan: 10,
  requestGapMin: 22,
  requestGapSpan: 18,
  requestWindow: 45,
  requestHoldBeats: 4,
  requestGain: 8,
  requestMiss: 3,

  syncCooldown: 20,
  nudgeMax: 0.25,
  tickEverySec: 10,

  // Noise the house owner hears
  noiseLimitEveningDb: 96,
  noiseLimitLateDb: 85, // after midnight (matches director LOUD_DB)
  midnightClockMinutes: 360, // minutes since 6 pm
  heatPerDbSec: 0.004,
  heatCool: 0.01,

  score: Object.freeze({
    clean: 100,
    tight: 50,
    drop16: 150,
    drop32: 200,
    request: 150,
    phraseCut: 40,
    trainwreck: 60,
    deadAir: 30,
    whiplash: 30,
    dropMiss: 20,
    perSecAtFull: 4,
  }),
});

const T = DJ_TUNING;

/** Moment kinds the host is told about; anything else stays inside the booth as a note. */
export const MOMENT_KINDS = Object.freeze([
  'clean_mix',
  'trainwreck',
  'drop_landed',
  'drop_missed',
  'request_played',
  'request_ignored',
  'dead_air',
]);

// ─────────────────────────────────────────────────────────────────────────────
// 3. Pure helpers
// ─────────────────────────────────────────────────────────────────────────────

const DECK_IDS = Object.freeze(['A', 'B']);
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const num = (v, fallback) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const round1 = (v) => Math.round(v * 10) / 10;
const round2 = (v) => Math.round(v * 100) / 100;
const frac = (v) => v - Math.floor(v);

/** Small seeded PRNG. Returns a function giving floats in [0, 1). */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashString(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Wraps a beat difference into [-0.5, 0.5). */
export function wrapPhase(beats) {
  const w = beats - Math.round(beats);
  return w >= 0.5 ? w - 1 : w;
}

/** Equal-power crossfader gain for a deck. x = -1 is all A, +1 is all B. */
export function crossfadeGain(deck, x) {
  const a = ((clamp(x, -1, 1) + 1) * Math.PI) / 4;
  const g = deck === 'A' ? Math.cos(a) : Math.sin(a);
  return g < 1e-9 ? 0 : g;
}

/** Distance in beats to the nearest 16-beat phrase boundary. */
function phraseError(beatPos) {
  return Math.abs(beatPos - Math.round(beatPos / 16) * 16);
}

// What the room wants at each time of night: [minutes since 6 pm, BPM].
const CLOCK_BPM = [
  [0, 100],
  [120, 106],
  [240, 116],
  [330, 124],
  [420, 128],
  [510, 114],
  [600, 100],
];

function clockBpm(minutes) {
  if (minutes <= CLOCK_BPM[0][0]) return CLOCK_BPM[0][1];
  for (let i = 1; i < CLOCK_BPM.length; i++) {
    const [x1, y1] = CLOCK_BPM[i];
    if (minutes <= x1) {
      const [x0, y0] = CLOCK_BPM[i - 1];
      return y0 + ((y1 - y0) * (minutes - x0)) / (x1 - x0);
    }
  }
  return CLOCK_BPM[CLOCK_BPM.length - 1][1];
}

function moodFor(energy) {
  if (energy < 15) return 'dead';
  if (energy < 35) return 'restless';
  if (energy < 55) return 'warming up';
  if (energy < 75) return 'into it';
  if (energy < 90) return 'going off';
  return 'peaking';
}

function normaliseDeck(deck) {
  if (deck === 'A' || deck === 'a' || deck === 0 || deck === 'left') return 'A';
  if (deck === 'B' || deck === 'b' || deck === 1 || deck === 'right') return 'B';
  throw new RangeError(`dj-booth: unknown deck "${String(deck)}"`);
}

const otherDeck = (id) => (id === 'A' ? 'B' : 'A');

// ─────────────────────────────────────────────────────────────────────────────
// 4. The model
// ─────────────────────────────────────────────────────────────────────────────

/**
 * @param {{ seed?: number, crate?: Array, clockMinutes?: number, partyEnergy?: number,
 *           crowdSize?: number, cast?: Array<{id:any,name:string}>, onEvent?: Function }} [opts]
 */
export function createDjModel(opts = {}) {
  const crate = (Array.isArray(opts.crate) && opts.crate.length ? opts.crate : CRATE).map((t) => ({ ...t }));
  const byId = new Map(crate.map((t) => [t.id, t]));
  const genres = [...new Set(crate.map((t) => t.genre))];
  const cast = (Array.isArray(opts.cast) ? opts.cast : [])
    .filter((c) => c && c.id != null)
    .map((c) => ({ id: c.id, name: String(c.name ?? c.id) }));
  const onEvent = typeof opts.onEvent === 'function' ? opts.onEvent : null;
  const seed = num(opts.seed, 1) >>> 0;
  const queue = [];

  const newDeck = () => ({
    trackId: null,
    playing: false,
    tempoPct: 0,
    volume: 0.85,
    lowKill: false,
    beatPos: 0,
    bpmEffective: 0,
  });

  const newBlend = () => ({
    active: false,
    from: null,
    totalBeats: 0,
    matchedBeats: 0,
    clashRun: 0,
    nextWreckAt: T.clashBeats,
    wrecked: false,
    muddyRun: 0,
    muddyNoted: false,
    phaseErrSum: 0,
  });

  /** Everything here is plain data: JSON.stringify(model.state) round-trips. */
  const state = {
    seed,
    time: 0,
    playSec: 0,
    started: false,
    clockMinutes: num(opts.clockMinutes, 300),
    decks: { A: newDeck(), B: newDeck() },
    crossfader: -1,
    crowd: {
      energy: clamp(num(opts.partyEnergy, 50), 0, 100),
      desiredBpm: 0,
      mood: '',
      size: Math.max(1, Math.round(num(opts.crowdSize, 24))),
    },
    score: 0,
    counters: {
      cleanMixes: 0,
      trainwrecks: 0,
      drops: 0,
      requestsPlayed: 0,
      deadAirSec: 0,
      dropsMissed: 0,
      requestsIgnored: 0,
      whiplashes: 0,
      phraseCuts: 0,
      sloppyCuts: 0,
      muddySec: 0,
      staleSec: 0,
    },
    noiseDb: 0,
    noiseLimitDb: T.noiseLimitEveningDb,
    houseHeat: 0,
    request: null,
    liveDeck: null,
    levels: { A: 0, B: 0 },
    master: 0,
    stale: 0,
    mix: { both: false, matched: false, clashing: false, bpmDiffPct: 0, phase: 0, matchedBeats: 0 },
    drop: { phase: 'idle', buildBeats: 0, cooldown: 0, beatsToPhrase: 0, lastResult: null, results: 0 },
    sync: { cooldown: 0, assisted: false },
    wear: {},
    lastMoment: null,
    blend: newBlend(),
    internal: {
      rng: seed,
      sole: null,
      soleTrackId: null,
      heard: { A: null, B: null },
      deadAirRun: 0,
      deadAirFlag: false,
      nextRequestIn: 0,
      requestSeq: 0,
      lastTickAt: 0,
      scoreFrac: 0,
      postDropBeats: 0,
      lastSwapAt: -1,
      staleNoted: false,
      quietNoted: false,
      heatNoted: false,
    },
  };

  const I = state.internal;

  function rand() {
    I.rng = (I.rng + 0x6d2b79f5) >>> 0;
    let t = I.rng;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  I.nextRequestIn = T.requestFirstMin + rand() * T.requestFirstSpan;

  const trackOf = (deck) => (deck.trackId ? byId.get(deck.trackId) || null : null);

  function emit(evt) {
    queue.push(evt);
    if (queue.length > 256) queue.shift();
    if (onEvent) {
      try {
        onEvent(evt);
      } catch {
        /* a listener must never break the clock */
      }
    }
  }

  /** Applies an energy change with the soft cap on gains. Returns what was actually applied. */
  function addEnergy(delta) {
    const e = state.crowd.energy;
    let d = delta;
    if (d > 0 && e > T.softCapFrom) {
      d *= 1 - ((1 - T.softCapMin) * (e - T.softCapFrom)) / (100 - T.softCapFrom);
    }
    const next = clamp(e + d, 0, 100);
    state.crowd.energy = next;
    return next - e;
  }

  function addScore(points) {
    state.score = Math.max(0, Math.round(state.score + points));
  }

  function say(kind, delta, text, extra) {
    const evt = {
      type: MOMENT_KINDS.includes(kind) ? 'dj_moment' : 'dj_note',
      kind,
      energy: round1(state.crowd.energy),
      delta: round1(delta),
      text,
      t: round2(state.time),
      ...extra,
    };
    state.lastMoment = { kind, text, delta: evt.delta, t: evt.t };
    emit(evt);
  }

  function refreshBpm(deck) {
    const tr = trackOf(deck);
    deck.bpmEffective = tr ? tr.bpm * (1 + deck.tempoPct / 100) : 0;
  }

  function levelOf(id) {
    const d = state.decks[id];
    if (!d.playing || !d.trackId) return 0;
    return d.volume * crossfadeGain(id, state.crossfader);
  }

  function phaseOffsetBeats() {
    const { A, B } = state.decks;
    if (!A.trackId || !B.trackId) return 0;
    return wrapPhase(frac(A.beatPos) - frac(B.beatPos));
  }

  function refreshCrowdRead() {
    const c = state.crowd;
    c.desiredBpm = round1(clamp(clockBpm(state.clockMinutes) + (c.energy - 50) * 0.12, 86, 134));
    c.mood = moodFor(c.energy);
    state.noiseLimitDb = state.clockMinutes >= T.midnightClockMinutes ? T.noiseLimitLateDb : T.noiseLimitEveningDb;
  }

  // ── Controls ──────────────────────────────────────────────────────────────

  function load(deckArg, trackId) {
    const id = normaliseDeck(deckArg);
    const deck = state.decks[id];
    if (!byId.has(trackId)) return false;
    if (deck.playing && levelOf(id) > T.audibleLevel) return false; // never yank the track the room is hearing
    deck.trackId = trackId;
    deck.playing = false;
    deck.beatPos = 0;
    deck.tempoPct = 0;
    refreshBpm(deck);
    return true;
  }

  function play(deckArg) {
    const deck = state.decks[normaliseDeck(deckArg)];
    if (!deck.trackId) return false;
    deck.playing = true;
    return true;
  }

  function pause(deckArg) {
    const deck = state.decks[normaliseDeck(deckArg)];
    deck.playing = false;
    return true;
  }

  /** Back to the first beat, stopped and ready to be started on the one. */
  function cue(deckArg) {
    const deck = state.decks[normaliseDeck(deckArg)];
    deck.playing = false;
    deck.beatPos = 0;
    return true;
  }

  function setTempo(deckArg, pct) {
    const deck = state.decks[normaliseDeck(deckArg)];
    deck.tempoPct = clamp(num(pct, 0), -T.tempoRangePct, T.tempoRangePct);
    refreshBpm(deck);
    return deck.tempoPct;
  }

  /** Small phase push, in beats (clamped to a quarter beat either way). */
  function nudge(deckArg, beats) {
    const deck = state.decks[normaliseDeck(deckArg)];
    if (!deck.trackId) return false;
    let next = deck.beatPos + clamp(num(beats, 0), -T.nudgeMax, T.nudgeMax);
    if (next < 0) next += 1; // same phase, never before the first beat
    deck.beatPos = next;
    return true;
  }

  /** Helper button: copies the other deck's tempo and beat phase. Has a cooldown. */
  function sync(deckArg) {
    const id = normaliseDeck(deckArg);
    const deck = state.decks[id];
    const other = state.decks[otherDeck(id)];
    const tr = trackOf(deck);
    if (!tr || !other.trackId || state.sync.cooldown > 0) return false;
    const pct = (other.bpmEffective / tr.bpm - 1) * 100;
    if (Math.abs(pct) > T.tempoRangePct + 1e-9) return false; // out of this deck's range
    deck.tempoPct = clamp(pct, -T.tempoRangePct, T.tempoRangePct);
    refreshBpm(deck);
    let next = deck.beatPos + wrapPhase(frac(other.beatPos) - frac(deck.beatPos));
    if (next < 0) next += 1;
    deck.beatPos = next;
    state.sync.cooldown = T.syncCooldown;
    state.sync.assisted = true;
    return true;
  }

  function setCrossfader(x) {
    state.crossfader = clamp(num(x, 0), -1, 1);
    return state.crossfader;
  }

  function setVolume(deckArg, v) {
    const deck = state.decks[normaliseDeck(deckArg)];
    deck.volume = clamp(num(v, 0), 0, 1);
    return deck.volume;
  }

  function setLowKill(deckArg, on) {
    const deck = state.decks[normaliseDeck(deckArg)];
    deck.lowKill = Boolean(on);
    return deck.lowKill;
  }

  // ── Drop ──────────────────────────────────────────────────────────────────

  function finishDrop(result) {
    const D = state.drop;
    D.phase = 'idle';
    D.buildBeats = 0;
    D.cooldown = T.dropCooldown;
    D.lastResult = result;
    D.results += 1;
  }

  function missDrop(text) {
    finishDrop('missed');
    state.counters.dropsMissed += 1;
    addScore(-T.score.dropMiss);
    say('drop_missed', addEnergy(-T.dropMiss), text);
    return 'missed';
  }

  /**
   * First call starts a build. Second call releases it: within dropTol beats of a 16-beat
   * phrase boundary on the live deck (after at least dropMinBuild beats of build) it lands.
   * Returns 'build' | 'landed' | 'missed' | 'cooldown' | 'no_music'.
   */
  function drop() {
    const D = state.drop;
    const live = state.liveDeck ? state.decks[state.liveDeck] : null;
    if (D.phase !== 'build') {
      if (D.cooldown > 0) return 'cooldown';
      if (!live) return 'no_music';
      D.phase = 'build';
      D.buildBeats = 0;
      say('build', 0, 'Build started: let it go on a phrase marker');
      return 'build';
    }
    if (!live) return missDrop('The build fizzled into silence');
    const boundary = Math.round(live.beatPos / 16);
    const err = live.beatPos - boundary * 16;
    if (D.buildBeats < T.dropMinBuild) return missDrop('No build-up: the drop fell flat');
    if (boundary < 1 || Math.abs(err) > T.dropTol) {
      return missDrop(`Drop missed the phrase by ${Math.abs(err).toFixed(1)} beats`);
    }
    const big = boundary % 2 === 0;
    finishDrop('landed');
    state.counters.drops += 1;
    I.postDropBeats = T.postDropBeats;
    addScore(big ? T.score.drop32 : T.score.drop16);
    say('drop_landed', addEnergy(big ? T.dropGain32 : T.dropGain16), `Drop landed on the ${big ? 32 : 16}`);
    return 'landed';
  }

  // ── Transitions and picks ─────────────────────────────────────────────────

  /** `credit` (0..1) scales the praise; the complaints always land in full. */
  function judgePick(tr, bpm, energyBefore, wearBefore, credit) {
    const c = state.crowd;
    const d = tr.energy - energyBefore;
    const good = [];
    const bad = [];
    let delta = 0;
    if (wearBefore > T.repeatWearSec) {
      delta -= T.repeatPenalty;
      bad.push('they just heard it');
    }
    if (credit > 0 && d >= T.pickStepMin && d <= T.pickStepMax) {
      delta += T.pickBuild * credit;
      good.push('a step up');
    } else if (credit > 0 && energyBefore >= T.pickHoldFrom && d >= -T.pickHoldSlack) {
      delta += T.pickHold * credit;
      good.push('keeps the floor');
    } else if (d > T.pickTooHot) {
      delta -= T.pickTooHotHit;
      bad.push('too much too soon');
    } else if (d < -T.pickKiller) {
      delta -= T.pickKillerHit;
      bad.push('way under the room');
    }
    if (credit > 0 && c.desiredBpm > 0 && Math.abs(bpm - c.desiredBpm) / c.desiredBpm <= T.moodBpm) {
      delta += T.pickMood * credit;
      good.push('right tempo for the hour');
    }
    if (!good.length && !bad.length) return;
    const text = bad.length
      ? `Rough pick: ${bad.concat(good).join(', ')}`
      : `Good pick: ${good.join(', ')}`;
    say(delta >= 0 ? 'pick_good' : 'pick_bad', addEnergy(delta), text);
  }

  /** A different track now owns the room. `old` is what was heard before, `blend` how we got here. */
  function completeTransition(old, toId, blend) {
    const deck = state.decks[toId];
    const tr = trackOf(deck);
    if (!tr) return;
    const before = state.crowd.energy;
    const wearBefore = state.wear[tr.id] || 0;
    // How much this swap can earn: nothing right after the previous one, everything after a while.
    const air =
      old && I.lastSwapAt >= 0
        ? clamp((state.time - I.lastSwapAt - T.minAirSec) / (T.fullAirSec - T.minAirSec), 0, 1)
        : 1;
    let credit = blend && blend.wrecked ? 0 : air; // nobody praises the pick after a wreck or a whiplash
    const clean =
      blend &&
      !blend.wrecked &&
      blend.matchedBeats >= T.cleanMinBeats &&
      blend.matchedBeats >= T.cleanShare * blend.totalBeats;

    if (clean) {
      const tight = blend.phaseErrSum / blend.matchedBeats <= T.tightPhase;
      state.counters.cleanMixes += 1;
      addScore((T.score.clean + (tight ? T.score.tight : 0)) * (state.sync.assisted ? 0.5 : 1) * air);
      const gain = blend.matchedBeats >= T.cleanFullBeats ? T.cleanFullGain : T.cleanGain;
      say('clean_mix', addEnergy(gain * air), air < 0.5 ? `Clean mix into ${tr.title}, but rushed` : `Clean mix into ${tr.title}`);
    } else if (!(blend && blend.wrecked) && old) {
      // A cut. Fine if it was set up, whiplash if it was a big unprepared jump.
      const bpmJump = old.bpm > 0 ? Math.abs(deck.bpmEffective - old.bpm) / old.bpm : 0;
      const energyJump = Math.abs(tr.energy - old.energy);
      const prepared = I.postDropBeats > 0 || (old.beatPos > 1 && phraseError(old.beatPos) <= T.phraseCutTol);
      const jumps = (bpmJump > T.whipBpm ? 1 : 0) + (energyJump > T.whipEnergy ? 1 : 0);
      if (jumps && !prepared) {
        state.counters.whiplashes += 1;
        addScore(-T.score.whiplash);
        const what =
          bpmJump > T.whipBpm
            ? `${Math.round(old.bpm)} to ${Math.round(deck.bpmEffective)} BPM`
            : `energy ${old.energy} to ${tr.energy}`;
        say('whiplash', addEnergy(jumps === 2 ? -T.whipBoth : -T.whipOne), `Whiplash: ${what} with no setup`);
        credit = 0;
      } else if (prepared) {
        state.counters.phraseCuts += 1;
        addScore(T.score.phraseCut * air);
        say('phrase_cut', addEnergy(T.phraseCutGain * air), 'Sharp cut, right on the phrase');
      } else {
        state.counters.sloppyCuts += 1;
        say('cut', addEnergy(-T.sloppyCut), 'Clunky cut: no blend and off the phrase');
      }
    }
    judgePick(tr, deck.bpmEffective, before, wearBefore, credit);
    state.sync.assisted = false;
    I.lastSwapAt = state.time;
  }

  function trainwreck() {
    state.counters.trainwrecks += 1;
    addScore(-T.score.trainwreck);
    say('trainwreck', addEnergy(-T.trainwreckHit), 'Trainwreck: the two beats are fighting');
  }

  function updateBlend(h, dBeats, lv) {
    const b = state.blend;
    const m = state.mix;
    b.totalBeats += dBeats;
    if (m.matched) {
      b.matchedBeats += dBeats;
      b.phaseErrSum += Math.abs(m.phase) * dBeats;
      b.clashRun = Math.max(0, b.clashRun - dBeats * 0.5);
      if (b.clashRun === 0) b.nextWreckAt = T.clashBeats;
    } else if (m.clashing) {
      b.clashRun += dBeats;
      if (b.clashRun >= b.nextWreckAt) {
        b.wrecked = true;
        b.nextWreckAt += T.clashRepeatBeats;
        trainwreck();
      }
      if (b.wrecked) addEnergy(-T.trainwreckDrain * h);
    }
    // Muddy bass: both decks' lows up together for too long.
    const { A, B } = state.decks;
    if (!A.lowKill && !B.lowKill && !m.clashing && state.drop.phase !== 'build') {
      b.muddyRun += dBeats;
      if (b.muddyRun > T.muddyGraceBeats) {
        state.counters.muddySec += h;
        addEnergy(-T.muddyDrain * Math.min(1, Math.min(lv.A, lv.B) / Math.SQRT1_2) * h);
        if (!b.muddyNoted) {
          b.muddyNoted = true;
          say('muddy', 0, "Muddy bass: kill one deck's lows while they overlap");
        }
      }
    } else {
      b.muddyRun = 0;
    }
    m.matchedBeats = b.matchedBeats;
  }

  // ── Requests ──────────────────────────────────────────────────────────────

  function spawnRequest(liveTrack) {
    const options = genres.filter((g) => g !== liveTrack.genre);
    if (!options.length) return;
    const genre = options[Math.floor(rand() * options.length)];
    const who = cast.length ? cast[Math.floor(rand() * cast.length)] : { id: null, name: 'Someone' };
    I.requestSeq += 1;
    state.request = {
      id: I.requestSeq,
      by: who.id,
      name: who.name,
      genre,
      text: `${who.name} wants ${genreAsk(genre)}`,
      window: T.requestWindow,
      timeLeft: T.requestWindow,
      heldBeats: 0,
    };
    say('request', 0, state.request.text, who.id != null ? { requestBy: who.id } : undefined);
  }

  function closeRequest(played) {
    const r = state.request;
    state.request = null;
    I.nextRequestIn = T.requestGapMin + rand() * T.requestGapSpan;
    const extra = r.by != null ? { requestBy: r.by } : undefined;
    if (played) {
      state.counters.requestsPlayed += 1;
      addScore(T.score.request);
      say('request_played', addEnergy(T.requestGain), `${r.name} got ${genreAsk(r.genre)}`, extra);
    } else {
      state.counters.requestsIgnored += 1;
      say('request_ignored', addEnergy(-T.requestMiss), `${r.name} gave up on ${genreAsk(r.genre)}`, extra);
    }
  }

  // ── One fixed sub-step ────────────────────────────────────────────────────

  function tick(h) {
    const s = state;
    const c = s.crowd;
    s.time += h;
    s.clockMinutes += h / 60;

    for (const id of DECK_IDS) {
      const d = s.decks[id];
      if (d.playing && d.trackId) d.beatPos += (h * d.bpmEffective) / 60;
    }

    const lv = { A: levelOf('A'), B: levelOf('B') };
    s.levels.A = lv.A;
    s.levels.B = lv.B;
    const audA = lv.A > T.audibleLevel;
    const audB = lv.B > T.audibleLevel;
    const both = audA && audB;
    const any = audA || audB;
    if (any) s.started = true;
    if (s.decks.A.playing || s.decks.B.playing) s.playSec += h;

    // Which deck does the room mostly hear?
    let live = s.liveDeck;
    if (!any) live = null;
    else if (!both) live = audA ? 'A' : 'B';
    else if (!live) live = lv.A >= lv.B ? 'A' : 'B';
    else if (lv[otherDeck(live)] > lv[live] + T.dominantHysteresis) live = otherDeck(live);
    s.liveDeck = live;
    const liveDeck = live ? s.decks[live] : null;
    const liveTrack = liveDeck ? trackOf(liveDeck) : null;
    const dBeats = liveDeck ? (h * liveDeck.bpmEffective) / 60 : 0;

    // Mix read-out (also shown by the phase meter).
    const { A, B } = s.decks;
    const m = s.mix;
    const bpmMax = Math.max(A.bpmEffective, B.bpmEffective);
    const bpmDiff = A.trackId && B.trackId && bpmMax > 0 ? Math.abs(A.bpmEffective - B.bpmEffective) / bpmMax : 0;
    m.phase = phaseOffsetBeats();
    m.bpmDiffPct = bpmDiff * 100;
    m.both = both;
    m.matched = both && bpmDiff <= T.matchBpm && Math.abs(m.phase) <= T.matchPhase;
    m.clashing = both && (bpmDiff > T.clashBpm || Math.abs(m.phase) > T.clashPhase);

    if (!any) {
      if (s.blend.active) s.blend = newBlend();
      m.matchedBeats = 0;
      if (s.started) {
        I.deadAirRun += h;
        s.counters.deadAirSec += h;
        if (I.deadAirRun > T.deadAirGrace) addEnergy(-T.deadAirDrain * h);
        if (!I.deadAirFlag && I.deadAirRun >= T.deadAirMomentSec) {
          I.deadAirFlag = true;
          addScore(-T.score.deadAir);
          say('dead_air', addEnergy(-T.deadAirHit), 'Dead air: the room goes quiet');
        }
      }
    } else {
      I.deadAirRun = 0;
      I.deadAirFlag = false;
      if (both) {
        if (!s.blend.active) {
          s.blend = newBlend();
          s.blend.active = true;
          s.blend.from = I.sole || live;
        }
        updateBlend(h, dBeats, lv);
      } else {
        m.matchedBeats = 0;
        if (s.blend.active) {
          const done = s.blend;
          s.blend = newBlend();
          if (live !== done.from) completeTransition(I.heard[done.from], live, done);
        } else if (I.sole !== live || I.soleTrackId !== liveDeck.trackId) {
          const old = I.sole ? I.heard[I.sole] : null;
          const recent = old && s.time - old.time <= T.cutGapSec && old.trackId !== liveDeck.trackId;
          if (recent) completeTransition(old, live, null);
          else if (!old || old.trackId !== liveDeck.trackId) completeTransition(null, live, null);
        }
        I.sole = live;
        I.soleTrackId = liveDeck.trackId;
      }
      for (const id of DECK_IDS) {
        const d = s.decks[id];
        const tr = trackOf(d);
        if (lv[id] > T.audibleLevel && tr) {
          I.heard[id] = { trackId: tr.id, bpm: d.bpmEffective, energy: tr.energy, beatPos: d.beatPos, time: s.time };
        }
      }
    }

    // Wear: the track the room hears gets older, the others rest.
    for (const key of Object.keys(s.wear)) {
      if (!liveTrack || key !== liveTrack.id) {
        const w = s.wear[key] - T.wearRecover * h;
        if (w <= 0) delete s.wear[key];
        else s.wear[key] = w;
      }
    }
    s.master = Math.min(1.25, Math.hypot(lv.A, lv.B));
    s.stale = 0;

    if (liveTrack) {
      const wear = Math.min(T.wearCap, (s.wear[liveTrack.id] || 0) + h);
      s.wear[liveTrack.id] = wear;
      const stale = clamp((wear - T.staleStartSec) / (T.staleFullSec - T.staleStartSec), 0, 1);
      s.stale = stale;
      if (stale > 0) {
        s.counters.staleSec += h;
        addEnergy(-T.staleDrain * stale * h);
        if (!I.staleNoted) {
          I.staleNoted = true;
          say('stale', 0, `${liveTrack.title} is going stale: mix in something new`);
        }
      } else {
        I.staleNoted = false;
        if (!m.clashing) {
          const fresh = clamp(1 - (wear - T.pullFreshSec) / (T.staleStartSec - T.pullFreshSec), 0, 1);
          const gap = liveTrack.energy - c.energy;
          if (gap > 0) addEnergy(Math.min(T.pullUpMax, gap * T.pullUp) * fresh * h);
          else if (gap < -T.pullDownSlack) addEnergy(-Math.min(T.pullDownMax, (-gap - T.pullDownSlack) * T.pullDown) * h);
        }
      }
      addEnergy(-(T.decayBase + T.decayHigh * (c.energy / 100) ** 2) * h);
      if (s.master < T.quietLevel) {
        addEnergy(-T.quietDrain * h);
        if (!I.quietNoted) {
          I.quietNoted = true;
          say('too_quiet', 0, 'Too quiet to dance to: bring the volume up');
        }
      } else {
        I.quietNoted = false;
      }
      if (!m.clashing) {
        I.scoreFrac += (c.energy / 100) * T.score.perSecAtFull * h;
        if (I.scoreFrac >= 1) {
          const whole = Math.floor(I.scoreFrac);
          I.scoreFrac -= whole;
          addScore(whole);
        }
      }
    }

    // Drop build bookkeeping.
    const D = s.drop;
    if (D.cooldown > 0) D.cooldown = Math.max(0, D.cooldown - h);
    if (I.postDropBeats > 0) I.postDropBeats = Math.max(0, I.postDropBeats - dBeats);
    D.beatsToPhrase = liveDeck ? 16 - (liveDeck.beatPos % 16) : 0;
    if (D.phase === 'build') {
      D.buildBeats += dBeats;
      if (!liveDeck) missDrop('The build fizzled into silence');
      else if (D.buildBeats > T.dropMaxBuild) missDrop('The build dragged on and fizzled');
    }

    if (s.sync.cooldown > 0) s.sync.cooldown = Math.max(0, s.sync.cooldown - h);

    // Requests.
    if (s.request) {
      const r = s.request;
      r.timeLeft -= h;
      if (liveTrack && !both && liveTrack.genre === r.genre) r.heldBeats += dBeats;
      else r.heldBeats = 0;
      if (r.heldBeats >= T.requestHoldBeats) closeRequest(true);
      else if (r.timeLeft <= 0) closeRequest(false);
    } else if (s.started && liveTrack) {
      I.nextRequestIn -= h;
      if (I.nextRequestIn <= 0) spawnRequest(liveTrack);
    }

    // Noise: rises with master level and with low end.
    const lowEnd = ((A.lowKill ? 0 : lv.A) + (B.lowKill ? 0 : lv.B)) * (D.phase === 'build' ? 0.25 : 1);
    const crowdDb = 50 + 9 * Math.log10(c.size) + c.energy * 0.06;
    const musicDb = s.master > 0.01 ? 66 + 22 * Math.min(1.2, s.master) + 6 * Math.min(1.5, lowEnd) : 0;
    const targetDb = 10 * Math.log10(10 ** (crowdDb / 10) + 10 ** (musicDb / 10));
    s.noiseDb = s.noiseDb === 0 ? targetDb : s.noiseDb + (targetDb - s.noiseDb) * Math.min(1, h / 0.4);

    refreshCrowdRead();
    const over = s.noiseDb - s.noiseLimitDb;
    s.houseHeat = clamp(s.houseHeat + (over > 0 ? over * T.heatPerDbSec : -T.heatCool) * h, 0, 1);
    if (s.houseHeat >= 1 && !I.heatNoted) {
      I.heatNoted = true;
      say('house_heat', 0, 'House heat maxed: that bass is carrying through the walls');
    } else if (s.houseHeat < 0.6) {
      I.heatNoted = false;
    }

    if (s.playSec - I.lastTickAt >= T.tickEverySec) {
      I.lastTickAt += T.tickEverySec;
      emit({
        type: 'dj_set_tick',
        energy: Math.round(c.energy),
        bpm: liveDeck ? round1(liveDeck.bpmEffective) : 0,
        noiseDb: round1(s.noiseDb),
        cleanMixes: s.counters.cleanMixes,
        trainwrecks: s.counters.trainwrecks,
        drops: s.counters.drops,
        requestsPlayed: s.counters.requestsPlayed,
        minutes: round2(s.playSec / 60),
        clockMinutes: round1(s.clockMinutes),
      });
    }
  }

  const MAX_SUBSTEP = 0.025;

  /** Advances the whole booth by dt seconds (sub-stepped so long frames stay stable). */
  function step(dtSeconds) {
    let left = num(dtSeconds, 0);
    if (left <= 0) return;
    let guard = 0;
    while (left > 1e-9 && guard++ < 100000) {
      const h = Math.min(MAX_SUBSTEP, left);
      tick(h);
      left -= h;
    }
  }

  refreshCrowdRead();
  {
    const c = state.crowd;
    state.noiseDb = 50 + 9 * Math.log10(c.size) + c.energy * 0.06;
  }

  return {
    state,
    crate,
    tuning: T,
    track: (id) => byId.get(id) || null,
    load,
    play,
    pause,
    cue,
    setTempo,
    nudge,
    sync,
    setCrossfader,
    setVolume,
    setLowKill,
    drop,
    step,
    phaseOffsetBeats,
    /** Deep copy of the state, safe to keep or send elsewhere. */
    snapshot: () => JSON.parse(JSON.stringify(state)),
    /** Events and notes produced since the last call. */
    drainEvents: () => queue.splice(0, queue.length),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 5. Pattern generator (pure): crate entry -> 4 bars of sixteenth-note steps
// ─────────────────────────────────────────────────────────────────────────────

const NOTE_INDEX = { C: 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, F: 5, 'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11 };
const SCALE_MINOR = [0, 2, 3, 5, 7, 8, 10];
const SCALE_MAJOR = [0, 2, 4, 5, 7, 9, 11];
const PROGS_MINOR = [
  [0, 5, 2, 6],
  [0, 0, 5, 6],
  [0, 3, 5, 4],
  [0, 6, 5, 6],
];
const PROGS_MAJOR = [
  [0, 4, 5, 3],
  [0, 3, 0, 4],
  [0, 5, 3, 4],
];

export function parseKey(key) {
  const m = /^([A-G](?:#|b)?)(m?)$/.exec(String(key || 'Am'));
  if (!m) return { pitchClass: 9, minor: true };
  return { pitchClass: NOTE_INDEX[m[1]], minor: m[2] === 'm' };
}

/** Which drum feel a track gets. */
export function styleOf(t) {
  if (t.genre === 'house' || t.genre === 'edm' || t.genre === 'reggaeton') return t.genre;
  if (t.genre === 'hiphop') return t.bpm >= 120 ? 'trap' : 'boombap';
  return 'pop';
}

const patternCache = new Map();

/**
 * @returns {{ style:string, steps:number, swing:number, kick:number[], snare:number[], hat:number[],
 *   ohat:number[], roll:number[], bass:Array, lead:Array, snareType:string, bassType:string, leadType:string }}
 */
export function buildPattern(t) {
  const cacheKey = `${t.id}|${t.bpm}|${t.genre}|${t.key}`;
  const hit = patternCache.get(cacheKey);
  if (hit) return hit;

  const style = styleOf(t);
  const { pitchClass, minor } = parseKey(t.key);
  const scale = minor ? SCALE_MINOR : SCALE_MAJOR;
  const rnd = mulberry32(hashString(cacheKey));
  const progs = minor ? PROGS_MINOR : PROGS_MAJOR;
  const prog = progs[Math.floor(rnd() * progs.length)];
  let bassRoot = 36 + pitchClass;
  if (bassRoot > 43) bassRoot -= 12;
  let chordRoot = 60 + pitchClass;
  if (chordRoot > 66) chordRoot -= 12;
  const deg = (d, base) => base + scale[((d % 7) + 7) % 7] + 12 * Math.floor(d / 7);

  const STEPS = 64;
  const P = {
    style,
    steps: STEPS,
    swing: 0,
    kick: new Array(STEPS).fill(0),
    snare: new Array(STEPS).fill(0),
    hat: new Array(STEPS).fill(0),
    ohat: new Array(STEPS).fill(0),
    roll: new Array(STEPS).fill(0),
    bass: new Array(STEPS).fill(null),
    lead: new Array(STEPS).fill(null),
    snareType: 'clap',
    bassType: 'saw',
    leadType: 'stab',
  };

  // A little per-track melody for the styles that use single-note leads.
  const motifSteps = style === 'trap' ? [0, 3, 6, 8, 11, 14] : [0, 2, 3, 6, 8, 10, 11, 14];
  const motif = motifSteps
    .filter((s, i) => i === 0 || rnd() < 0.72)
    .map((s) => ({ step: s, degree: [0, 2, 4, 7, 4, 2, 1][Math.floor(rnd() * 7)] }));

  for (let bar = 0; bar < 4; bar++) {
    const o = bar * 16;
    const cd = prog[bar];
    let root = deg(cd, bassRoot);
    if (root > 43) root -= 12; // keep the bass line down low
    const triad = [deg(cd, chordRoot), deg(cd + 2, chordRoot), deg(cd + 4, chordRoot)];
    const even = bar % 2 === 1;
    const last = bar === 3;
    const put = (arr, steps, v) => steps.forEach((s) => (arr[o + s] = v));

    if (style === 'house') {
      put(P.kick, [0, 4, 8, 12], 1);
      put(P.snare, [4, 12], 0.9);
      put(P.hat, [1, 3, 5, 7, 9, 11, 13, 15], 0.22);
      put(P.ohat, [2, 6, 10, 14], 0.5);
      [2, 6, 10, 14].forEach((s) => (P.bass[o + s] = { midi: root, len: 1.6, vel: 0.9 }));
      if (even) P.bass[o + 15] = { midi: root + 12, len: 0.8, vel: 0.7 };
      (even ? [3, 6, 10, 14] : [3, 6, 11]).forEach((s) => (P.lead[o + s] = { midis: triad, len: 1.2, vel: 0.5 }));
      if (last) put(P.snare, [14, 15], 0.6);
    } else if (style === 'edm') {
      P.leadType = 'pluck';
      put(P.kick, [0, 4, 8, 12], 1);
      put(P.snare, [4, 12], 0.9);
      put(P.hat, [1, 3, 5, 7, 9, 11, 13, 15], 0.18);
      put(P.ohat, [2, 6, 10, 14], 0.45);
      for (let s = 0; s < 16; s++) if (s % 4 !== 0) P.bass[o + s] = { midi: root, len: 0.8, vel: 0.75 };
      [0, 1, 2, 1, 0, 2, 1, 2].forEach((k, i) => {
        P.lead[o + i * 2] = { midis: [triad[k] + (k === 2 ? 12 : 0)], len: 0.9, vel: 0.45 };
      });
      if (last) {
        P.kick[o + 12] = 0;
        [12, 13, 14, 15].forEach((s, i) => (P.snare[o + s] = 0.5 + i * 0.1));
      }
    } else if (style === 'boombap') {
      P.swing = 0.16;
      P.snareType = 'snare';
      P.bassType = 'sub';
      P.leadType = 'keys';
      const kicks = even ? [0, 6, 10, 11] : [0, 7, 10];
      put(P.kick, kicks, 1);
      put(P.snare, [4, 12], 0.95);
      put(P.hat, [0, 2, 4, 6, 8, 10, 12, 14], 0.4);
      put(P.hat, [7, 15], 0.18);
      kicks.forEach((s) => (P.bass[o + s] = { midi: root, len: 2.6, vel: 0.9 }));
      P.lead[o] = { midis: triad, len: 5, vel: 0.4 };
      P.lead[o + 10] = { midis: [triad[1], triad[2], triad[0] + 12], len: 3, vel: 0.32 };
      if (last) P.roll[o + 14] = 2;
    } else if (style === 'trap') {
      P.snareType = 'clap';
      P.bassType = 'sub';
      P.leadType = 'bell';
      const kicks = even ? [0, 3, 10] : [0, 7, 11];
      put(P.kick, kicks, 1);
      put(P.snare, [8], 1); // halftime: the backbeat lands on beat three
      put(P.hat, [0, 2, 4, 6, 8, 10, 12, 14], 0.38);
      P.roll[o + 6] = even ? 2 : 0;
      P.roll[o + 14] = even || last ? 3 : 2;
      kicks.forEach((s) => (P.bass[o + s] = { midi: root, len: 4.5, vel: 0.95 }));
      motif.forEach((n) => (P.lead[o + n.step] = { midis: [deg(cd + n.degree, chordRoot + 12)], len: 1.5, vel: 0.4 }));
    } else if (style === 'reggaeton') {
      P.snareType = 'rim';
      P.leadType = 'pluck';
      put(P.kick, [0, 4, 8, 12], 1);
      put(P.snare, [3, 6, 11, 14], 0.85); // dembow
      put(P.hat, [2, 10], 0.25);
      [0, 3, 6, 8, 11, 14].forEach((s, i) => {
        P.bass[o + s] = { midi: i % 3 === 2 ? root + 7 : root, len: i % 3 === 2 ? 1.8 : 2.5, vel: 0.85 };
      });
      motif.forEach((n) => (P.lead[o + n.step] = { midis: [deg(cd + n.degree, chordRoot)], len: 0.9, vel: 0.42 }));
    } else {
      // pop / throwback
      P.snareType = 'snare';
      P.leadType = 'brass';
      const four = t.bpm >= 112;
      put(P.kick, four ? [0, 4, 8, 12] : even ? [0, 6, 8] : [0, 8, 10], 1);
      put(P.snare, [4, 12], 0.9);
      put(P.hat, [0, 2, 4, 6, 8, 10, 12], 0.35);
      if (even) P.ohat[o + 14] = 0.4;
      else P.hat[o + 14] = 0.35;
      [0, 0, 12, 0, 0, 12, 7, 12].forEach((up, i) => (P.bass[o + i * 2] = { midi: root + up, len: 1.4, vel: 0.7 }));
      (even ? [0, 3, 6, 10, 12] : [0, 3, 6]).forEach((s) => (P.lead[o + s] = { midis: triad, len: 2, vel: 0.42 }));
      if (last) put(P.snare, [13, 14, 15], 0.7);
    }
  }

  patternCache.set(cacheKey, P);
  return P;
}

// ─────────────────────────────────────────────────────────────────────────────
// 6. Audio follower (WebAudio, everything synthesised)
// ─────────────────────────────────────────────────────────────────────────────

const LOOKAHEAD_SEC = 0.16;
const midiToHz = (m) => 440 * 2 ** ((m - 69) / 12);

function renderDrumBuffers(ac) {
  const sr = ac.sampleRate;
  const rnd = mulberry32(0x5eed);
  const noise = () => rnd() * 2 - 1;
  const make = (dur, fill) => {
    const n = Math.max(1, Math.floor(sr * dur));
    const buf = ac.createBuffer(1, n, sr);
    fill(buf.getChannelData(0), n);
    return buf;
  };
  const sweep = (d, n, f0, f1, tau, decay, gain) => {
    let ph = 0;
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      ph += (2 * Math.PI * (f1 + (f0 - f1) * Math.exp(-t / tau))) / sr;
      d[i] += Math.sin(ph) * Math.exp(-t / decay) * gain;
    }
  };
  const hiss = (d, n, decay, gain) => {
    let p1 = 0;
    let p2 = 0;
    for (let i = 0; i < n; i++) {
      const x = noise();
      const y = x - p1; // two crude differentiators = bright noise
      p1 = x;
      const z = y - p2;
      p2 = y;
      d[i] += z * 0.5 * Math.exp(-i / sr / decay) * gain;
    }
  };
  return {
    kick: make(0.34, (d, n) => {
      sweep(d, n, 170, 48, 0.03, 0.11, 1);
      for (let i = 0; i < Math.min(n, sr * 0.004); i++) d[i] += noise() * 0.25 * (1 - i / (sr * 0.004));
    }),
    kick808: make(0.62, (d, n) => sweep(d, n, 140, 46, 0.025, 0.24, 1)),
    hat: make(0.06, (d, n) => hiss(d, n, 0.012, 0.9)),
    ohat: make(0.3, (d, n) => hiss(d, n, 0.08, 0.8)),
    clap: make(0.26, (d, n) => {
      const f = 2 * Math.sin((Math.PI * 1400) / sr);
      let low = 0;
      let band = 0;
      for (let i = 0; i < n; i++) {
        const t = i / sr;
        low += f * band;
        band += f * (noise() - low - 0.7 * band);
        const burst = t < 0.03 ? 0.6 + 0.4 * Math.abs(Math.sin(t * Math.PI * 100)) : 1;
        d[i] = band * burst * Math.exp(-Math.max(0, t - 0.02) / 0.06) * 0.9;
      }
    }),
    snare: make(0.24, (d, n) => {
      hiss(d, n, 0.055, 0.55);
      sweep(d, n, 240, 170, 0.02, 0.05, 0.7);
    }),
    rim: make(0.09, (d, n) => {
      sweep(d, n, 830, 820, 0.01, 0.014, 0.7);
      sweep(d, n, 1660, 1650, 0.01, 0.008, 0.35);
      hiss(d, n, 0.004, 0.5);
    }),
    noise: make(1, (d, n) => {
      for (let i = 0; i < n; i++) d[i] = noise() * 0.6;
    }),
  };
}

/**
 * Builds the audio graph. Returns null when WebAudio is missing or refuses to start;
 * the game carries on without sound in that case.
 */
export function createDjAudio(model, opts = {}) {
  const g = typeof globalThis !== 'undefined' ? globalThis : {};
  const external = opts.context || null; // e.g. an OfflineAudioContext for automated checks
  let ac = external;
  if (!ac) {
    const AC = g.AudioContext || g.webkitAudioContext;
    if (!AC) return null;
    try {
      ac = new AC({ latencyHint: 'interactive' });
    } catch {
      return null;
    }
  }

  const bufs = renderDrumBuffers(ac);
  const out = ac.createGain();
  const comp = ac.createDynamicsCompressor(); // master limiter so stacked decks never clip
  comp.threshold.value = -14;
  comp.knee.value = 8;
  comp.ratio.value = 16;
  comp.attack.value = 0.003;
  comp.release.value = 0.18;
  const buildFilter = ac.createBiquadFilter();
  buildFilter.type = 'highpass';
  buildFilter.frequency.value = 20;
  buildFilter.Q.value = 0.8;
  const sum = ac.createGain();
  sum.gain.value = 0.62;
  const fx = ac.createGain();
  fx.gain.value = 0.5;
  // Safety net after the compressor: linear up to 0.8, then eases toward 1.0 and never passes it.
  const clipIn = ac.createGain();
  clipIn.gain.value = 0.5; // the curve below covers inputs of -2..2
  const clip = ac.createWaveShaper();
  const curve = new Float32Array(1025);
  for (let i = 0; i < curve.length; i++) {
    const x = (i / (curve.length - 1)) * 4 - 2;
    const a = Math.abs(x);
    curve[i] = a <= 0.8 ? x : Math.sign(x) * (0.8 + 0.2 * Math.tanh((a - 0.8) / 0.2));
  }
  clip.curve = curve;
  sum.connect(buildFilter);
  buildFilter.connect(comp);
  fx.connect(comp);
  comp.connect(clipIn);
  clipIn.connect(clip);
  clip.connect(out);
  out.connect(ac.destination);

  const decks = {};
  for (const id of DECK_IDS) {
    const gain = ac.createGain();
    gain.gain.value = 0;
    const low = ac.createGain();
    const high = ac.createGain();
    low.connect(gain);
    high.connect(gain);
    gain.connect(sum);
    decks[id] = { gain, low, high, active: false, trackId: null, pattern: null, anchorBeat: 0, anchorTime: 0, bps: 0, nextStep: 0, lastLevel: -1, lastLow: -1 };
  }

  let muted = false;
  let closed = false;
  let wasBuilding = false;
  let seenResults = model.state.drop.results;
  let riser = null;
  let voices = 0;

  function hitBuf(buf, bus, t, vel, rate) {
    const src = ac.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = rate;
    const gn = ac.createGain();
    gn.gain.value = vel;
    src.connect(gn);
    gn.connect(bus);
    src.start(t);
    voices++;
  }

  function bassNote(bus, t, midi, dur, vel, rate, type) {
    const f = midiToHz(midi) * rate;
    const osc = ac.createOscillator();
    osc.type = type === 'sub' ? 'triangle' : 'sawtooth';
    osc.frequency.value = f;
    const lp = ac.createBiquadFilter();
    lp.type = 'lowpass';
    if (type === 'sub') {
      lp.Q.value = 0.5;
      lp.frequency.value = f * 3;
    } else {
      lp.Q.value = 4;
      lp.frequency.setValueAtTime(f * 7, t);
      lp.frequency.exponentialRampToValueAtTime(f * 2.2, t + dur);
    }
    const gn = ac.createGain();
    gn.gain.setValueAtTime(0.0001, t);
    gn.gain.linearRampToValueAtTime(vel, t + 0.008);
    gn.gain.setValueAtTime(vel, t + Math.max(0.012, dur - 0.04));
    gn.gain.linearRampToValueAtTime(0.0001, t + dur);
    osc.connect(lp);
    lp.connect(gn);
    gn.connect(bus);
    osc.start(t);
    osc.stop(t + dur + 0.03);
    voices++;
  }

  const LEADS = {
    stab: { wave: 'sawtooth', cutoff: 2200, decay: 0.22 },
    pluck: { wave: 'square', cutoff: 2600, decay: 0.16 },
    keys: { wave: 'triangle', cutoff: 3200, decay: 0.9 },
    bell: { wave: 'sine', cutoff: 6000, decay: 0.3 },
    brass: { wave: 'sawtooth', cutoff: 1700, decay: 0.3 },
  };

  function leadNote(bus, t, midis, dur, vel, rate, type) {
    const spec = LEADS[type] || LEADS.stab;
    const len = Math.min(dur, spec.decay * 2.5);
    const lp = ac.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.value = 1;
    lp.frequency.setValueAtTime(spec.cutoff, t);
    lp.frequency.exponentialRampToValueAtTime(Math.max(300, spec.cutoff * 0.35), t + len);
    const gn = ac.createGain();
    const peak = vel / Math.sqrt(midis.length);
    gn.gain.setValueAtTime(0.0001, t);
    gn.gain.linearRampToValueAtTime(peak, t + 0.006);
    gn.gain.exponentialRampToValueAtTime(0.0001, t + len);
    for (const m of midis) {
      const osc = ac.createOscillator();
      osc.type = spec.wave;
      osc.frequency.value = midiToHz(m) * rate;
      osc.connect(lp);
      osc.start(t);
      osc.stop(t + len + 0.03);
    }
    lp.connect(gn);
    gn.connect(bus);
    voices++;
  }

  function playStep(n, deck, step, t, bps) {
    const P = n.pattern;
    const i = ((step % P.steps) + P.steps) % P.steps;
    const rate = 1 + deck.tempoPct / 100; // pitch follows tempo, like vinyl
    const stepDur = 0.25 / bps;
    if (P.kick[i]) hitBuf(P.bassType === 'sub' ? bufs.kick808 : bufs.kick, n.low, t, P.kick[i] * 0.8, rate);
    if (P.snare[i]) hitBuf(bufs[P.snareType], n.high, t, P.snare[i] * 0.85, rate);
    if (P.hat[i]) {
      hitBuf(bufs.hat, n.high, t, P.hat[i] * 0.75, rate);
      for (let k = 1; k < P.roll[i]; k++) hitBuf(bufs.hat, n.high, t + (k * stepDur) / P.roll[i], P.hat[i] * 0.6, rate);
    }
    if (P.ohat[i]) hitBuf(bufs.ohat, n.high, t, P.ohat[i] * 0.6, rate);
    const b = P.bass[i];
    if (b) bassNote(n.low, t, b.midi, b.len * stepDur, b.vel * 0.42, rate, P.bassType);
    const l = P.lead[i];
    if (l) leadNote(n.high, t, l.midis, l.len * stepDur, l.vel * 0.6, rate, P.leadType);
  }

  function schedule(id, deck, n, now, level, building, buildBeats) {
    if (!deck.playing || !deck.trackId || deck.bpmEffective <= 0) {
      n.active = false;
      return;
    }
    const bps = deck.bpmEffective / 60;
    const firstStep = () => Math.ceil(deck.beatPos * 4 - 1e-4);
    const anchor = () => {
      n.anchorBeat = deck.beatPos;
      n.anchorTime = now;
      n.bps = bps;
    };
    if (!n.active || n.trackId !== deck.trackId) {
      const tr = model.track(deck.trackId);
      if (!tr) return;
      n.pattern = buildPattern(tr);
      n.trackId = deck.trackId;
      n.active = true;
      anchor();
      n.nextStep = firstStep();
    } else {
      const err = deck.beatPos - (n.anchorBeat + (now - n.anchorTime) * n.bps);
      if (Math.abs(err) > 0.06) {
        anchor(); // sync, a big nudge or a long frame: jump
        // A small step back must not replay notes that already sounded.
        n.nextStep = err < 0 && err > -1 ? Math.max(n.nextStep, firstStep()) : firstStep();
      } else if (bps !== n.bps) {
        anchor(); // tempo moved: keep what is already scheduled
        n.nextStep = Math.max(n.nextStep, firstStep());
      } else {
        n.anchorBeat += err * 0.08; // glide small nudges and clock drift
      }
    }
    const horizon = now + LOOKAHEAD_SEC;
    const audible = !muted && level > 0.004;
    for (let guard = 0; guard < 48; guard++) {
      const swing = n.nextStep & 1 ? n.pattern.swing : 0;
      const when = n.anchorTime + ((n.nextStep + swing) / 4 - n.anchorBeat) / bps;
      if (when > horizon) break;
      if (audible && when > now - 0.03) {
        const t = Math.max(when, now + 0.002);
        playStep(n, deck, n.nextStep, t, bps);
        if (building && (buildBeats > 8 || (n.nextStep & 1) === 0)) {
          hitBuf(bufs.snare, fx, t, 0.22 + 0.4 * Math.min(1, buildBeats / 16), 1 + Math.min(0.5, buildBeats / 40));
        }
      }
      n.nextStep++;
    }
  }

  function startBuild(now) {
    buildFilter.frequency.cancelScheduledValues(now);
    buildFilter.frequency.setTargetAtTime(650, now, 4);
    const src = ac.createBufferSource();
    src.buffer = bufs.noise;
    src.loop = true;
    const bp = ac.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = 1.5;
    bp.frequency.setValueAtTime(350, now);
    bp.frequency.setTargetAtTime(6000, now, 6);
    const gn = ac.createGain();
    gn.gain.setValueAtTime(0.0001, now);
    gn.gain.setTargetAtTime(0.4, now, 4);
    src.connect(bp);
    bp.connect(gn);
    gn.connect(fx);
    src.start(now);
    riser = { src, gn };
  }

  function endBuild(now, landed) {
    buildFilter.frequency.cancelScheduledValues(now);
    buildFilter.frequency.setTargetAtTime(20, now, 0.01);
    if (riser) {
      riser.gn.gain.cancelScheduledValues(now);
      riser.gn.gain.setTargetAtTime(0.0001, now, 0.03);
      riser.src.stop(now + 0.25);
      riser = null;
    }
    if (muted) return;
    if (landed) {
      hitBuf(bufs.kick808, fx, now, 1.3, 0.6); // impact
      const crash = ac.createBufferSource();
      crash.buffer = bufs.noise;
      const hp = ac.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 3500;
      const cg = ac.createGain();
      cg.gain.setValueAtTime(0.5, now);
      cg.gain.exponentialRampToValueAtTime(0.0001, now + 0.95);
      crash.connect(hp);
      hp.connect(cg);
      cg.connect(fx);
      crash.start(now, 0, 0.98);
      const cheer = ac.createBufferSource(); // the room shouting
      cheer.buffer = bufs.noise;
      cheer.loop = true;
      const bp = ac.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(900, now);
      bp.frequency.linearRampToValueAtTime(1500, now + 0.5);
      bp.Q.value = 1.1;
      const gg = ac.createGain();
      gg.gain.setValueAtTime(0.0001, now);
      gg.gain.linearRampToValueAtTime(0.3, now + 0.35);
      gg.gain.exponentialRampToValueAtTime(0.0001, now + 2.2);
      cheer.connect(bp);
      bp.connect(gg);
      gg.connect(fx);
      cheer.start(now);
      cheer.stop(now + 2.3);
    } else {
      const osc = ac.createOscillator(); // sad trombone, one note
      osc.type = 'square';
      osc.frequency.setValueAtTime(220, now);
      osc.frequency.exponentialRampToValueAtTime(55, now + 0.45);
      const lp = ac.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 900;
      const gn = ac.createGain();
      gn.gain.setValueAtTime(0.25, now);
      gn.gain.exponentialRampToValueAtTime(0.0001, now + 0.5);
      osc.connect(lp);
      lp.connect(gn);
      gn.connect(fx);
      osc.start(now);
      osc.stop(now + 0.55);
    }
  }

  /** Call once per frame, right after model.step(). */
  function update() {
    if (closed || (!external && ac.state !== 'running')) return;
    const st = model.state;
    const now = ac.currentTime;
    const building = st.drop.phase === 'build';
    for (const id of DECK_IDS) {
      const deck = st.decks[id];
      const n = decks[id];
      const level = st.levels[id];
      if (Math.abs(level - n.lastLevel) > 0.002) {
        n.gain.gain.setTargetAtTime(level, now, 0.015);
        n.lastLevel = level;
      }
      const lowGain = deck.lowKill || building ? 0 : 1;
      if (lowGain !== n.lastLow) {
        n.low.gain.setTargetAtTime(lowGain, now, 0.02);
        n.lastLow = lowGain;
      }
      schedule(id, deck, n, now, level, building && st.liveDeck === id, st.drop.buildBeats);
    }
    if (building && !wasBuilding) startBuild(now);
    if (!building && wasBuilding) endBuild(now, st.drop.results !== seenResults && st.drop.lastResult === 'landed');
    wasBuilding = building;
    seenResults = st.drop.results;
  }

  return {
    context: ac,
    update,
    resume() {
      if (!closed && !external && ac.state === 'suspended') ac.resume().catch(() => {});
    },
    setMuted(on) {
      muted = Boolean(on);
      out.gain.setTargetAtTime(muted ? 0 : 1, ac.currentTime, 0.02);
    },
    get muted() {
      return muted;
    },
    get running() {
      return !closed && ac.state === 'running';
    },
    get voices() {
      return voices;
    },
    destroy() {
      if (closed) return;
      closed = true;
      try {
        ac.close().catch(() => {});
      } catch {
        /* already closed */
      }
    },
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 7. UI
// ─────────────────────────────────────────────────────────────────────────────

const TEAL = '#2de2e6';
const PINK = '#ff3d9a';
const AMBER = '#ffb347';
const PANEL = '#141826';
const TEXT = '#e9ecf5';
const DECK_COLOR = { A: TEAL, B: PINK };

function rgba(hex, a) {
  const v = parseInt(hex.slice(1), 16);
  return `rgba(${(v >> 16) & 255},${(v >> 8) & 255},${v & 255},${a})`;
}

const CSS = `
.kh-dj{--bg:#0b0d14;--panel:#141826;--panel2:#1c2136;--line:#2a3150;--teal:#2de2e6;--pink:#ff3d9a;--amber:#ffb347;--text:#e9ecf5;--dim:#98a0bd;--bad:#ff5d5d;--dc:var(--teal);--gap:8px;--bh:32px;
position:relative;box-sizing:border-box;width:100%;height:100%;min-width:0;min-height:0;display:grid;grid-template-rows:auto auto minmax(0,1fr);gap:var(--gap);padding:var(--gap);background:var(--bg);color:var(--text);font:13px/1.25 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;overflow:hidden;user-select:none;-webkit-user-select:none;-webkit-tap-highlight-color:transparent;outline:none;text-align:left}
.kh-dj.kh-dj--compact{--gap:5px;--bh:29px;font-size:11.5px}
.kh-dj.kh-dj--roomy{--gap:10px;--bh:38px;font-size:14.5px}
.kh-dj.kh-dj--roomy .kh-dj__grids{height:132px}
.kh-dj.kh-dj--roomy .kh-dj__crowd{height:150px}
.kh-dj.kh-dj--roomy .kh-dj__platter{width:72px;height:72px}
.kh-dj.kh-dj--roomy .kh-dj__crow{height:30px}
.kh-dj.kh-dj--roomy .kh-dj__fresh{height:16px}
.kh-dj.kh-dj--roomy .kh-dj__fresh span{line-height:16px;font-size:10px}
.kh-dj *,.kh-dj *::before,.kh-dj *::after{box-sizing:border-box}
.kh-dj b{font-weight:700}
.kh-dj button{font:inherit;font-size:.85em;font-weight:700;letter-spacing:.05em;color:var(--text);background:var(--panel2);border:1px solid var(--line);border-radius:6px;min-height:var(--bh);padding:0 8px;margin:0;cursor:pointer;white-space:nowrap;touch-action:manipulation;overflow:hidden;text-overflow:ellipsis}
.kh-dj button:hover{border-color:#44507e}
.kh-dj button:active{transform:translateY(1px)}
.kh-dj button:focus-visible{outline:2px solid var(--amber);outline-offset:1px}
.kh-dj button.is-on{background:var(--dc);border-color:var(--dc);color:#0b0d14}
.kh-dj button.is-wait{opacity:.5}
.kh-dj .kh-dj__top{display:flex;align-items:center;gap:var(--gap);min-width:0}
.kh-dj .kh-dj__brand{display:flex;align-items:baseline;gap:8px;min-width:0;white-space:nowrap}
.kh-dj .kh-dj__brand b{color:var(--teal);letter-spacing:.14em;font-size:1.05em}
.kh-dj .kh-dj__brand span{color:var(--dim);overflow:hidden;text-overflow:ellipsis}
.kh-dj .kh-dj__spacer{flex:1 1 0;min-width:0}
.kh-dj .kh-dj__stat{display:flex;align-items:baseline;gap:5px;padding:3px 9px;background:var(--panel);border-radius:6px;white-space:nowrap}
.kh-dj .kh-dj__stat span{color:var(--dim);font-size:.78em;letter-spacing:.1em}
.kh-dj .kh-dj__stat b{font-variant-numeric:tabular-nums}
.kh-dj .kh-dj__stat--score b{color:var(--amber);min-width:3.2em;text-align:right}
.kh-dj .kh-dj__done{background:var(--amber);border-color:var(--amber);color:#0b0d14}
.kh-dj .kh-dj__grids{position:relative;height:104px;border-radius:8px;overflow:hidden}
.kh-dj.kh-dj--compact .kh-dj__grids{height:78px}
.kh-dj canvas{position:absolute;left:0;top:0;width:100%;height:100%;display:block}
.kh-dj .kh-dj__main{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.28fr) minmax(0,1fr);gap:var(--gap);min-height:0}
.kh-dj.kh-dj--compact .kh-dj__main{grid-template-columns:minmax(0,1fr) minmax(0,1.45fr) minmax(0,1fr)}
.kh-dj .kh-dj__deck,.kh-dj .kh-dj__mid{background:var(--panel);border-radius:8px;padding:var(--gap);display:flex;flex-direction:column;gap:var(--gap);min-width:0;min-height:0;overflow:hidden}
.kh-dj .kh-dj__deck{border-top:2px solid var(--dc);justify-content:space-between}
.kh-dj .kh-dj__deck--b{--dc:var(--pink)}
.kh-dj .kh-dj__dhead{display:flex;align-items:center;gap:8px;min-width:0}
.kh-dj .kh-dj__badge{flex:none;width:1.9em;height:1.9em;border-radius:6px;background:var(--dc);color:#0b0d14;font-weight:800;display:grid;place-items:center}
.kh-dj .kh-dj__ttl{flex:1 1 0;min-width:0;display:flex;flex-direction:column}
.kh-dj .kh-dj__ttl b,.kh-dj .kh-dj__ttl span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.kh-dj .kh-dj__ttl span{color:var(--dim);font-size:.85em}
.kh-dj .kh-dj__state{flex:none;font-size:.72em;font-weight:800;letter-spacing:.08em;padding:2px 6px;border-radius:4px;border:1px solid var(--line);color:var(--dim)}
.kh-dj .kh-dj__state.is-live{background:var(--dc);border-color:var(--dc);color:#0b0d14}
.kh-dj .kh-dj__state.is-mix{border-color:var(--amber);color:var(--amber)}
.kh-dj .kh-dj__read{display:flex;align-items:center;gap:10px;min-width:0}
.kh-dj .kh-dj__platter{flex:none;width:52px;height:52px;border-radius:50%;background:radial-gradient(circle,#0b0d14 0 16%,var(--dc) 17% 22%,#0b0d14 23% 100%);border:2px solid var(--line);position:relative}
.kh-dj.kh-dj--compact .kh-dj__platter{width:30px;height:30px}
.kh-dj.kh-dj--compact .kh-dj__bpm b{font-size:1.55em}
.kh-dj.kh-dj--compact .kh-dj__read{gap:6px}
.kh-dj .kh-dj__platter i{position:absolute;left:50%;top:2px;width:2px;height:32%;margin-left:-1px;background:var(--dc);border-radius:1px}
.kh-dj .kh-dj__bpm{display:flex;align-items:baseline;gap:4px;white-space:nowrap}
.kh-dj .kh-dj__bpm b{font-size:1.75em;line-height:1;font-variant-numeric:tabular-nums;color:var(--dc)}
.kh-dj .kh-dj__bpm span{color:var(--dim);font-size:.75em;letter-spacing:.1em}
.kh-dj .kh-dj__meta{flex:1 1 0;min-width:0;display:flex;flex-direction:column;align-items:flex-end;gap:2px;font-size:.82em;color:var(--dim);white-space:nowrap;overflow:hidden}
.kh-dj .kh-dj__chip{display:inline-block;padding:1px 6px;border-radius:9px;border:1px solid var(--line);color:var(--text);font-size:.92em;white-space:nowrap}
.kh-dj .kh-dj__fresh{position:relative;height:13px;border-radius:4px;background:#0b0d14;overflow:hidden}
.kh-dj .kh-dj__fresh i{position:absolute;left:0;top:0;bottom:0;width:0;background:var(--teal);opacity:.75}
.kh-dj .kh-dj__fresh span{position:absolute;left:6px;top:0;line-height:13px;font-size:9px;font-weight:800;letter-spacing:.1em;color:var(--text);text-shadow:0 0 3px #000}
.kh-dj .kh-dj__row{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:5px}
.kh-dj .kh-dj__row--nudge{grid-template-columns:minmax(0,1fr) auto minmax(0,1fr) minmax(0,2fr);align-items:center}
.kh-dj.kh-dj--compact button{padding:0 5px;letter-spacing:.03em}
.kh-dj .kh-dj__ctl{display:flex;flex-direction:column;gap:3px;min-width:0}
.kh-dj .kh-dj__ctl--inline{flex-direction:row;align-items:center;gap:8px}
.kh-dj .kh-dj__lbl{display:flex;justify-content:space-between;align-items:baseline;color:var(--dim);font-size:.78em;letter-spacing:.1em;white-space:nowrap}
.kh-dj .kh-dj__lbl b{color:var(--text);font-variant-numeric:tabular-nums;letter-spacing:0;font-size:1.15em}
.kh-dj .kh-dj__srow{display:flex;align-items:center;gap:4px;min-width:0}
.kh-dj button.kh-dj__mini{flex:none;width:var(--bh);padding:0;font-size:1em}
.kh-dj .kh-dj__slider{--pn:.5;position:relative;flex:1 1 0;min-width:0;height:var(--bh);cursor:pointer;touch-action:none;outline:none}
.kh-dj .kh-dj__slider::before{content:"";position:absolute;left:4px;right:4px;top:50%;height:6px;margin-top:-3px;border-radius:3px;background:#0b0d14;border:1px solid var(--line)}
.kh-dj .kh-dj__slider.has-mid::after{content:"";position:absolute;left:50%;top:22%;bottom:22%;width:1px;background:var(--dim);opacity:.6}
@media (max-width:560px){
  .kh-dj{--bh:38px;overflow-x:hidden;overflow-y:auto;grid-template-rows:auto auto auto}
  .kh-dj .kh-dj__top{flex-wrap:wrap;row-gap:6px}
  .kh-dj .kh-dj__spacer{display:none}
  .kh-dj .kh-dj__done{margin-left:auto}
  .kh-dj .kh-dj__main{grid-template-columns:minmax(0,1fr);overflow:visible}
  .kh-dj .kh-dj__deck,.kh-dj .kh-dj__mid{overflow:visible}
  .kh-dj button{padding:0 8px;min-height:38px}
  .kh-dj .kh-dj__cname{min-width:120px}
}
.kh-dj .kh-dj__slider i{position:absolute;top:50%;left:calc(9px + (100% - 18px) * var(--pn));width:18px;height:78%;margin:0 0 0 -9px;transform:translateY(-50%);border-radius:4px;background:var(--dc);box-shadow:0 0 8px rgba(0,0,0,.6);pointer-events:none}
.kh-dj .kh-dj__slider i::after{content:"";position:absolute;left:50%;top:18%;bottom:18%;width:2px;margin-left:-1px;background:#0b0d14;opacity:.7}
.kh-dj .kh-dj__slider:focus-visible i{outline:2px solid var(--amber)}
.kh-dj button.kh-dj__load{width:100%;border-style:dashed;border-color:var(--dc);background:transparent;letter-spacing:.03em}
.kh-dj .kh-dj__crowd{position:relative;flex:none;height:112px;border-radius:6px;background:#0b0d14;overflow:hidden}
.kh-dj.kh-dj--compact .kh-dj__crowd{height:80px}
.kh-dj .kh-dj__hud{position:absolute;left:8px;top:5px;display:flex;align-items:baseline;gap:6px;text-shadow:0 1px 3px #000;white-space:nowrap}
.kh-dj .kh-dj__hud span{color:var(--dim);font-size:.75em;letter-spacing:.12em}
.kh-dj .kh-dj__hud b{font-size:1.5em;line-height:1;color:var(--amber);font-variant-numeric:tabular-nums}
.kh-dj .kh-dj__hud em{font-style:normal;font-size:.85em}
.kh-dj .kh-dj__wants{position:absolute;right:8px;top:6px;font-size:.8em;color:var(--dim);text-shadow:0 1px 3px #000;white-space:nowrap}
.kh-dj .kh-dj__ebar{position:absolute;left:0;right:0;bottom:0;height:5px;background:#1c2136}
.kh-dj .kh-dj__ebar i{display:block;height:100%;width:50%;background:linear-gradient(90deg,var(--pink),var(--amber) 55%,var(--teal))}
.kh-dj .kh-dj__toast{position:absolute;left:6px;right:6px;top:2.25em;text-align:center;font-weight:700;font-size:.92em;padding:3px 8px;border-radius:5px;background:rgba(11,13,20,.86);border:1px solid var(--line);opacity:0;transform:translateY(-4px);transition:opacity .18s,transform .18s;pointer-events:none;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.kh-dj .kh-dj__toast.is-show{opacity:1;transform:none}
.kh-dj .kh-dj__toast.is-good{color:var(--teal);border-color:var(--teal)}
.kh-dj .kh-dj__toast.is-bad{color:var(--bad);border-color:var(--bad)}
.kh-dj .kh-dj__toast.is-info{color:var(--amber);border-color:var(--amber)}
.kh-dj .kh-dj__info{display:flex;align-items:center;gap:8px;min-width:0;flex:none}
.kh-dj .kh-dj__req{flex:1 1 0;min-width:0;display:flex;align-items:center;gap:6px;padding:3px 8px;border-radius:5px;background:#0b0d14;color:var(--dim);white-space:nowrap;overflow:hidden}
.kh-dj .kh-dj__req span{overflow:hidden;text-overflow:ellipsis}
.kh-dj .kh-dj__req b{flex:none;font-variant-numeric:tabular-nums}
.kh-dj .kh-dj__req.is-open{color:#0b0d14;background:var(--amber);font-weight:700}
.kh-dj .kh-dj__noise{align-items:center}
.kh-dj .kh-dj__noise.is-hot b{color:var(--bad)}
.kh-dj .kh-dj__heat{width:40px;height:8px;border-radius:4px;background:#0b0d14;border:1px solid var(--line);overflow:hidden}
.kh-dj.kh-dj--compact .kh-dj__heat{width:30px}
.kh-dj.kh-dj--compact .kh-dj__brand span{display:none}
.kh-dj .kh-dj__heat i{display:block;height:100%;width:0;background:linear-gradient(90deg,var(--amber),var(--bad))}
.kh-dj .kh-dj__crate{flex:1 1 0;min-height:0;overflow-y:auto;overflow-x:hidden;border-radius:6px;background:#0b0d14;touch-action:pan-y;scrollbar-width:thin;scrollbar-color:var(--line) transparent}
.kh-dj .kh-dj__crow,.kh-dj .kh-dj__chead{display:grid;grid-template-columns:14px minmax(0,1fr) 5.2em 2.3em 3.2em;align-items:center;gap:6px;padding:0 6px}
.kh-dj.kh-dj--compact .kh-dj__crow,.kh-dj.kh-dj--compact .kh-dj__chead{grid-template-columns:13px minmax(0,1fr) 4.7em 2.2em 2.9em;gap:5px}
.kh-dj.kh-dj--compact .kh-dj__cname small{display:none}
.kh-dj .kh-dj__chead{position:sticky;top:0;z-index:1;height:17px;background:#10131e;color:var(--dim);font-size:.7em;letter-spacing:.1em;border-bottom:1px solid var(--line)}
.kh-dj .kh-dj__crow{height:25px;cursor:pointer;border-bottom:1px solid #151a2b}
.kh-dj.kh-dj--compact .kh-dj__crow{height:21px}
.kh-dj .kh-dj__crow:hover{background:#151a2b}
.kh-dj .kh-dj__crow.is-sel{background:#222a47;box-shadow:inset 2px 0 0 var(--amber)}
.kh-dj .kh-dj__crow.is-worn .kh-dj__cname{color:var(--dim);text-decoration:line-through}
.kh-dj .kh-dj__cdeck{font-size:.75em;font-weight:800;text-align:center;border-radius:3px;line-height:1.35}
.kh-dj .kh-dj__cdeck.is-a{background:var(--teal);color:#0b0d14}
.kh-dj .kh-dj__cdeck.is-b{background:var(--pink);color:#0b0d14}
.kh-dj .kh-dj__cname{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.kh-dj .kh-dj__cname small{color:var(--dim);font-size:.85em}
.kh-dj .kh-dj__cgenre{font-size:.82em;color:var(--dim);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.kh-dj .kh-dj__crow.is-req .kh-dj__cgenre{color:var(--amber);font-weight:700}
.kh-dj .kh-dj__cbpm{text-align:right;font-variant-numeric:tabular-nums}
.kh-dj .kh-dj__crow.is-near .kh-dj__cbpm{color:var(--teal);font-weight:700}
.kh-dj .kh-dj__cnrg{position:relative;height:11px;border-radius:3px;background:#1c2136;overflow:hidden}
.kh-dj .kh-dj__cnrg i{position:absolute;left:0;top:0;bottom:0;background:var(--amber);opacity:.8}
.kh-dj .kh-dj__cnrg span{position:absolute;right:3px;top:0;line-height:11px;font-size:9px;font-weight:700;color:var(--text);text-shadow:0 0 2px #000}
.kh-dj .kh-dj__phase{flex:none;display:grid;grid-template-columns:auto minmax(0,1fr) auto;align-items:center;gap:8px}
.kh-dj .kh-dj__plabel{color:var(--dim);font-size:.75em;letter-spacing:.12em}
.kh-dj .kh-dj__pbar{position:relative;height:16px;border-radius:4px;background:#0b0d14;border:1px solid var(--line);overflow:hidden}
.kh-dj .kh-dj__pzone{position:absolute;left:40%;width:20%;top:0;bottom:0;background:rgba(45,226,230,.22)}
.kh-dj .kh-dj__pblend{position:absolute;left:0;bottom:0;height:3px;width:0;background:var(--teal)}
.kh-dj .kh-dj__pneedle{position:absolute;top:0;bottom:0;left:50%;width:4px;margin-left:-2px;border-radius:2px;background:var(--amber)}
.kh-dj .kh-dj__pread{font-size:.8em;font-weight:700;min-width:8.2em;text-align:right;white-space:nowrap;color:var(--dim)}
.kh-dj .kh-dj__pread.is-good{color:var(--teal)}
.kh-dj .kh-dj__pread.is-warn{color:var(--amber)}
.kh-dj .kh-dj__pread.is-bad{color:var(--bad)}
.kh-dj .kh-dj__mix{flex:none;display:flex;align-items:center;gap:10px;min-width:0}
.kh-dj button.kh-dj__drop{flex:none;min-width:6.4em;min-height:calc(var(--bh) + 10px);border-radius:10px;background:var(--amber);border-color:var(--amber);color:#0b0d14;font-size:.95em;line-height:1.1;white-space:normal}
.kh-dj button.kh-dj__drop.is-build{background:var(--pink);border-color:var(--pink);color:#fff;animation:kh-dj-pulse .4s ease-in-out infinite alternate}
.kh-dj button.kh-dj__drop.is-wait{background:var(--panel2);border-color:var(--line);color:var(--dim);opacity:1}
.kh-dj .kh-dj__xf{flex:1 1 0;min-width:0;display:flex;align-items:center;gap:6px}
.kh-dj .kh-dj__xf>b{flex:none;width:1.5em;text-align:center}
.kh-dj .kh-dj__xf>b:first-child{color:var(--teal)}
.kh-dj .kh-dj__xf>b:last-child{color:var(--pink)}
.kh-dj .kh-dj__xf .kh-dj__slider{height:calc(var(--bh) + 6px)}
.kh-dj .kh-dj__xf .kh-dj__slider i{width:26px;margin-left:-13px;left:calc(13px + (100% - 26px) * var(--pn));background:var(--text)}
.kh-dj .kh-dj__help{position:absolute;right:var(--gap);top:calc(var(--bh) + var(--gap) * 2);z-index:5;width:min(430px,calc(100% - 16px));max-height:calc(100% - var(--bh) - var(--gap) * 3);overflow:auto;padding:10px 12px;border-radius:8px;background:#10131e;border:1px solid var(--teal);box-shadow:0 12px 40px rgba(0,0,0,.6);font-size:.92em;line-height:1.4}
.kh-dj .kh-dj__help[hidden]{display:none}
.kh-dj .kh-dj__help h4{margin:0 0 4px;font-size:1em;color:var(--teal);letter-spacing:.1em}
.kh-dj .kh-dj__help ol{margin:0 0 8px;padding-left:1.3em;color:var(--text)}
.kh-dj .kh-dj__help dl{margin:0;display:grid;grid-template-columns:auto 1fr auto 1fr;gap:2px 8px;align-items:baseline}
.kh-dj .kh-dj__help dt{font-weight:700;color:var(--amber);white-space:nowrap;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:.92em}
.kh-dj .kh-dj__help dd{margin:0;color:var(--dim)}
@keyframes kh-dj-pulse{from{box-shadow:0 0 0 0 rgba(255,61,154,.7)}to{box-shadow:0 0 0 7px rgba(255,61,154,0)}}
`;

let styleEl = null;
let styleUsers = 0;

function acquireStyle(doc) {
  if (!styleEl || !styleEl.isConnected) {
    styleEl = doc.createElement('style');
    styleEl.setAttribute('data-kh-dj', '');
    styleEl.textContent = CSS;
    doc.head.appendChild(styleEl);
  }
  styleUsers += 1;
}

function releaseStyle() {
  styleUsers = Math.max(0, styleUsers - 1);
  if (styleUsers === 0 && styleEl) {
    styleEl.remove();
    styleEl = null;
  }
}

function deckHtml(id) {
  return `
<section class="kh-dj__deck kh-dj__deck--${id.toLowerCase()}" data-deck="${id}" aria-label="Deck ${id}">
  <div class="kh-dj__dhead">
    <span class="kh-dj__badge">${id}</span>
    <div class="kh-dj__ttl"><b data-ref="title${id}">Empty deck</b><span data-ref="artist${id}">Pick a track, then LOAD</span></div>
    <span class="kh-dj__state" data-ref="state${id}">EMPTY</span>
  </div>
  <div class="kh-dj__read">
    <div class="kh-dj__platter" data-ref="platter${id}"><i></i></div>
    <div class="kh-dj__bpm"><b data-ref="bpm${id}">---</b><span>BPM</span></div>
    <div class="kh-dj__meta"><span class="kh-dj__chip" data-ref="genre${id}">no track</span><span data-ref="meta${id}"></span></div>
  </div>
  <div class="kh-dj__fresh"><i data-ref="fresh${id}"></i><span data-ref="freshLabel${id}"></span></div>
  <div class="kh-dj__row">
    <button type="button" data-act="play" data-deck="${id}" data-ref="play${id}">PLAY</button>
    <button type="button" data-act="cue" data-deck="${id}">CUE</button>
    <button type="button" data-act="sync" data-deck="${id}" data-ref="sync${id}">SYNC</button>
  </div>
  <div class="kh-dj__ctl">
    <div class="kh-dj__lbl"><span>TEMPO</span><b data-ref="tempoRead${id}">0.00%</b></div>
    <div class="kh-dj__srow">
      <button type="button" class="kh-dj__mini" data-act="tempoDown" data-deck="${id}" data-repeat aria-label="Deck ${id} tempo down">&minus;</button>
      <div class="kh-dj__slider has-mid" data-ref="tempo${id}" data-slider="tempo" data-deck="${id}" aria-label="Deck ${id} tempo"><i></i></div>
      <button type="button" class="kh-dj__mini" data-act="tempoUp" data-deck="${id}" data-repeat aria-label="Deck ${id} tempo up">+</button>
      <button type="button" class="kh-dj__mini" data-act="tempoReset" data-deck="${id}" aria-label="Deck ${id} tempo reset">0</button>
    </div>
  </div>
  <div class="kh-dj__row kh-dj__row--nudge">
    <button type="button" data-act="nudgeBack" data-deck="${id}" data-repeat aria-label="Deck ${id} nudge back">&#9664;</button>
    <span class="kh-dj__lbl">NUDGE</span>
    <button type="button" data-act="nudgeFwd" data-deck="${id}" data-repeat aria-label="Deck ${id} nudge forward">&#9654;</button>
    <button type="button" data-act="lowKill" data-deck="${id}" data-ref="lowKill${id}">LOW KILL</button>
  </div>
  <div class="kh-dj__ctl kh-dj__ctl--inline">
    <span class="kh-dj__lbl">VOL</span>
    <div class="kh-dj__slider" data-ref="vol${id}" data-slider="vol" data-deck="${id}" aria-label="Deck ${id} volume"><i></i></div>
  </div>
  <button type="button" class="kh-dj__load" data-act="load" data-deck="${id}" data-ref="load${id}">LOAD</button>
</section>`;
}

const HELP_HTML = `
<h4>HOW TO PLAY</h4>
<ol>
  <li>Pick a track in the crate, LOAD it on a deck, PLAY. A fresh track lifts the room; after about a minute it goes stale.</li>
  <li>Load the next one on the other deck. Match its BPM with TEMPO (or SYNC), start it on a beat and NUDGE until the two grids line up.</li>
  <li>Kill the lows on one deck, slide the crossfader across while the beats stay locked for 8+ beats, then finish the fade: clean mix.</li>
  <li>DROP starts a build. Hit it again right on a 16 or 32 flag of the live deck.</li>
  <li>Play requests in time. Clashing beats, dead air, stale loops and wild jumps empty the floor.</li>
</ol>
<h4>KEYS (DECK A / DECK B)</h4>
<dl>
  <dt>Q / P</dt><dd>play or pause</dd><dt>A / L</dt><dd>cue (first beat)</dd>
  <dt>W S / O K</dt><dd>tempo up, down</dd><dt>E D / I J</dt><dd>nudge fwd, back</dd>
  <dt>Z / M</dt><dd>sync</dd><dt>X / N</dt><dd>low kill</dd>
  <dt>1 / 2</dt><dd>load selected</dd><dt>&uarr; &darr;</dt><dd>crate selection</dd>
  <dt>&larr; &rarr;</dt><dd>crossfader</dd><dt>Space</dt><dd>drop</dd>
  <dt>0</dt><dd>mute</dd><dt>H</dt><dd>this help</dd>
</dl>`;

function fmtClock(minutesSinceSix) {
  const total = (((18 * 60 + Math.floor(minutesSinceSix)) % 1440) + 1440) % 1440;
  const h24 = Math.floor(total / 60);
  const mm = String(total % 60).padStart(2, '0');
  return `${h24 % 12 || 12}:${mm} ${h24 >= 12 ? 'PM' : 'AM'}`;
}

function fmtDur(sec) {
  const s = Math.floor(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * Mounts the booth into `root`.
 * @returns {{ destroy(): void, getState(): object, model: object }}
 */
export function mount(root, ctx) {
  const host = ctx || {};
  const doc = root.ownerDocument;
  const win = doc.defaultView || globalThis;
  const player = host.player || { id: 'player', name: 'You' };
  const cast = (Array.isArray(host.cast) ? host.cast : []).filter((c) => c && c.id != null && c.id !== player.id);
  const pending = [];

  const model = createDjModel({
    seed: num(host.seed, (Date.now() ^ 0x9e3779b9) >>> 0),
    clockMinutes: num(host.clockMinutes, undefined),
    partyEnergy: num(host.partyEnergy, undefined),
    crowdSize: num(host.crowdSize, Math.max(12, cast.length + 6)),
    cast,
    onEvent: (evt) => pending.push(evt),
  });

  acquireStyle(doc);
  const el = doc.createElement('div');
  el.className = 'kh-dj';
  el.tabIndex = 0;
  el.setAttribute('role', 'application');
  el.setAttribute('aria-label', 'DJ booth');
  el.innerHTML = `
<div class="kh-dj__top">
  <div class="kh-dj__brand"><b>AUX CORNER</b><span data-ref="dj"></span></div>
  <div class="kh-dj__spacer"></div>
  <div class="kh-dj__stat kh-dj__stat--score"><span>SCORE</span><b data-ref="score">0</b></div>
  <div class="kh-dj__stat"><span>SET</span><b data-ref="setTime">0:00</b></div>
  <div class="kh-dj__stat"><span>CLOCK</span><b data-ref="clock"></b></div>
  <div class="kh-dj__stat kh-dj__noise" data-ref="noise"><span>HEAT</span><b data-ref="db">-- dB</b><div class="kh-dj__heat"><i data-ref="heat"></i></div></div>
  <button type="button" data-act="mute" data-ref="mute">SOUND ON</button>
  <button type="button" data-act="help" data-ref="helpBtn" aria-label="Help and shortcuts">? KEYS</button>
  <button type="button" class="kh-dj__done" data-act="close">DONE</button>
</div>
<div class="kh-dj__grids"><canvas data-ref="gridCanvas"></canvas></div>
<div class="kh-dj__main">
  ${deckHtml('A')}
  <section class="kh-dj__mid" aria-label="Mixer">
    <div class="kh-dj__crowd">
      <canvas data-ref="crowdCanvas"></canvas>
      <div class="kh-dj__hud"><span>CROWD</span><b data-ref="energy">50</b><em data-ref="mood"></em></div>
      <div class="kh-dj__wants" data-ref="wants"></div>
      <div class="kh-dj__toast" data-ref="toast"></div>
      <div class="kh-dj__ebar"><i data-ref="ebar"></i></div>
    </div>
    <div class="kh-dj__info">
      <div class="kh-dj__req" data-ref="req"><span data-ref="reqText">No requests yet</span><b data-ref="reqTime"></b></div>
    </div>
    <div class="kh-dj__crate" data-ref="crate"></div>
    <div class="kh-dj__phase">
      <span class="kh-dj__plabel">PHASE</span>
      <div class="kh-dj__pbar"><i class="kh-dj__pzone"></i><i class="kh-dj__pblend" data-ref="blend"></i><i class="kh-dj__pneedle" data-ref="needle"></i></div>
      <span class="kh-dj__pread" data-ref="phaseRead"></span>
    </div>
    <div class="kh-dj__mix">
      <button type="button" class="kh-dj__drop" data-act="drop" data-ref="drop">DROP</button>
      <div class="kh-dj__xf"><b>A</b><div class="kh-dj__slider has-mid" data-ref="xf" data-slider="xf" aria-label="Crossfader"><i></i></div><b>B</b></div>
    </div>
  </section>
  ${deckHtml('B')}
</div>
<div class="kh-dj__help" data-ref="help" hidden>${HELP_HTML}</div>`;
  root.appendChild(el);

  const refs = {};
  el.querySelectorAll('[data-ref]').forEach((n) => (refs[n.getAttribute('data-ref')] = n));
  refs.dj.textContent = `DJ ${player.name ?? 'You'}`;

  // Write-through caches so the frame loop only touches the DOM when something changed.
  const textCache = new WeakMap();
  const setText = (node, text) => {
    if (textCache.get(node) !== text) {
      textCache.set(node, text);
      node.textContent = text;
    }
  };
  const styleCache = new WeakMap();
  const setStyle = (node, prop, value) => {
    let c = styleCache.get(node);
    if (!c) styleCache.set(node, (c = {}));
    if (c[prop] !== value) {
      c[prop] = value;
      node.style.setProperty(prop, value);
    }
  };
  const classCache = new WeakMap();
  const setClass = (node, cls) => {
    if (classCache.get(node) !== cls) {
      classCache.set(node, cls);
      node.className = cls;
    }
  };

  // ── Crate list ────────────────────────────────────────────────────────────
  let selected = null;
  const crateRows = new Map();
  {
    const head = doc.createElement('div');
    head.className = 'kh-dj__chead';
    head.innerHTML = '<span></span><span>CRATE</span><span>GENRE</span><span style="text-align:right">BPM</span><span>NRG</span>';
    refs.crate.appendChild(head);
    for (const t of model.crate) {
      const row = doc.createElement('div');
      row.className = 'kh-dj__crow';
      row.setAttribute('data-track', t.id);
      row.title = `${t.title} by ${t.artist} (${t.key})`;
      const deckTag = doc.createElement('span');
      deckTag.className = 'kh-dj__cdeck';
      const name = doc.createElement('span');
      name.className = 'kh-dj__cname';
      name.textContent = t.title;
      const small = doc.createElement('small');
      small.textContent = `  ${t.artist}`;
      name.appendChild(small);
      const genre = doc.createElement('span');
      genre.className = 'kh-dj__cgenre';
      genre.textContent = genreLabel(t.genre);
      const bpm = doc.createElement('span');
      bpm.className = 'kh-dj__cbpm';
      bpm.textContent = String(t.bpm);
      const nrg = doc.createElement('span');
      nrg.className = 'kh-dj__cnrg';
      nrg.innerHTML = `<i style="width:${clamp(t.energy, 0, 100)}%"></i><span>${t.energy}</span>`;
      row.append(deckTag, name, genre, bpm, nrg);
      refs.crate.appendChild(row);
      crateRows.set(t.id, { row, deckTag });
    }
  }

  // ── Sliders (pointer events: mouse and touch) ─────────────────────────────
  function makeSlider(node, { min, max, value, snap, onInput, pad = 9 }) {
    let val = value;
    let dragging = false;
    node.setAttribute('role', 'slider');
    node.setAttribute('aria-valuemin', String(min));
    node.setAttribute('aria-valuemax', String(max));
    const paint = () => {
      node.style.setProperty('--pn', ((val - min) / (max - min)).toFixed(4));
      node.setAttribute('aria-valuenow', String(round2(val)));
    };
    const fromPointer = (e) => {
      const r = node.getBoundingClientRect();
      const p = r.width > pad * 2 ? clamp((e.clientX - r.left - pad) / (r.width - pad * 2), 0, 1) : 0.5;
      let v = min + p * (max - min);
      if (snap != null && Math.abs(v - snap) < (max - min) * 0.018) v = snap;
      val = v;
      paint();
      onInput(v);
    };
    node.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      dragging = true;
      try {
        node.setPointerCapture(e.pointerId);
      } catch {
        /* synthetic pointer */
      }
      fromPointer(e);
      e.preventDefault();
    });
    node.addEventListener('pointermove', (e) => {
      if (dragging) fromPointer(e);
    });
    const end = () => {
      dragging = false;
    };
    node.addEventListener('pointerup', end);
    node.addEventListener('pointercancel', end);
    node.addEventListener('lostpointercapture', end);
    paint();
    return {
      set(v) {
        if (!dragging && v !== val) {
          val = v;
          paint();
        }
      },
    };
  }

  const sliders = {
    xf: makeSlider(refs.xf, { min: -1, max: 1, value: -1, snap: 0, pad: 13, onInput: (v) => model.setCrossfader(v) }),
  };
  for (const id of DECK_IDS) {
    sliders[`tempo${id}`] = makeSlider(refs[`tempo${id}`], {
      min: -T.tempoRangePct,
      max: T.tempoRangePct,
      value: 0,
      onInput: (v) => model.setTempo(id, Math.round(v * 20) / 20),
    });
    sliders[`vol${id}`] = makeSlider(refs[`vol${id}`], { min: 0, max: 1, value: 0.85, onInput: (v) => model.setVolume(id, v) });
  }

  // ── Audio (lazy, after a gesture) ─────────────────────────────────────────
  let audio = null;
  let audioState = 'idle'; // idle | on | unavailable
  let muted = false;

  function ensureAudio() {
    if (audioState === 'idle') {
      // Only build the graph once the browser agrees a real gesture happened.
      const ua = win.navigator && win.navigator.userActivation;
      if (ua && !ua.hasBeenActive) return;
      try {
        audio = createDjAudio(model);
      } catch {
        audio = null;
      }
      audioState = audio ? 'on' : 'unavailable';
      if (audio) audio.setMuted(muted);
    }
    if (audio) audio.resume();
  }

  // ── Toasts ────────────────────────────────────────────────────────────────
  let toastUntil = 0;
  let lastLimit = 0;
  let flashUntil = 0;
  let shakeUntil = 0;
  let nowSec = 0;

  function toast(text, tone, hold = 2.4) {
    refs.toast.textContent = text;
    setClass(refs.toast, `kh-dj__toast is-show is-${tone}`);
    toastUntil = nowSec + hold;
  }

  const QUIET_NOTES = new Set(['build']);

  function flushEvents() {
    while (pending.length) {
      const evt = pending.shift();
      if (evt.type === 'dj_set_tick') {
        const { clockMinutes, ...tick } = evt;
        notifyHost(tick);
        continue;
      }
      if (!QUIET_NOTES.has(evt.kind)) {
        const sign = evt.delta > 0.05 ? `+${Math.round(evt.delta)}  ` : evt.delta < -0.05 ? `${Math.round(evt.delta)}  ` : '';
        toast(sign + evt.text, evt.delta > 0.05 ? 'good' : evt.delta < -0.05 ? 'bad' : 'info');
      }
      if (evt.kind === 'drop_landed') flashUntil = nowSec + 0.7;
      if (evt.kind === 'trainwreck') shakeUntil = nowSec + 1.2;
      if (evt.type === 'dj_moment') {
        const out = { type: 'dj_moment', kind: evt.kind, energy: evt.energy };
        if (evt.requestBy != null) out.requestBy = evt.requestBy;
        notifyHost(out);
      }
    }
  }

  function notifyHost(evt) {
    if (typeof host.onEvent !== 'function') return;
    try {
      host.onEvent(evt);
    } catch {
      /* the host's handler is not our problem */
    }
  }

  // ── Actions ───────────────────────────────────────────────────────────────
  const TEMPO_STEP = 0.05;
  const NUDGE_STEP = 0.03;

  function selectRelative(dir) {
    const ids = model.crate.map((t) => t.id);
    const i = selected ? ids.indexOf(selected) : -1;
    selected = ids[clamp(i + dir, 0, ids.length - 1)];
    const entry = crateRows.get(selected);
    if (entry && entry.row.scrollIntoView) entry.row.scrollIntoView({ block: 'nearest' });
  }

  const actions = {
    play(id) {
      const st = model.state;
      const d = st.decks[id];
      if (d.playing) {
        model.pause(id);
      } else if (!model.play(id)) {
        toast(`Deck ${id} is empty: pick a track and LOAD it`, 'info');
      } else if (!st.liveDeck && d.volume * crossfadeGain(id, st.crossfader) <= T.audibleLevel) {
        toast(`Deck ${id} is rolling, but the crossfader is on ${otherDeck(id)}: nobody hears it yet`, 'info', 3.2);
      }
    },
    cue: (id) => model.cue(id),
    sync(id) {
      const st = model.state;
      if (model.sync(id)) toast(`Deck ${id} synced (half score on this mix)`, 'info', 1.6);
      else if (st.sync.cooldown > 0) toast(`Sync cooling down: ${Math.ceil(st.sync.cooldown)}s`, 'info', 1.4);
      else if (!st.decks.A.trackId || !st.decks.B.trackId) toast('Sync needs a track on both decks', 'info', 1.6);
      else toast('Too far apart to sync: more than 8% tempo', 'info', 1.8);
    },
    tempoDown: (id, mult = 1) => model.setTempo(id, round2(model.state.decks[id].tempoPct - TEMPO_STEP * mult)),
    tempoUp: (id, mult = 1) => model.setTempo(id, round2(model.state.decks[id].tempoPct + TEMPO_STEP * mult)),
    tempoReset: (id) => model.setTempo(id, 0),
    nudgeBack: (id, mult = 1) => model.nudge(id, -NUDGE_STEP * mult),
    nudgeFwd: (id, mult = 1) => model.nudge(id, NUDGE_STEP * mult),
    lowKill: (id) => model.setLowKill(id, !model.state.decks[id].lowKill),
    load(id) {
      if (!selected) toast('Pick a track in the crate first', 'info');
      else if (!model.load(id, selected)) toast(`Deck ${id} is live: fade away or pause it before loading`, 'info');
    },
    drop() {
      const res = model.drop();
      if (res === 'cooldown') toast(`Drop recharging: ${Math.ceil(model.state.drop.cooldown)}s`, 'info', 1.2);
      else if (res === 'no_music') toast('Nothing is playing to drop', 'info', 1.4);
    },
    mute() {
      muted = !muted;
      if (audio) audio.setMuted(muted);
    },
    help() {
      refs.help.hidden = !refs.help.hidden;
    },
    close() {
      if (typeof host.onClose === 'function') {
        try {
          host.onClose();
        } catch {
          /* ignore host errors */
        }
      }
    },
  };

  function run(act, deck, mult) {
    const fn = actions[act];
    if (fn) fn(deck, mult);
  }

  let repeatTimer = 0;
  const stopRepeat = () => {
    if (repeatTimer) {
      win.clearInterval(repeatTimer);
      repeatTimer = 0;
    }
  };

  // Timing matters for these, so they fire on press. The rest (load, mute, help, done) wait for
  // the click, which also keeps a release from landing on whatever the host shows after DONE.
  const INSTANT = new Set(['play', 'cue', 'sync', 'tempoDown', 'tempoUp', 'tempoReset', 'nudgeBack', 'nudgeFwd', 'lowKill', 'drop']);

  function onPointerDown(e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const btn = e.target.closest('[data-act]');
    const act = btn && el.contains(btn) ? btn.getAttribute('data-act') : null;
    if (act !== 'help' && !refs.help.hidden && !e.target.closest('.kh-dj__help')) refs.help.hidden = true;
    if (!act || !INSTANT.has(act)) return;
    const deck = btn.getAttribute('data-deck') || undefined;
    run(act, deck);
    if (btn.hasAttribute('data-repeat')) {
      stopRepeat();
      let n = 0;
      repeatTimer = win.setInterval(() => {
        if (++n > 2) run(act, deck);
      }, 90);
    }
  }

  // Keyboard or assistive activation of a button arrives as a click with detail 0.
  function onClick(e) {
    // Crate rows select on click (not on press) so a touch scroll does not change the pick.
    const row = e.target.closest('[data-track]');
    if (row && el.contains(row)) {
      selected = row.getAttribute('data-track');
      return;
    }
    const btn = e.target.closest('[data-act]');
    if (!btn || !el.contains(btn)) return;
    const act = btn.getAttribute('data-act');
    if (INSTANT.has(act) && e.detail !== 0) return; // already handled on pointerdown
    run(act, btn.getAttribute('data-deck') || undefined);
  }

  function onMouseDown(e) {
    // Keep keyboard focus on the booth so shortcuts keep working after a click.
    if (e.target.closest('button,[data-slider],[data-track]')) e.preventDefault();
    if (doc.activeElement !== el) el.focus({ preventScroll: true });
  }

  const KEYS = {
    q: ['play', 'A'],
    a: ['cue', 'A'],
    z: ['sync', 'A'],
    w: ['tempoUp', 'A', true],
    s: ['tempoDown', 'A', true],
    e: ['nudgeFwd', 'A', true],
    d: ['nudgeBack', 'A', true],
    x: ['lowKill', 'A'],
    1: ['load', 'A'],
    p: ['play', 'B'],
    l: ['cue', 'B'],
    m: ['sync', 'B'],
    o: ['tempoUp', 'B', true],
    k: ['tempoDown', 'B', true],
    i: ['nudgeFwd', 'B', true],
    j: ['nudgeBack', 'B', true],
    n: ['lowKill', 'B'],
    2: ['load', 'B'],
    ' ': ['drop'],
    h: ['help'],
    '?': ['help'],
    0: ['mute'],
  };

  function onKeyDown(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if ((key === ' ' || key === 'Enter') && tag === 'BUTTON') return; // let a focused button act
    const mult = e.shiftKey ? 5 : 1;
    if (key === 'Escape') {
      if (!refs.help.hidden) {
        refs.help.hidden = true;
        e.preventDefault();
      }
      return;
    }
    if (key === 'ArrowLeft' || key === 'ArrowRight') {
      model.setCrossfader(round2(model.state.crossfader + (key === 'ArrowLeft' ? -1 : 1) * 0.05 * mult));
    } else if (key === 'ArrowUp' || key === 'ArrowDown') {
      selectRelative(key === 'ArrowUp' ? -1 : 1);
    } else {
      const bind = KEYS[key];
      if (!bind) return;
      if (e.repeat && !bind[2]) {
        e.preventDefault();
        return;
      }
      run(bind[0], bind[1], mult);
    }
    e.preventDefault();
  }

  el.addEventListener('pointerdown', onPointerDown);
  el.addEventListener('pointerup', stopRepeat);
  el.addEventListener('pointercancel', stopRepeat);
  el.addEventListener('pointerleave', stopRepeat);
  el.addEventListener('click', onClick);
  el.addEventListener('mousedown', onMouseDown);
  el.addEventListener('keydown', onKeyDown);
  // Audio may only start from a real gesture (pointerup and keydown both count).
  el.addEventListener('pointerup', ensureAudio, true);
  el.addEventListener('keydown', ensureAudio, true);
  try {
    el.focus({ preventScroll: true });
  } catch {
    /* not focusable yet */
  }

  // ── Canvases ──────────────────────────────────────────────────────────────
  const gridCtx = refs.gridCanvas.getContext('2d');
  const crowdCtx = refs.crowdCanvas.getContext('2d');

  function fit(canvas) {
    const dpr = clamp(win.devicePixelRatio || 1, 1, 3);
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    const pw = Math.round(w * dpr);
    const ph = Math.round(h * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    return { w, h, dpr };
  }

  function drawGrids(st) {
    const c = gridCtx;
    if (!c) return;
    const { w, h, dpr } = fit(refs.gridCanvas);
    if (w < 4 || h < 4) return;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, w, h);
    const gap = 4;
    const sh = (h - gap) / 2;
    const cx = Math.round(w / 2);
    const pxPerSec = w / (w < 860 ? 6.5 : 8);
    const small = h < 90;
    const building = st.drop.phase === 'build';

    DECK_IDS.forEach((id, k) => {
      const y0 = k * (sh + gap);
      const d = st.decks[id];
      const tr = model.track(d.trackId);
      const col = DECK_COLOR[id];
      const audible = st.levels[id] > T.audibleLevel;
      const live = st.liveDeck === id;
      c.fillStyle = PANEL;
      c.fillRect(0, y0, w, sh);
      c.font = `700 ${small ? 10 : h > 120 ? 12 : 11}px system-ui, sans-serif`;
      c.textBaseline = 'middle';
      if (!tr) {
        c.fillStyle = rgba(TEXT, 0.45);
        c.textAlign = 'center';
        c.fillText(`DECK ${id} IS EMPTY: PICK A TRACK IN THE CRATE, THEN LOAD`, cx, y0 + sh / 2);
        return;
      }
      const beatPx = (60 / d.bpmEffective) * pxPerSec;
      const b0 = d.beatPos - cx / beatPx;
      const b1 = d.beatPos + (w - cx) / beatPx;
      const mid = y0 + sh / 2;
      c.save();
      c.beginPath();
      c.rect(0, y0, w, sh);
      c.clip();
      c.globalAlpha = audible ? 1 : 0.6;

      // The loop itself: kicks, backbeats and hats, so each genre has its own look.
      const P = buildPattern(tr);
      for (let s = Math.max(0, Math.floor(b0 * 4)); s <= Math.ceil(b1 * 4); s++) {
        const i = s % P.steps;
        const x = cx + (s / 4 - d.beatPos) * beatPx;
        if (P.kick[i]) {
          c.fillStyle = rgba(col, 0.5);
          c.fillRect(x, mid - sh * 0.3, Math.max(2, beatPx * 0.17), sh * 0.6);
        } else if (P.snare[i]) {
          c.fillStyle = rgba(TEXT, 0.4);
          c.fillRect(x, mid - sh * 0.19, Math.max(2, beatPx * 0.09), sh * 0.38);
        } else if (P.hat[i] || P.ohat[i]) {
          c.fillStyle = rgba(col, 0.32);
          c.fillRect(x, mid - sh * 0.07, Math.max(1, beatPx * 0.05), sh * 0.14);
        }
      }
      // Beat, bar and phrase lines.
      c.textAlign = 'left';
      for (let b = Math.max(0, Math.ceil(b0)); b <= b1; b++) {
        const x = Math.round(cx + (b - d.beatPos) * beatPx);
        if (b % 16 === 0) {
          const big = b % 32 === 0;
          const target = building && live && b > d.beatPos - 0.5 && b - d.beatPos < 16.5;
          c.fillStyle = target ? PINK : AMBER;
          c.fillRect(x - 1, y0, 2, sh);
          const label = b === 0 ? 'START' : big ? '32' : '16';
          const fw = c.measureText(label).width + 8;
          c.fillRect(x, y0, fw, small ? 12 : 14);
          c.fillStyle = '#0b0d14';
          c.fillText(label, x + 4, y0 + (small ? 6.5 : 7.5));
          if (target) {
            c.fillStyle = rgba(PINK, 0.16 + 0.12 * Math.sin(nowSec * 12));
            c.fillRect(x - beatPx * 0.5, y0, beatPx, sh);
          }
        } else if (b % 4 === 0) {
          c.fillStyle = rgba(TEXT, 0.6);
          c.fillRect(x, y0 + sh * 0.1, 1, sh * 0.8);
        } else {
          c.fillStyle = rgba(TEXT, 0.25);
          c.fillRect(x, y0 + sh * 0.3, 1, sh * 0.4);
        }
      }
      if (b0 < 0) {
        c.fillStyle = 'rgba(11,13,20,.55)';
        c.fillRect(0, y0, cx - d.beatPos * beatPx, sh);
      }
      c.globalAlpha = 1;
      if (live && st.stale > 0) {
        c.fillStyle = rgba('#ff5d5d', 0.1 + 0.14 * st.stale);
        c.fillRect(0, y0, w, sh);
      }
      c.restore();

      // Left tag: deck letter, what the room hears of it, and a level bar.
      const status = !d.playing ? 'STOPPED' : live ? (st.stale > 0 ? 'LIVE  STALE' : 'LIVE') : audible ? 'IN THE MIX' : 'CUEING (SILENT)';
      const label = `${id}  ${status}`;
      const tw = c.measureText(label).width + 14;
      const th = small ? 14 : 16;
      c.fillStyle = live ? col : 'rgba(11,13,20,.85)';
      c.fillRect(0, y0 + sh - th, tw, th);
      c.fillStyle = live ? '#0b0d14' : col;
      c.textAlign = 'left';
      c.fillText(label, 7, y0 + sh - th / 2 + 0.5);
      c.fillStyle = rgba(col, 0.9);
      c.fillRect(0, y0 + sh - 2, w * clamp(st.levels[id], 0, 1), 2);
      if (live) {
        c.strokeStyle = col;
        c.lineWidth = 1;
        c.strokeRect(0.5, y0 + 0.5, w - 1, sh - 1);
      }
    });

    // Shared playhead through both strips.
    c.fillStyle = '#fff';
    c.fillRect(cx - 1, 0, 2, h);
    c.beginPath();
    c.moveTo(cx - 6, 0);
    c.lineTo(cx + 6, 0);
    c.lineTo(cx, 7);
    c.closePath();
    c.fill();
    c.beginPath();
    c.moveTo(cx - 6, h);
    c.lineTo(cx + 6, h);
    c.lineTo(cx, h - 7);
    c.closePath();
    c.fill();
  }

  const CROWD_COLORS = [TEAL, PINK, AMBER, '#8f9bff'];
  const jitter = (i, salt) => (((i + 1) * 2654435761 + salt * 40503) >>> 0) / 4294967296;

  function drawCrowd(st) {
    const c = crowdCtx;
    if (!c) return;
    const { w, h, dpr } = fit(refs.crowdCanvas);
    if (w < 4 || h < 4) return;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, w, h);
    const e = st.crowd.energy / 100;
    const live = st.liveDeck ? st.decks[st.liveDeck] : null;
    const beat = live ? live.beatPos : 0;
    const fb = frac(beat);
    const level = Math.min(1, st.master);
    const lows = live && !live.lowKill && st.drop.phase !== 'build' ? 1 : 0.15;

    // Equaliser backdrop.
    const bars = 22;
    const bw = w / bars;
    const kickEnv = Math.exp(-5 * fb);
    const hatEnv = Math.exp(-6 * frac(beat * 2));
    for (let i = 0; i < bars; i++) {
      const lowW = clamp(1 - i / 6, 0, 1);
      const highW = clamp((i - bars + 8) / 7, 0, 1);
      const midW = 1 - Math.max(lowW, highW);
      const wob = 0.45 + 0.55 * Math.abs(Math.sin(beat * 1.57 + i * 1.9));
      const v = level * (lowW * kickEnv * lows + highW * hatEnv * 0.8 + midW * wob * 0.7);
      const bh = (0.04 + 0.8 * v) * (h - 10);
      c.fillStyle = rgba(i % 2 ? TEAL : PINK, 0.1 + 0.16 * v);
      c.fillRect(i * bw + 1, h - 5 - bh, bw - 2, bh);
    }

    // The crowd: bounces on the beat, thins out as the energy drops.
    const n = clamp(Math.round(st.crowd.size), 6, 26);
    const here = Math.round(n * (0.25 + 0.75 * e));
    const size = clamp(h * 0.13, 7, 15);
    const ceiling = h * 0.5; // heads stay below the message line
    const shaking = nowSec < shakeUntil;
    const boost = nowSec < flashUntil ? 1.6 : 1;
    for (let i = 0; i < n; i++) {
      const present = jitter(i, 7) * n < here;
      const row = i % 2;
      const x = ((i + 0.5) / n) * (w - 16) + 8 + (shaking ? Math.sin(nowSec * 38 + i) * 2 : 0);
      const base = h - 7 - row * size * 0.55;
      const ph = frac(beat + jitter(i, 3) * 0.12);
      const room = Math.max(2, base - size * 1.97 - ceiling);
      const hop = present && live ? Math.min(room, Math.sin(Math.PI * ph) ** 2 * size * (0.2 + 1.5 * e) * boost) : 0;
      const y = base - hop;
      const col = CROWD_COLORS[i % CROWD_COLORS.length];
      c.globalAlpha = present ? 0.55 + 0.45 * row : 0.13;
      c.fillStyle = col;
      c.beginPath();
      c.arc(x, y - size * 1.55, size * 0.42, 0, Math.PI * 2);
      c.fill();
      c.fillRect(x - size * 0.4, y - size * 1.05, size * 0.8, size * 1.05);
      if (present && e > 0.62 && jitter(i, 11) < (e - 0.5) * 2) {
        c.strokeStyle = col;
        c.lineWidth = Math.max(1.5, size * 0.16);
        c.beginPath();
        c.moveTo(x - size * 0.4, y - size * 0.9);
        c.lineTo(x - size * 0.75, y - size * 1.9 - hop * 0.2);
        c.moveTo(x + size * 0.4, y - size * 0.9);
        c.lineTo(x + size * 0.75, y - size * 1.9 - hop * 0.2);
        c.stroke();
      }
    }
    c.globalAlpha = 1;
    if (nowSec < flashUntil) {
      c.fillStyle = rgba('#ffffff', 0.35 * ((flashUntil - nowSec) / 0.7));
      c.fillRect(0, 0, w, h);
    }
  }

  // ── Per-frame DOM refresh ─────────────────────────────────────────────────
  function renderDeck(st, id) {
    const d = st.decks[id];
    const tr = model.track(d.trackId);
    const level = st.levels[id];
    const audible = level > T.audibleLevel;
    const live = st.liveDeck === id;
    setText(refs[`title${id}`], tr ? tr.title : 'Empty deck');
    setText(refs[`artist${id}`], tr ? tr.artist : 'Pick a track, then LOAD');
    setText(refs[`bpm${id}`], tr ? d.bpmEffective.toFixed(2) : '---');
    setText(refs[`genre${id}`], tr ? genreLabel(tr.genre) : 'no track');
    setText(refs[`meta${id}`], tr ? `${tr.key} \u00b7 E${tr.energy}` : '');
    if (tr) refs[`meta${id}`].title = `Key ${tr.key}, energy ${tr.energy}, ${tr.bpm} BPM at zero tempo`;
    setText(refs[`tempoRead${id}`], `${d.tempoPct >= 0 ? '+' : ''}${d.tempoPct.toFixed(2)}%`);
    setText(refs[`play${id}`], d.playing ? 'PAUSE' : 'PLAY');
    setClass(refs[`play${id}`], d.playing ? 'is-on' : '');
    setClass(refs[`lowKill${id}`], d.lowKill ? 'is-on' : '');
    const cd = st.sync.cooldown;
    setText(refs[`sync${id}`], cd > 0 ? `SYNC ${Math.ceil(cd)}s` : 'SYNC');
    setClass(refs[`sync${id}`], cd > 0 ? 'is-wait' : '');
    const stateNode = refs[`state${id}`];
    if (!tr) {
      setText(stateNode, 'EMPTY');
      setClass(stateNode, 'kh-dj__state');
    } else if (!d.playing) {
      setText(stateNode, 'STOPPED');
      setClass(stateNode, 'kh-dj__state');
    } else if (live) {
      setText(stateNode, 'LIVE');
      setClass(stateNode, 'kh-dj__state is-live');
    } else if (audible) {
      setText(stateNode, 'IN MIX');
      setClass(stateNode, 'kh-dj__state is-mix');
    } else {
      setText(stateNode, 'CUEING');
      setClass(stateNode, 'kh-dj__state');
    }
    const wear = tr ? st.wear[tr.id] || 0 : 0;
    const freshness = tr ? clamp(1 - wear / T.staleStartSec, 0, 1) : 0;
    setStyle(refs[`fresh${id}`], 'width', `${(freshness * 100).toFixed(1)}%`);
    setStyle(refs[`fresh${id}`], 'background', freshness > 0.4 ? TEAL : freshness > 0 ? AMBER : '#ff5d5d');
    setText(refs[`freshLabel${id}`], !tr ? '' : freshness <= 0 ? 'STALE: MIX OUT' : freshness < 0.4 ? 'GETTING OLD' : 'FRESH');
    setStyle(refs[`platter${id}`], 'transform', `rotate(${((d.beatPos * 90) % 360).toFixed(1)}deg)`);
    sliders[`tempo${id}`].set(d.tempoPct);
    sliders[`vol${id}`].set(d.volume);
    const sel = selected ? model.track(selected) : null;
    const blocked = d.playing && audible;
    setText(refs[`load${id}`], blocked ? 'LIVE: PAUSE TO LOAD' : sel ? `LOAD  ${sel.title}` : 'LOAD (PICK A TRACK)');
    setClass(refs[`load${id}`], blocked || !sel ? 'kh-dj__load is-wait' : 'kh-dj__load');
  }

  function renderCrate(st) {
    const live = st.liveDeck ? st.decks[st.liveDeck] : null;
    const req = st.request ? st.request.genre : null;
    for (const t of model.crate) {
      const entry = crateRows.get(t.id);
      const onA = st.decks.A.trackId === t.id;
      const onB = st.decks.B.trackId === t.id;
      const worn = (st.wear[t.id] || 0) > T.repeatWearSec && !(live && live.trackId === t.id);
      const near = live && live.trackId !== t.id && Math.abs(live.bpmEffective / t.bpm - 1) * 100 <= T.tempoRangePct;
      setClass(
        entry.row,
        `kh-dj__crow${selected === t.id ? ' is-sel' : ''}${worn ? ' is-worn' : ''}${req === t.genre ? ' is-req' : ''}${near ? ' is-near' : ''}`,
      );
      setText(entry.deckTag, onA && onB ? 'AB' : onA ? 'A' : onB ? 'B' : '');
      setClass(entry.deckTag, `kh-dj__cdeck${onA ? ' is-a' : onB ? ' is-b' : ''}`);
    }
  }

  function render(st) {
    const bw = el.clientWidth;
    const bh = el.clientHeight;
    setClass(el, bw < 880 || bh < 560 ? 'kh-dj kh-dj--compact' : bw >= 1180 && bh >= 720 ? 'kh-dj kh-dj--roomy' : 'kh-dj');
    setText(refs.score, String(st.score));
    setText(refs.setTime, fmtDur(st.playSec));
    setText(refs.clock, fmtClock(st.clockMinutes));
    const blocked = audio && !audio.running; // built, but the browser has not let it start yet
    setText(refs.mute, audioState === 'unavailable' ? 'NO AUDIO' : muted ? 'MUTED' : blocked ? 'TAP FOR SOUND' : 'SOUND ON');
    setClass(refs.mute, muted || blocked || audioState === 'unavailable' ? 'is-wait' : '');
    for (const id of DECK_IDS) renderDeck(st, id);

    setText(refs.energy, String(Math.round(st.crowd.energy)));
    setText(refs.mood, st.crowd.mood);
    setText(refs.wants, `wants ~${Math.round(st.crowd.desiredBpm)} BPM`);
    setStyle(refs.ebar, 'width', `${st.crowd.energy.toFixed(1)}%`);
    if (toastUntil && nowSec > toastUntil) {
      toastUntil = 0;
      setClass(refs.toast, 'kh-dj__toast');
    }

    const r = st.request;
    setText(refs.reqText, r ? r.text : 'No requests right now');
    setText(refs.reqTime, r ? `${Math.max(0, Math.ceil(r.timeLeft))}s` : '');
    setClass(refs.req, r ? 'kh-dj__req is-open' : 'kh-dj__req');

    setText(refs.db, `${Math.round(st.noiseDb)} dB`);
    setStyle(refs.heat, 'width', `${(st.houseHeat * 100).toFixed(0)}%`);
    setClass(refs.noise, st.noiseDb > st.noiseLimitDb ? 'kh-dj__stat kh-dj__noise is-hot' : 'kh-dj__stat kh-dj__noise');
    if (lastLimit !== st.noiseLimitDb) {
      lastLimit = st.noiseLimitDb;
      refs.noise.title = `House limit at this hour: ${lastLimit} dB`;
    }

    // Phase meter.
    const m = st.mix;
    const loaded = st.decks.A.trackId && st.decks.B.trackId;
    setStyle(refs.needle, 'left', `${((loaded ? m.phase : 0) + 0.5) * 100}%`);
    setStyle(refs.blend, 'width', `${clamp(m.matchedBeats / T.cleanMinBeats, 0, 1) * 100}%`);
    let read = 'LOAD BOTH DECKS';
    let tone = '';
    if (loaded) {
      const inc = st.liveDeck === 'B' ? 'A' : 'B'; // the deck being brought in
      const dBpm = st.decks[inc].bpmEffective - st.decks[otherDeck(inc)].bpmEffective;
      const incEarly = inc === 'A' ? m.phase > 0 : m.phase < 0;
      const off = Math.abs(m.phase);
      if (m.both && m.clashing) {
        read = 'CLASHING';
        tone = 'is-bad';
      } else if (m.both && m.matched) {
        read = m.matchedBeats >= T.cleanMinBeats ? 'LOCKED: FADE OUT' : `LOCKED ${Math.floor(m.matchedBeats)}/${T.cleanMinBeats}`;
        tone = 'is-good';
      } else if (m.bpmDiffPct > T.matchBpm * 100) {
        read = `${inc} ${dBpm > 0 ? '+' : ''}${dBpm.toFixed(1)} BPM`;
        tone = 'is-warn';
      } else if (off > T.matchPhase) {
        read = `${inc} ${incEarly ? 'EARLY' : 'LATE'} ${off.toFixed(2)}`;
        tone = 'is-warn';
      } else {
        read = 'LINED UP';
        tone = 'is-good';
      }
    }
    setText(refs.phaseRead, read);
    setClass(refs.phaseRead, `kh-dj__pread ${tone}`);

    // Drop button.
    const D = st.drop;
    if (D.phase === 'build') {
      const left = D.beatsToPhrase;
      const onIt = left <= T.dropTol || left >= 16 - T.dropTol;
      const count = Math.max(1, Math.round(left));
      setText(refs.drop, D.buildBeats < T.dropMinBuild ? `BUILDING ${count}` : onIt ? 'RELEASE NOW' : `RELEASE IN ${count}`);
      setClass(refs.drop, 'kh-dj__drop is-build');
    } else if (D.cooldown > 0) {
      setText(refs.drop, `DROP ${Math.ceil(D.cooldown)}s`);
      setClass(refs.drop, 'kh-dj__drop is-wait');
    } else {
      setText(refs.drop, 'DROP');
      setClass(refs.drop, 'kh-dj__drop');
    }

    sliders.xf.set(st.crossfader);
    renderCrate(st);
    drawGrids(st);
    drawCrowd(st);
  }

  // ── Frame loop ────────────────────────────────────────────────────────────
  let destroyed = false;
  let raf = 0;
  let last = 0;

  function frame(ts) {
    if (destroyed) return;
    raf = win.requestAnimationFrame(frame);
    const dt = last ? clamp((ts - last) / 1000, 0, 0.1) : 0;
    last = ts;
    nowSec = ts / 1000;
    if (dt > 0) model.step(dt);
    flushEvents();
    if (audio) {
      try {
        audio.update();
      } catch {
        audio.destroy(); // sound failed: carry on silently
        audio = null;
        audioState = 'unavailable';
      }
    }
    render(model.state);
  }

  render(model.state);
  raf = win.requestAnimationFrame(frame);

  return {
    model,
    getState() {
      return {
        ...model.snapshot(),
        ui: {
          selectedTrackId: selected,
          muted,
          audio: audio ? audio.context.state : audioState,
          audioVoices: audio ? audio.voices : 0,
          helpOpen: !refs.help.hidden,
        },
      };
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      win.cancelAnimationFrame(raf);
      stopRepeat();
      if (audio) audio.destroy();
      audio = null;
      el.remove();
      releaseStyle();
    },
  };
}
