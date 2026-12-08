// A new save. Everything in it is plain JSON.
import { DirectorError } from './errors.mjs';
import { hash32, hashInt, hashPick } from './rng.mjs';
import { START_WORLD, TEXT_STYLES, TRAITS } from './constants.mjs';
import { baselinePair } from './relations.mjs';
import { pairKey } from './cast.mjs';
import { standingThreads } from './social.mjs';

export function newGame(eng, { playerId, seed } = {}) {
  const { cast } = eng;
  const player = playerId ?? cast.seed.playerCharacterId ?? null;
  if (!cast.eligiblePlayerIds().includes(player)) {
    throw new DirectorError('bad_player', `"${player}" cannot be the player: pick one of ${cast.eligiblePlayerIds().join(', ')}`);
  }
  const s = seedNumber(seed);
  const state = {
    version: 1, seed: s, rng: hash32(s, 'rng'), seq: 0,
    playerId: player,
    clock: { day: 0, minutes: 600 },
    world: { ...START_WORLD },
    chars: Object.fromEntries(cast.ids.map((id) => [id, newChar(cast, s, id)])),
    pairs: {},
    memories: [], rumors: [],
    threads: standingThreads(eng, player),
    feed: [], moments: [],
    scenario: null, party: null, offers: [],
    cooldowns: {}, playerTones: {},
    lastNight: null, log: [],
  };
  // Couples and seed exes exist from day one: relationship status is read from the save.
  for (const [a, b] of cast.couples) state.pairs[pairKey(a, b)] = baselinePair(eng, s, a, b);
  for (const [a, b] of cast.exes ?? []) {
    if (!state.pairs[pairKey(a, b)]) state.pairs[pairKey(a, b)] = baselinePair(eng, s, a, b);
  }
  return state;
}

function seedNumber(seed) {
  if (seed === undefined || seed === null) return 1;
  return Number.isInteger(seed) ? seed >>> 0 : hash32('seed', seed);
}

// Where a trait starts: what the seed gives, else rolled from the save's seed, so it does not depend
// on call order (and can be read again later, whatever the night has done to the trait since).
export const baselineTrait = (cast, seed, id, name) => cast.seedTraits(id)[name] ?? hashInt(25, 85, seed, 'trait', id, name);

// A text style the seed gives wins too; the rest is rolled the same way.
function newChar(cast, seed, id) {
  const traits = Object.fromEntries(TRAITS.map((name) => [name, baselineTrait(cast, seed, id, name)]));
  const textStyle = cast.seedTextStyle(id) ?? hashPick(TEXT_STYLES, seed, 'style', id);
  return { traits, textStyle, mood: 'chill', drunk: 0, energy: 80 };
}
