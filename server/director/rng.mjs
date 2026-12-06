// Two sources of randomness, both deterministic.
// rand(state) and friends advance state.rng (mulberry32): use them for anything that is "the next roll".
// hash32(seed, ...keys) is for values that must not depend on call order.

const TWO32 = 4294967296;

export function hash32(...keys) {
  const text = keys.map(String).join('\u001f');
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return avalanche(h);
}

function avalanche(h) {
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

export const hashFloat = (...keys) => hash32(...keys) / TWO32;
export const hashInt = (lo, hi, ...keys) => lo + Math.floor(hashFloat(...keys) * (hi - lo + 1));
export const hashPick = (list, ...keys) => list[hash32(...keys) % list.length];

// One mulberry32 step: [next state, float in [0, 1)].
export function mulberry32(a) {
  const next = (a + 0x6d2b79f5) >>> 0;
  let t = next;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return [next, ((t ^ (t >>> 14)) >>> 0) / TWO32];
}

export function rand(state) {
  const [next, value] = mulberry32(state.rng);
  state.rng = next;
  return value;
}

export const randInt = (state, lo, hi) => lo + Math.floor(rand(state) * (hi - lo + 1));
export const chance = (state, p) => rand(state) < p;

// A list of one costs no roll, so content with a single variant leaves the sequence alone.
export function pickOne(state, list) {
  if (!list.length) return null;
  return list.length === 1 ? list[0] : list[Math.floor(rand(state) * list.length)];
}

export function weightedIndex(state, weights) {
  const total = weights.reduce((sum, w) => sum + w, 0);
  let roll = rand(state) * total;
  for (let i = 0; i < weights.length; i++) {
    roll -= weights[i];
    if (roll < 0) return i;
  }
  return weights.length - 1;
}

export function shuffle(state, list) {
  const out = list.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand(state) * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
