// Knight House - garage beer pong
// ---------------------------------------------------------------------------
// One self-contained ES module, no dependencies, no assets, no network.
//
//   Part 1  Pure model: physics (metres, 3D), rules, turns, AI. No DOM access,
//           deterministic from a numeric seed. Safe to import in Node.
//   Part 2  Thin Canvas 2D + pointer/keyboard layer: mount(root, ctx).
//
// World axes: x across the table (0 = centre line), y along the table
// (0 = home end, 2.44 = away end), z up (0 = floor, table top at 0.76).
// "home" is the player's side; home's cups stand near y = 0 and are what the
// away team throws at. cupsLeft.home is how many of home's own cups still stand.

const DEG = Math.PI / 180;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const lerp = (a, b, t) => a + (b - a) * t;
const smoothstep = (a, b, v) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

// ---------------------------------------------------------------------------
// Dimensions and physical constants
// ---------------------------------------------------------------------------

const T_LEN = 2.44;
const T_WID = 0.61;
const T_H = 0.76;
const HALF_W = T_WID / 2;
const RIM_R = 0.046;
const BASE_R = 0.03;
const CUP_H = 0.12;
const RIM_Z = T_H + CUP_H;
const BALL_R = 0.02;
const Z_REST = T_H + BALL_R; // ball centre height when it sits on the table
const G = 9.81;
const DRAG = 0.05; // 1/m, a = -DRAG * |v| * v  (light air drag)
const E_TABLE = 0.75; // table restitution
const MU_TABLE = 0.9; // horizontal speed kept through a table bounce
const E_RIM = 0.45;
const E_WALL = 0.4;
const RIM_LIP = 0.0015; // rolled lip of the rim, as a thin torus
const DT = 0.0005; // fixed physics step (max 7 mm travel per step at 14 m/s)
const CUP_SPACING = 2 * RIM_R + 0.002; // centre to centre, rims just apart
const ROW_STEP = (CUP_SPACING * Math.sqrt(3)) / 2;
const RACK_INSET = 0.085; // back row centre, measured from the table end
const HAND_BACK = 0.55; // release point, behind the table end
const HAND_Z = 0.95; // release height
const MAX_SPEED = 14;
const WALL_TAN = (RIM_R - BASE_R) / CUP_H;
const WALL_COS = 1 / Math.sqrt(1 + WALL_TAN * WALL_TAN);
const WALL_SIN = WALL_TAN * WALL_COS;

export const BEER_PONG = Object.freeze({
  table: Object.freeze({ length: T_LEN, width: T_WID, height: T_H }),
  cup: Object.freeze({ rimRadius: RIM_R, baseRadius: BASE_R, height: CUP_H, spacing: CUP_SPACING, rowStep: ROW_STEP }),
  ball: Object.freeze({ radius: BALL_R }),
  gravity: G,
  drag: DRAG,
  tableRestitution: E_TABLE,
  rimRestitution: E_RIM,
  dt: DT,
  rimZ: RIM_Z,
  rackInset: RACK_INSET,
  hand: Object.freeze({ back: HAND_BACK, z: HAND_Z }),
});

export const DEFAULT_RULES = Object.freeze({
  ballsPerTurn: 2,
  ballsBack: true, // both made in one turn: throw again
  bounceRemovesTwo: true,
  rerackAt: Object.freeze([6, 3, 1]),
  drinkPerCup: 3, // drunk points (0..100 scale) per cup lost
  firstSide: 'home',
  aiError: 1, // global multiplier on AI aiming error
  aiBounceChance: 0.05, // base chance an AI goes for a bounce shot
});

// ---------------------------------------------------------------------------
// Seeded randomness
// ---------------------------------------------------------------------------

/** mulberry32: tiny seeded PRNG. Returns a function giving floats in [0, 1). */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Same generator, but the running state lives in a plain object ({ rng: uint32 })
// so the whole model state stays serialisable.
function nextRandom(holder) {
  holder.rng = (holder.rng + 0x6d2b79f5) >>> 0;
  let t = holder.rng;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function nextGaussian(holder) {
  const u = Math.max(nextRandom(holder), 1e-12);
  const v = nextRandom(holder);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

function hashString(str, seed) {
  let h = (2166136261 ^ (seed >>> 0)) >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  h = Math.imul(h, 0x297a2d39);
  h ^= h >>> 15;
  return h >>> 0;
}

const hash01 = (str, seed) => hashString(str, seed) / 4294967296;

// ---------------------------------------------------------------------------
// Rack geometry
// ---------------------------------------------------------------------------

// Rows from the back of the rack (table end) towards the middle of the table.
const FORMATIONS = {
  10: [4, 3, 2, 1],
  9: [4, 3, 2],
  8: [3, 2, 3],
  7: [2, 3, 2],
  6: [3, 2, 1],
  5: [3, 2],
  4: [1, 2, 1],
  3: [2, 1],
  2: [2],
  1: [1],
};

/**
 * Cup centres for a tight formation of `count` cups on `side` ('home' | 'away').
 * The formation's centroid always sits on the centroid of the full 10-rack, so
 * a throw that found the middle of the rack keeps finding it after a re-rack.
 */
export function rackPositions(side, count) {
  const rows = FORMATIONS[count];
  if (!rows) return [];
  const local = [];
  rows.forEach((n, k) => {
    for (let i = 0; i < n; i++) local.push({ u: (i - (n - 1) / 2) * CUP_SPACING, w: k * ROW_STEP });
  });
  const meanW = local.reduce((s, p) => s + p.w, 0) / local.length;
  return local.map((p) => {
    const w = RACK_INSET + ROW_STEP + (p.w - meanW);
    return side === 'home' ? { x: p.u, y: w } : { x: 0 - p.u, y: T_LEN - w }; // 0 - u: never -0
  });
}

/** Centre of a side's rack (constant through re-racks). */
export function rackCentre(side) {
  const w = RACK_INSET + ROW_STEP;
  return { x: 0, y: side === 'home' ? w : T_LEN - w, z: RIM_Z };
}

/** Where a thrower lets go of the ball. */
export function throwOrigin(side, memberIndex = 0, teamSize = 1) {
  let x = 0;
  if (teamSize > 1) {
    if (side === 'home') x = memberIndex === 0 ? 0 : -0.3; // the player stays centred
    else x = memberIndex === 0 ? 0.2 : -0.2;
  }
  return { x, y: side === 'home' ? -HAND_BACK : T_LEN + HAND_BACK, z: HAND_Z };
}

// ---------------------------------------------------------------------------
// Ball physics
// ---------------------------------------------------------------------------

/**
 * Integrates one throw with a small fixed step.
 * cups: [{ x, y, side, index }] (standing cups only, both sides).
 * Returns the sampled path plus what happened on the way.
 */
export function simulateBall(origin, velocity, cups, options = {}) {
  const dt = options.dt || DT;
  const maxTime = options.maxTime || 5;
  const sampleDt = options.sampleDt || 0.012;
  let x = origin.x;
  let y = origin.y;
  let z = origin.z;
  let vx = velocity.x;
  let vy = velocity.y;
  let vz = velocity.z;
  let t = 0;
  let lastSample = 0;
  const path = [{ x, y, z, t: 0 }];
  const events = [];
  let bounces = 0;
  const rimSides = { home: false, away: false };
  const wallSides = { home: false, away: false };
  let rimHit = false;
  let cupHit = false;
  let offTable = false;
  let offAt = 0;
  let firstContact = null;
  let made = null;
  let rolling = 0;
  let slow = 0;
  let lastRimEvent = -1;
  let lastWallEvent = -1;
  let endReason = 'timeout';
  const reach = RIM_R + BALL_R + RIM_LIP + 0.004;
  const reach2 = reach * reach;
  const contactR = BALL_R + RIM_LIP;

  while (t < maxTime) {
    const sp = Math.sqrt(vx * vx + vy * vy + vz * vz);
    const k = DRAG * sp * dt;
    vx -= k * vx;
    vy -= k * vy;
    vz -= k * vz + G * dt;
    const pz = z;
    x += vx * dt;
    y += vy * dt;
    z += vz * dt;
    t += dt;

    if (offTable) {
      if (z <= BALL_R) {
        z = BALL_R;
        events.push({ t, type: 'floor', x, y, z });
        endReason = 'floor';
        break;
      }
      if (t - offAt > 0.9) {
        endReason = 'gone';
        break;
      }
    } else {
      const over = x >= -HALF_W && x <= HALF_W && y >= 0 && y <= T_LEN;
      if (over) {
        if (z < Z_REST) {
          z = Z_REST;
          if (!firstContact) firstContact = { x, y, z };
          if (vz < -0.35) {
            vz = -vz * E_TABLE;
            vx *= MU_TABLE;
            vy *= MU_TABLE;
            bounces++;
            rolling = 0;
            events.push({ t, type: 'bounce', x, y, z });
          } else {
            if (vz < 0) vz = 0;
            rolling += dt;
            const hs = Math.sqrt(vx * vx + vy * vy);
            const dec = 0.5 * dt;
            if (hs <= dec || rolling > 0.5) {
              endReason = 'rest';
              break;
            }
            vx -= (vx / hs) * dec;
            vy -= (vy / hs) * dec;
          }
        }
      } else if (z < T_H) {
        offTable = true;
        offAt = t;
        if (!firstContact) firstContact = { x, y, z };
        events.push({ t, type: 'off', x, y, z });
      }

      if (!offTable && z < RIM_Z + contactR && z >= T_H) {
        for (let i = 0; i < cups.length; i++) {
          const c = cups[i];
          let dx = x - c.x;
          let dy = y - c.y;
          let d2 = dx * dx + dy * dy;
          if (d2 > reach2) continue;
          let d = Math.sqrt(d2);
          // Rim: a thin torus at the top of the cup.
          if (d > 1e-7) {
            const qx = c.x + (dx / d) * RIM_R;
            const qy = c.y + (dy / d) * RIM_R;
            let nx = x - qx;
            let ny = y - qy;
            let nz = z - RIM_Z;
            const dist = Math.sqrt(nx * nx + ny * ny + nz * nz);
            if (dist < contactR && dist > 1e-9) {
              nx /= dist;
              ny /= dist;
              nz /= dist;
              const vn = vx * nx + vy * ny + vz * nz;
              if (vn < 0) {
                const j = -(1 + (vn < -0.2 ? E_RIM : 0)) * vn;
                vx += j * nx;
                vy += j * ny;
                vz += j * nz;
                if (t - lastRimEvent > 0.03 && vn < -0.15) {
                  events.push({ t, type: 'rim', x, y, z, side: c.side, cupIndex: c.index });
                  lastRimEvent = t;
                }
              }
              const push = contactR - dist;
              x += nx * push;
              y += ny * push;
              z += nz * push;
              rimHit = true;
              rimSides[c.side] = true;
              if (!firstContact) firstContact = { x, y, z };
              dx = x - c.x;
              dy = y - c.y;
              d2 = dx * dx + dy * dy;
              d = Math.sqrt(d2);
            }
          }
          // Outer wall: a cone frustum that widens upwards.
          if (z < RIM_Z && d > 1e-7) {
            const rz = BASE_R + (RIM_R - BASE_R) * ((z - T_H) / CUP_H);
            if (d >= rz) {
              const gap = (d - rz) * WALL_COS;
              if (gap < BALL_R) {
                const nx = (dx / d) * WALL_COS;
                const ny = (dy / d) * WALL_COS;
                const nz = -WALL_SIN;
                const vn = vx * nx + vy * ny + vz * nz;
                if (vn < 0) {
                  const j = -(1 + (vn < -0.2 ? E_WALL : 0)) * vn;
                  vx += j * nx;
                  vy += j * ny;
                  vz += j * nz;
                  if (t - lastWallEvent > 0.03 && vn < -0.15) {
                    events.push({ t, type: 'wall', x, y, z, side: c.side, cupIndex: c.index });
                    lastWallEvent = t;
                  }
                }
                const push = BALL_R - gap;
                x += nx * push;
                y += ny * push;
                z += nz * push;
                cupHit = true;
                wallSides[c.side] = true;
                if (!firstContact) firstContact = { x, y, z };
              }
            }
          }
        }
      }

      // Made: the centre drops through the rim plane inside a rim.
      if (pz >= RIM_Z && z < RIM_Z) {
        for (let i = 0; i < cups.length; i++) {
          const c = cups[i];
          const dx = x - c.x;
          const dy = y - c.y;
          if (dx * dx + dy * dy < RIM_R * RIM_R) {
            made = c;
            break;
          }
        }
        if (made) {
          endReason = 'cup';
          events.push({ t, type: 'cup', x, y, z, side: made.side, cupIndex: made.index });
          break;
        }
      }

      // A ball that has come to rest balanced on rims is a dead ball.
      if (sp < 0.12) {
        slow += dt;
        if (slow > 0.2) {
          endReason = 'rest';
          break;
        }
      } else {
        slow = 0;
      }
    }

    if (t - lastSample >= sampleDt) {
      path.push({ x, y, z, t });
      lastSample = t;
    }
  }

  const end = { x, y, z, t };
  if (path[path.length - 1].t !== t) path.push({ x, y, z, t });
  if (made) {
    // a short settle inside the cup so the renderer can show the drop
    path.push({ x: lerp(x, made.x, 0.5), y: lerp(y, made.y, 0.5), z: RIM_Z - 0.03, t: t + 0.03 });
    path.push({ x: made.x, y: made.y, z: T_H + 0.045, t: t + 0.07 });
  }
  return { path, events, bounces, rimHit, cupHit, rimSides, wallSides, made, firstContact, end, endReason, duration: t };
}

// Flight along the throw direction only (no cups), used to solve for speed.
// Returns where the ball comes down through `targetZ` after `wantBounces`
// table bounces, or null if it never gets there.
function flightForward(speed, elevationDeg, z0, targetZ, wantBounces, dt) {
  let s = 0;
  let z = z0;
  let vs = speed * Math.cos(elevationDeg * DEG);
  let vz = speed * Math.sin(elevationDeg * DEG);
  let b = 0;
  let t = 0;
  let bounceS = null;
  while (t < 4) {
    const sp = Math.sqrt(vs * vs + vz * vz);
    const k = DRAG * sp * dt;
    vs -= k * vs;
    vz -= k * vz + G * dt;
    const pz = z;
    s += vs * dt;
    z += vz * dt;
    t += dt;
    if (b >= wantBounces && pz >= targetZ && z < targetZ) return { s, t, vs, vz, bounceS };
    if (z < Z_REST) {
      if (b >= wantBounces) return null;
      z = Z_REST;
      vz = -vz * E_TABLE;
      vs *= MU_TABLE;
      b++;
      bounceS = s;
    }
  }
  return null;
}

/**
 * Launch speed that carries the ball `distance` metres forward before it comes
 * down through `targetZ` (optionally after one table bounce). null if no speed
 * up to the limit gets there.
 */
export function solveSpeed(distance, elevationDeg, opts = {}) {
  const z0 = opts.z0 ?? HAND_Z;
  const targetZ = opts.targetZ ?? RIM_Z;
  const bounces = opts.bounces ?? 0;
  const dt = opts.dt ?? DT;
  const range = (v) => {
    const f = flightForward(v, elevationDeg, z0, targetZ, bounces, dt);
    return f ? f.s : -1;
  };
  let lo = 0.3;
  let hi = MAX_SPEED;
  if (range(hi) < distance) return null;
  for (let i = 0; i < 34; i++) {
    const mid = (lo + hi) / 2;
    if (range(mid) < distance) lo = mid;
    else hi = mid;
  }
  return hi;
}

/** Free-flight preview of a throw (no cups, stops at the first surface). */
export function predictArc(origin, params, side = 'home', step = 0.02) {
  const dir = side === 'home' ? 1 : -1;
  const ce = Math.cos(params.elevationDeg * DEG);
  let vx = params.speed * ce * Math.sin(params.yawDeg * DEG) * dir;
  let vy = params.speed * ce * Math.cos(params.yawDeg * DEG) * dir;
  let vz = params.speed * Math.sin(params.elevationDeg * DEG);
  let { x, y, z } = origin;
  const pts = [{ x, y, z, t: 0 }];
  const dt = 0.001;
  let t = 0;
  let last = 0;
  while (t < 3) {
    const sp = Math.sqrt(vx * vx + vy * vy + vz * vz);
    const k = DRAG * sp * dt;
    vx -= k * vx;
    vy -= k * vy;
    vz -= k * vz + G * dt;
    x += vx * dt;
    y += vy * dt;
    z += vz * dt;
    t += dt;
    const overTable = x >= -HALF_W && x <= HALF_W && y >= 0 && y <= T_LEN;
    if (vz < 0 && z <= (overTable ? Z_REST : BALL_R)) {
      pts.push({ x, y, z, t });
      break;
    }
    if (t - last >= step) {
      pts.push({ x, y, z, t });
      last = t;
    }
  }
  return pts;
}

// ---------------------------------------------------------------------------
// Player input mapping (pure, so it can be tested without a browser)
// ---------------------------------------------------------------------------

// Flick effort (release speed / "medium flick" speed) -> how far up the table
// the ball comes down. Deliberately flat around effort 1 so a medium flick
// lands in the rack and the fine control is in picking the row.
const EFFORT_CURVE = [
  [0, -0.2],
  [0.2, 0.35],
  [0.36, 0.85],
  [0.42, 1.05], // 0.42..0.62: first landing 1.05..1.33 m, the bounce-shot shelf
  [0.62, 1.33],
  [0.7, 1.75],
  [0.75, 2.06],
  [1.0, 2.27], // medium flick: middle of the rack
  [1.3, 2.4],
  [1.5, 2.62],
  [1.8, 3.2],
  [2.6, 4.4],
];
export const MAX_EFFORT = 2.6;
export const MIN_EFFORT = 0.12; // softer than this is not a throw

export function effortToTableY(effort) {
  const e = clamp(effort, 0, MAX_EFFORT);
  for (let i = 1; i < EFFORT_CURVE.length; i++) {
    const [e1, y1] = EFFORT_CURVE[i];
    if (e <= e1) {
      const [e0, y0] = EFFORT_CURVE[i - 1];
      return lerp(y0, y1, (e - e0) / (e1 - e0));
    }
  }
  return EFFORT_CURVE[EFFORT_CURVE.length - 1][1];
}

/** Soft tosses loft a little higher, medium flicks sit at 42 degrees, hard ones flatten out. */
export function effortToLoft(effort) {
  return 46 - 4 * smoothstep(0.55, 0.85, effort) - 12 * smoothstep(1.3, 2.4, effort);
}

/**
 * Maps a flick to launch parameters for the home player.
 *   effort   release speed relative to a medium flick (1 = medium)
 *   yawDeg   aim left/right, positive to the right
 *   loftDeg  optional explicit elevation (keyboard aim); default follows effort
 */
export function flickToThrow({ effort, yawDeg = 0, loftDeg = null, origin = null }) {
  const e = clamp(effort, 0, MAX_EFFORT);
  const o = origin || throwOrigin('home', 0, 1);
  const elevationDeg = clamp(loftDeg == null ? effortToLoft(e) : loftDeg, 5, 70);
  const distance = Math.max(0.25, effortToTableY(e) - o.y);
  const speed = solveSpeed(distance, elevationDeg, { z0: o.z, dt: 0.001 }) ?? MAX_SPEED;
  return { speed, elevationDeg, yawDeg: clamp(yawDeg, -35, 35), effort: e };
}

/**
 * Gentle aim assist: pulls the predicted landing point part of the way towards
 * the nearest standing cup. strength 0 = off, 1 = snap to the cup centre.
 */
export function assistThrow(params, origin, cups, strength, side = 'home') {
  if (!(strength > 0) || !cups || !cups.length) return params;
  const f = flightForward(params.speed, params.elevationDeg, origin.z, RIM_Z, 0, 0.001);
  if (!f) return params;
  const dir = side === 'home' ? 1 : -1;
  const lx = origin.x + f.s * Math.sin(params.yawDeg * DEG) * dir;
  const ly = origin.y + f.s * Math.cos(params.yawDeg * DEG) * dir;
  let best = null;
  let bestD = 0.085;
  for (const c of cups) {
    const d = Math.hypot(c.x - lx, c.y - ly);
    if (d < bestD) {
      bestD = d;
      best = c;
    }
  }
  if (!best) return params;
  const tx = lerp(lx, best.x, strength);
  const ty = lerp(ly, best.y, strength);
  const fx = (tx - origin.x) * dir;
  const fy = (ty - origin.y) * dir;
  const speed = solveSpeed(Math.hypot(fx, fy), params.elevationDeg, { z0: origin.z, dt: 0.001 });
  if (speed == null) return params;
  return { ...params, speed, yawDeg: Math.atan2(fx, fy) / DEG };
}

/** Release noise for a human throw, growing with how drunk the thrower is. */
function drunkNoise(params, drunk, holder) {
  const w = Math.pow(clamp(drunk, 0, 100) / 100, 1.4);
  return {
    speed: params.speed * (1 + nextGaussian(holder) * (0.003 + 0.03 * w)),
    elevationDeg: params.elevationDeg + nextGaussian(holder) * (0.2 + 2.5 * w),
    yawDeg: params.yawDeg + nextGaussian(holder) * (0.1 + 1.9 * w),
  };
}

/** How sloppy an AI throw is: 1 is a decent sober regular. */
export function aiErrorScale(skill, drunk) {
  const s = clamp(skill, 0, 1);
  const d = clamp(drunk, 0, 100) / 100;
  return 0.55 + 2.6 * Math.pow(1 - s, 1.3) + 3.2 * Math.pow(d, 1.5);
}

// ---------------------------------------------------------------------------
// Model
// ---------------------------------------------------------------------------

const otherSide = (side) => (side === 'home' ? 'away' : 'home');

function normaliseTeam(list, side, seed, playerId, playerDrunk) {
  const src = Array.isArray(list) && list.length ? list : [{ id: `${side}_1`, name: side === 'home' ? 'You' : 'Guest' }];
  return src.slice(0, 2).map((m, i) => {
    const id = String(m.id ?? `${side}_${i + 1}`);
    const isPlayer = id === playerId;
    const skill = Number.isFinite(m.skill) ? clamp(m.skill, 0, 1) : Math.round((0.35 + 0.5 * hash01(`skill:${id}`, seed)) * 100) / 100;
    let drunk;
    if (Number.isFinite(m.drunk)) drunk = clamp(m.drunk, 0, 100);
    else if (isPlayer) drunk = clamp(Number(playerDrunk) || 0, 0, 100);
    else drunk = Math.round(4 + 22 * hash01(`drunk:${id}`, seed));
    return { id, name: String(m.name ?? id), skill, isPlayer, drunk };
  });
}

/**
 * createBeerPongModel({ seed, teams: { home: [{id,name,skill?,drunk?}], away: [...] },
 *                       playerId, playerDrunk?: 0..100, rules?: {...} })
 */
export function createBeerPongModel(opts = {}) {
  const rules = { ...DEFAULT_RULES, ...(opts.rules || {}) };
  rules.rerackAt = [...(rules.rerackAt || [])].filter((n) => n >= 1 && n < 10).sort((a, b) => b - a);
  const seed = (Number(opts.seed) || 0) >>> 0;
  const playerId = opts.playerId == null ? null : String(opts.playerId);
  const teamsIn = opts.teams || {};
  const home = normaliseTeam(teamsIn.home, 'home', seed, playerId, opts.playerDrunk);
  const away = normaliseTeam(teamsIn.away, 'away', seed, playerId, opts.playerDrunk);

  const drunk = {};
  const throwsBy = {};
  const madeBy = {};
  for (const m of [...home, ...away]) {
    drunk[m.id] = m.drunk;
    throwsBy[m.id] = 0;
    madeBy[m.id] = 0;
    delete m.drunk;
  }
  const makeCups = (side) => rackPositions(side, 10).map((p, i) => ({ id: i, x: p.x, y: p.y, alive: true }));
  const first = rules.firstSide === 'away' ? 'away' : 'home';

  const state = {
    seed,
    rng: (seed ^ 0x9e3779b9) >>> 0,
    phase: 'playing', // 'playing' | 'over'
    playerId,
    teams: { home, away },
    cups: { home: makeCups('home'), away: makeCups('away') },
    cupsLeft: { home: 10, away: 10 },
    score: { home: 0, away: 0 }, // cups sunk by each side
    turn: {
      number: 1,
      side: first,
      throwerIndex: 0,
      throwerId: (first === 'home' ? home : away)[0].id,
      ballsLeft: rules.ballsPerTurn,
      madeThisTurn: 0,
    },
    drunk,
    reracksDone: { home: 0, away: 0 },
    nextDrinker: { home: 0, away: 0 },
    stats: {
      throws: 0,
      throwsBy,
      madeBy,
      bounceShots: { home: 0, away: 0 },
      ballsBack: { home: 0, away: 0 },
      bounceShotsBy: {},
    },
    lastShot: null,
    winner: null,
  };

  const aliveCups = () => {
    const out = [];
    for (const side of ['home', 'away']) {
      state.cups[side].forEach((c, index) => {
        if (c.alive) out.push({ x: c.x, y: c.y, side, index });
      });
    }
    return out;
  };

  function currentThrower() {
    const t = state.turn;
    const team = state.teams[t.side];
    const m = team[t.throwerIndex];
    return { id: m.id, name: m.name, skill: m.skill, isPlayer: m.isPlayer, side: t.side, index: t.throwerIndex, drunk: state.drunk[m.id] };
  }

  function currentOrigin() {
    const t = state.turn;
    return throwOrigin(t.side, t.throwerIndex, state.teams[t.side].length);
  }

  function rerackIfDue(side) {
    const left = state.cupsLeft[side];
    if (left <= 0) return false;
    let due = false;
    while (state.reracksDone[side] < rules.rerackAt.length && left <= rules.rerackAt[state.reracksDone[side]]) {
      state.reracksDone[side]++;
      due = true;
    }
    if (!due) return false;
    const slots = rackPositions(side, left);
    if (slots.length !== left) return false;
    const order = (a, b) => a.y - b.y || a.x - b.x;
    const standing = state.cups[side].filter((c) => c.alive).sort(order);
    slots.sort(order);
    standing.forEach((c, i) => {
      c.x = slots[i].x;
      c.y = slots[i].y;
    });
    return true;
  }

  function classifyMiss(sim, side) {
    const target = otherSide(side);
    if (sim.made) return 'own_cup';
    if (sim.rimSides[target]) return 'rim_out';
    if (sim.wallSides[target]) return 'off_cup';
    if (sim.rimSides[side] || sim.wallSides[side]) return 'short';
    const standing = state.cups[target].filter((c) => c.alive);
    const fwd = (p) => (side === 'home' ? p.y : T_LEN - p.y);
    const front = Math.min(...standing.map((c) => fwd(c))) - RIM_R;
    const back = Math.max(...standing.map((c) => fwd(c))) + RIM_R;
    const p = sim.firstContact || sim.end;
    const f = fwd(p);
    if (f < front) return Math.abs(p.x) > HALF_W && f > 0 ? 'wide' : 'short';
    if (f > back) return 'long';
    return 'wide';
  }

  /**
   * The current thrower throws. params = { speed (m/s), elevationDeg, yawDeg }
   * (yaw positive = to the thrower's right). options.noise adds seeded release
   * noise that grows with the thrower's drunk level.
   */
  function throwBall(params = {}, options = {}) {
    if (state.phase === 'over') return null;
    const turn = state.turn;
    const side = turn.side;
    const targetSide = otherSide(side);
    const team = state.teams[side];
    const thrower = team[turn.throwerIndex];
    let p = {
      speed: Number(params.speed) || 0,
      elevationDeg: Number(params.elevationDeg) || 0,
      yawDeg: Number(params.yawDeg) || 0,
    };
    if (options.noise) p = drunkNoise(p, state.drunk[thrower.id] || 0, state);
    p.speed = clamp(p.speed, 0, MAX_SPEED);
    p.elevationDeg = clamp(p.elevationDeg, -45, 85);
    p.yawDeg = clamp(p.yawDeg, -75, 75);

    const origin = currentOrigin();
    const dir = side === 'home' ? 1 : -1;
    const ce = Math.cos(p.elevationDeg * DEG);
    const velocity = {
      x: p.speed * ce * Math.sin(p.yawDeg * DEG) * dir,
      y: p.speed * ce * Math.cos(p.yawDeg * DEG) * dir,
      z: p.speed * Math.sin(p.elevationDeg * DEG),
    };
    const sim = simulateBall(origin, velocity, aliveCups());
    const made = !!sim.made && sim.made.side === targetSide;
    const bounced = sim.bounces > 0;
    const outcome = made ? (bounced ? 'bounce_made' : 'made') : classifyMiss(sim, side);

    const result = {
      by: thrower.id,
      byName: thrower.name,
      side,
      targetSide,
      made,
      cupIndex: made ? sim.made.index : -1,
      bounced,
      rimHit: sim.rimSides[targetSide],
      cupHit: sim.wallSides[targetSide],
      outcome,
      path: sim.path,
      landed: made ? { x: sim.end.x, y: sim.end.y, z: sim.end.z } : { ...(sim.firstContact || sim.end) },
      events: sim.events,
      duration: sim.path[sim.path.length - 1].t,
      origin,
      params: p,
      cupsRemoved: [],
      drinks: [],
      rerack: false,
      ballsBack: false,
      turnOver: false,
      gameOver: false,
      winner: null,
      cupsLeft: null,
    };
    if (result.landed.t !== undefined) delete result.landed.t;

    state.stats.throws++;
    state.stats.throwsBy[thrower.id]++;

    if (made) {
      state.stats.madeBy[thrower.id]++;
      turn.madeThisTurn++;
      const rack = state.cups[targetSide];
      const hit = rack[sim.made.index];
      hit.alive = false;
      result.cupsRemoved.push(sim.made.index);
      if (bounced) {
        state.stats.bounceShots[side]++;
        state.stats.bounceShotsBy[thrower.id] = (state.stats.bounceShotsBy[thrower.id] || 0) + 1;
        if (rules.bounceRemovesTwo) {
          // the extra cup is "thrower's choice": taken automatically as the nearest one left
          let extra = -1;
          let best = Infinity;
          rack.forEach((c, i) => {
            if (!c.alive) return;
            const d = Math.hypot(c.x - hit.x, c.y - hit.y);
            if (d < best - 1e-9) {
              best = d;
              extra = i;
            }
          });
          if (extra >= 0) {
            rack[extra].alive = false;
            result.cupsRemoved.push(extra);
          }
        }
      }
      const n = result.cupsRemoved.length;
      state.cupsLeft[targetSide] -= n;
      state.score[side] += n;
      const drinkers = state.teams[targetSide];
      for (let i = 0; i < n; i++) {
        const who = drinkers[state.nextDrinker[targetSide] % drinkers.length];
        state.nextDrinker[targetSide]++;
        state.drunk[who.id] = clamp((state.drunk[who.id] || 0) + rules.drinkPerCup, 0, 100);
        result.drinks.push({ id: who.id, name: who.name, drunk: state.drunk[who.id] });
      }
      if (state.cupsLeft[targetSide] <= 0) {
        state.phase = 'over';
        state.winner = side;
        result.gameOver = true;
        result.winner = side;
      } else {
        result.rerack = rerackIfDue(targetSide);
      }
    }

    turn.ballsLeft--;
    if (!result.gameOver) {
      if (turn.ballsLeft <= 0) {
        if (rules.ballsBack && turn.madeThisTurn >= rules.ballsPerTurn) {
          result.ballsBack = true;
          state.stats.ballsBack[side]++;
          turn.ballsLeft = rules.ballsPerTurn;
          turn.madeThisTurn = 0;
          turn.throwerIndex = 0;
        } else {
          result.turnOver = true;
          turn.number++;
          turn.side = targetSide;
          turn.throwerIndex = 0;
          turn.ballsLeft = rules.ballsPerTurn;
          turn.madeThisTurn = 0;
        }
      } else {
        turn.throwerIndex = (turn.throwerIndex + 1) % team.length;
      }
      turn.throwerId = state.teams[turn.side][turn.throwerIndex].id;
    }

    result.cupsLeft = { home: state.cupsLeft.home, away: state.cupsLeft.away };
    state.lastShot = {
      by: result.by,
      side,
      made,
      bounced,
      rimHit: result.rimHit,
      cupIndex: result.cupIndex,
      cupsRemoved: [...result.cupsRemoved],
      outcome,
      ballsBack: result.ballsBack,
      rerack: result.rerack,
      landed: { ...result.landed },
    };
    return result;
  }

  /** Exact launch parameters for the current thrower to drop the ball into a cup. */
  function solveThrow({ cupIndex, bounce = false, elevationDeg = null } = {}) {
    const turn = state.turn;
    const targetSide = otherSide(turn.side);
    const cup = state.cups[targetSide][cupIndex];
    if (!cup || !cup.alive) return null;
    const origin = currentOrigin();
    const dir = turn.side === 'home' ? 1 : -1;
    const fx = (cup.x - origin.x) * dir;
    const fy = (cup.y - origin.y) * dir;
    const elev = elevationDeg == null ? (bounce ? 34 : 42) : elevationDeg;
    const speed = solveSpeed(Math.hypot(fx, fy), elev, { z0: origin.z, bounces: bounce ? 1 : 0 });
    if (speed == null) return null;
    return { speed, elevationDeg: elev, yawDeg: Math.atan2(fx, fy) / DEG };
  }

  /** Picks a cup and a throw for the current thrower, with skill/drunk error. */
  function planAiThrow() {
    const turn = state.turn;
    const me = currentThrower();
    const targetSide = otherSide(turn.side);
    const rack = state.cups[targetSide];
    const standing = [];
    rack.forEach((c, i) => {
      if (c.alive) standing.push(i);
    });
    if (!standing.length) return null;
    const fwd = (c) => (turn.side === 'home' ? c.y : T_LEN - c.y);

    // Prefer cups with neighbours: a near miss still has somewhere to go.
    const crowd = (i) => {
      let n = 0;
      for (const j of standing) {
        if (j !== i && Math.hypot(rack[i].x - rack[j].x, rack[i].y - rack[j].y) < CUP_SPACING * 1.2) n++;
      }
      return n;
    };
    const wantsBounce = standing.length >= 2 && nextRandom(state) < rules.aiBounceChance * (0.5 + me.skill);
    let cupIndex;
    if (wantsBounce) {
      cupIndex = standing.reduce((a, b) => (fwd(rack[b]) < fwd(rack[a]) - 1e-9 ? b : a));
    } else if (nextRandom(state) < 0.35 + 0.6 * me.skill) {
      let best = -1;
      let pool = [];
      for (const i of standing) {
        const n = crowd(i);
        if (n > best) {
          best = n;
          pool = [i];
        } else if (n === best) pool.push(i);
      }
      cupIndex = pool[Math.floor(nextRandom(state) * pool.length)];
    } else {
      cupIndex = standing[Math.floor(nextRandom(state) * standing.length)];
    }

    const elevationDeg = wantsBounce ? 32 + nextRandom(state) * 5 : 38 + nextRandom(state) * 9;
    let aim = solveThrow({ cupIndex, bounce: wantsBounce, elevationDeg });
    let bounce = wantsBounce;
    if (!aim) {
      bounce = false;
      aim = solveThrow({ cupIndex, bounce: false, elevationDeg: 42 }) || { speed: 5.5, elevationDeg: 42, yawDeg: 0 };
    }
    const s = aiErrorScale(me.skill, me.drunk) * rules.aiError * (bounce ? 1.15 : 1);
    return {
      cupIndex,
      bounce,
      aim,
      errorScale: s,
      params: {
        speed: aim.speed * (1 + nextGaussian(state) * 0.0075 * s),
        elevationDeg: aim.elevationDeg + nextGaussian(state) * 0.9 * s,
        yawDeg: aim.yawDeg + nextGaussian(state) * 0.5 * s,
      },
    };
  }

  /** The current thrower throws as an AI (also usable to auto-play the player). */
  function aiThrow() {
    if (state.phase === 'over') return null;
    const plan = planAiThrow();
    if (!plan) return null;
    const result = throwBall(plan.params);
    result.ai = { targetCup: plan.cupIndex, bounceAttempt: plan.bounce };
    return result;
  }

  return {
    get state() {
      return state;
    },
    rules,
    throwBall,
    aiThrow,
    planAiThrow,
    solveThrow,
    currentThrower,
    currentOrigin,
    isOver: () => state.phase === 'over',
    snapshot: () => JSON.parse(JSON.stringify(state)),
  };
}

// ===========================================================================
// Part 2 - browser layer (Canvas 2D, pointer + keyboard, optional WebAudio)
// Nothing below runs at import time, so the module stays importable in Node.
// ===========================================================================

const C_BG = '#0b0d14';
const C_PANEL = '#141826';
const C_TEAL = '#2de2e6';
const C_PINK = '#ff3d9a';
const C_AMBER = '#ffb347';
const C_TEXT = '#e9ecf5';

const FLICK_REF = 2.6; // a "medium flick" releases at this many view-heights per second
const PLAYER_ASSIST = 0.3; // aim assist when sober; fades out as the player gets drunk
const YAW_GAIN = 0.8; // 1 = the ball leaves exactly along the on-screen flick direction
const AI_PAUSE = 0.55; // seconds before an AI throw
const AI_RATE = 1.2; // AI throws play back slightly faster than the player's own
const BALL_DRAW = 1.3; // the ball is drawn a little larger than life so it reads at distance
const BULB = { x: -0.78, y: 2.0, z: 2.06 };

const CSS = `
.kh-bp{position:relative;width:100%;height:100%;min-height:280px;overflow:hidden;background:${C_BG};color:${C_TEXT};font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;font-size:13px;line-height:1.25;-webkit-user-select:none;user-select:none;outline:none;-webkit-tap-highlight-color:transparent}
.kh-bp *,.kh-bp *::before,.kh-bp *::after{box-sizing:border-box}
.kh-bp:focus-visible{box-shadow:inset 0 0 0 2px rgba(45,226,230,.3)}
.kh-bp [hidden]{display:none!important}
.kh-bp .kh-bp-canvas{position:absolute;left:0;top:0;width:100%;height:100%;display:block;touch-action:none}
.kh-bp .kh-bp-hud{position:absolute;left:0;top:0;right:0;bottom:0;pointer-events:none}
.kh-bp .kh-bp-team{position:absolute;top:10px;width:min(46%,214px);padding:7px 11px 8px;background:rgba(20,24,38,.88);border:1px solid rgba(233,236,245,.09);border-radius:12px}
.kh-bp .kh-bp-team-home{left:10px;box-shadow:inset 3px 0 0 ${C_TEAL}}
.kh-bp .kh-bp-team-away{right:10px;text-align:right;box-shadow:inset -3px 0 0 ${C_PINK}}
.kh-bp .kh-bp-team-tag{font-size:10px;letter-spacing:.14em;text-transform:uppercase;color:rgba(233,236,245,.55)}
.kh-bp .kh-bp-team-names{font-weight:650;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:1px}
.kh-bp .kh-bp-team-cups{display:flex;align-items:center;gap:3px;margin-top:5px}
.kh-bp .kh-bp-team-away .kh-bp-team-cups{justify-content:flex-end}
.kh-bp .kh-bp-pip{flex:none;width:8px;height:10px;border-radius:1px 1px 3px 3px;background:#e8323a;box-shadow:inset 0 2px 0 rgba(255,255,255,.8)}
.kh-bp .kh-bp-pip-gone{background:rgba(233,236,245,.13);box-shadow:none}
.kh-bp .kh-bp-count{flex:none;font-weight:750;font-variant-numeric:tabular-nums;min-width:1.5em;text-align:center}
.kh-bp .kh-bp-turn{position:absolute;left:50%;top:10px;transform:translateX(-50%);display:flex;align-items:center;gap:8px;padding:6px 13px;background:rgba(20,24,38,.92);border:1px solid rgba(233,236,245,.14);border-radius:999px;white-space:nowrap;font-weight:650;max-width:calc(100% - 20px)}
.kh-bp.kh-bp-compact .kh-bp-turn{top:78px}
.kh-bp .kh-bp-turn[data-side=home]{border-color:rgba(45,226,230,.6)}
.kh-bp .kh-bp-turn[data-side=away]{border-color:rgba(255,61,154,.6)}
.kh-bp:not(.kh-bp-compact) .kh-bp-turn{max-width:calc(100% - 468px)}
.kh-bp .kh-bp-turn-name{min-width:0;overflow:hidden;text-overflow:ellipsis}
.kh-bp .kh-bp-balls{display:flex;gap:4px;flex:none}
.kh-bp .kh-bp-ball{width:10px;height:10px;border-radius:50%;background:#f6f7fb;box-shadow:inset -2px -2px 0 rgba(0,0,0,.2)}
.kh-bp .kh-bp-ball-spent{background:transparent;box-shadow:inset 0 0 0 1.5px rgba(233,236,245,.32)}
.kh-bp .kh-bp-callout{position:absolute;left:50%;top:62%;width:max-content;max-width:94%;transform:translate(-50%,-50%) scale(.92);text-align:center;opacity:0;transition:opacity .16s ease,transform .16s ease;text-shadow:0 2px 16px rgba(0,0,0,.85),0 0 2px rgba(0,0,0,.6)}
.kh-bp .kh-bp-callout.kh-bp-show{opacity:1;transform:translate(-50%,-50%) scale(1)}
.kh-bp .kh-bp-callout-main{font-size:34px;font-weight:850;letter-spacing:.03em;white-space:nowrap}
.kh-bp .kh-bp-callout-extra{font-size:22px;font-weight:850;letter-spacing:.06em;color:${C_AMBER};white-space:nowrap}
.kh-bp .kh-bp-callout-sub{font-size:13px;font-weight:600;margin-top:3px;color:rgba(233,236,245,.88)}
.kh-bp.kh-bp-compact .kh-bp-callout-main{font-size:27px}
.kh-bp.kh-bp-compact .kh-bp-callout-extra{font-size:18px}
.kh-bp .kh-bp-buzz{position:absolute;left:10px;bottom:10px;display:flex;align-items:center;gap:7px;padding:6px 10px;background:rgba(20,24,38,.88);border:1px solid rgba(233,236,245,.09);border-radius:10px;font-size:12px}
.kh-bp .kh-bp-buzz-label{color:rgba(233,236,245,.7)}
.kh-bp .kh-bp-buzz-bar{width:72px;height:7px;border-radius:4px;background:rgba(233,236,245,.13);overflow:hidden}
.kh-bp .kh-bp-buzz-fill{height:100%;width:0;background:linear-gradient(90deg,${C_TEAL},${C_AMBER} 55%,${C_PINK});background-size:72px 100%;transition:width .4s ease}
.kh-bp .kh-bp-buzz-val{font-variant-numeric:tabular-nums;font-weight:700;min-width:1.7em;text-align:right}
.kh-bp .kh-bp-btn{pointer-events:auto;font:inherit;font-weight:700;color:${C_TEXT};background:rgba(20,24,38,.94);border:1px solid rgba(233,236,245,.24);border-radius:10px;padding:8px 14px;cursor:pointer}
.kh-bp .kh-bp-btn:hover{border-color:${C_TEAL}}
.kh-bp .kh-bp-btn:focus-visible{outline:2px solid ${C_TEAL};outline-offset:2px}
.kh-bp .kh-bp-btn-primary{background:${C_TEAL};border-color:${C_TEAL};color:${C_BG}}
.kh-bp .kh-bp-btn-primary:hover{border-color:${C_TEXT}}
.kh-bp .kh-bp-skip{position:absolute;right:10px;bottom:10px}
.kh-bp .kh-bp-end{position:absolute;left:0;top:0;right:0;bottom:0;display:flex;align-items:center;justify-content:center;background:rgba(11,13,20,.74);padding:16px}
.kh-bp .kh-bp-end-card{width:min(100%,340px);background:${C_PANEL};border:1px solid rgba(233,236,245,.13);border-radius:16px;padding:20px 20px 18px;text-align:center;box-shadow:0 18px 60px rgba(0,0,0,.55)}
.kh-bp .kh-bp-end-title{font-size:25px;font-weight:850;letter-spacing:.01em;overflow-wrap:anywhere}
.kh-bp .kh-bp-end-sub{margin-top:4px;color:rgba(233,236,245,.76)}
.kh-bp .kh-bp-end-stats{display:grid;grid-template-columns:1fr auto;gap:6px 14px;margin:16px 0 18px;text-align:left}
.kh-bp .kh-bp-end-stats dt{color:rgba(233,236,245,.72)}
.kh-bp .kh-bp-end-stats dd{margin:0;font-weight:700;font-variant-numeric:tabular-nums;text-align:right}
.kh-bp .kh-bp-end-actions{display:flex;gap:10px}
.kh-bp .kh-bp-end-actions .kh-bp-btn{flex:1}
`;

const styleHosts = new WeakMap();

function acquireStyle(root, doc) {
  const scope = typeof root.getRootNode === 'function' ? root.getRootNode() : doc;
  const host = scope && scope.nodeType === 11 ? scope : doc.head || doc.documentElement;
  let entry = styleHosts.get(host);
  if (!entry) {
    const tag = doc.createElement('style');
    tag.setAttribute('data-kh-bp', '');
    tag.textContent = CSS;
    host.appendChild(tag);
    entry = { tag, refs: 0 };
    styleHosts.set(host, entry);
  }
  entry.refs++;
  return () => {
    entry.refs--;
    if (entry.refs <= 0) {
      entry.tag.remove();
      styleHosts.delete(host);
    }
  };
}

function createAudio(win) {
  let ac = null;
  let out = null;
  let dead = false;
  const unlock = () => {
    if (dead) return;
    try {
      if (!ac) {
        const AC = win.AudioContext || win.webkitAudioContext;
        if (!AC) {
          dead = true;
          return;
        }
        ac = new AC();
        out = ac.createGain();
        out.gain.value = 0.15;
        out.connect(ac.destination);
      }
      if (ac.state === 'suspended') {
        const p = ac.resume();
        if (p && p.catch) p.catch(() => {});
      }
    } catch {
      dead = true;
      ac = null;
    }
  };
  const tone = (freq, dur, o = {}) => {
    if (!ac || dead || ac.state !== 'running') return;
    try {
      const t0 = ac.currentTime + (o.delay || 0);
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = o.type || 'sine';
      osc.frequency.setValueAtTime(freq, t0);
      if (o.to) osc.frequency.exponentialRampToValueAtTime(o.to, t0 + dur);
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.exponentialRampToValueAtTime(o.vol || 0.5, t0 + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(gain);
      gain.connect(out);
      osc.start(t0);
      osc.stop(t0 + dur + 0.03);
    } catch {
      /* audio is a nicety */
    }
  };
  const play = (name) => {
    if (name === 'throw') tone(300, 0.1, { type: 'triangle', vol: 0.3, to: 560 });
    else if (name === 'bounce') tone(1040, 0.05, { type: 'square', vol: 0.22, to: 760 });
    else if (name === 'rim') tone(1500, 0.04, { type: 'triangle', vol: 0.3, to: 1150 });
    else if (name === 'wall') tone(620, 0.05, { type: 'triangle', vol: 0.25, to: 480 });
    else if (name === 'floor') tone(420, 0.05, { type: 'square', vol: 0.12, to: 300 });
    else if (name === 'cup') {
      tone(520, 0.09, { vol: 0.5, to: 330 });
      tone(660, 0.16, { vol: 0.4, delay: 0.07, to: 990 });
    } else if (name === 'back') {
      [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.12, { type: 'triangle', vol: 0.4, delay: 0.12 + i * 0.08 }));
    } else if (name === 'win') {
      [523, 659, 784, 1047, 1319].forEach((f, i) => tone(f, 0.18, { type: 'triangle', vol: 0.45, delay: i * 0.1 }));
    } else if (name === 'lose') {
      [440, 392, 330, 262].forEach((f, i) => tone(f, 0.2, { type: 'triangle', vol: 0.35, delay: i * 0.13 }));
    } else if (name === 'tick') tone(880, 0.03, { type: 'square', vol: 0.1 });
  };
  const close = () => {
    try {
      if (ac && ac.close) {
        const p = ac.close();
        if (p && p.catch) p.catch(() => {});
      }
    } catch {
      /* ignore */
    }
    ac = null;
    dead = true;
  };
  return { unlock, play, close };
}

function isPlayable(c) {
  if (!c || c.id == null) return false;
  if (c.playable === false || c.human === false) return false;
  if (typeof c.rig === 'string' && /dog|quadruped|pet/i.test(c.rig)) return false;
  if (Array.isArray(c.roles) && c.roles.includes('house_pet')) return false;
  return true;
}

/** Chooses a teammate and opponents from ctx.cast: 2v2 if three other people are around, else 1v1. */
export function pickTeams(ctx, seed) {
  const c = ctx || {};
  const player = { id: String(c.player?.id ?? 'player'), name: String(c.player?.name ?? 'You') };
  const seen = new Set([player.id]);
  const pool = [];
  for (const m of Array.isArray(c.cast) ? c.cast : []) {
    if (!isPlayable(m)) continue;
    const id = String(m.id);
    if (seen.has(id)) continue;
    seen.add(id);
    const entry = { id, name: String(m.name ?? id), group: m.group };
    if (Number.isFinite(m.skill)) entry.skill = m.skill;
    if (Number.isFinite(m.drunk)) entry.drunk = m.drunk;
    pool.push(entry);
  }
  const rnd = mulberry32((seed ^ 0x51ed270b) >>> 0);
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  const take = (id) => {
    const i = pool.findIndex((m) => m.id === String(id));
    return i >= 0 ? pool.splice(i, 1)[0] : null;
  };
  const strip = (m) => {
    const out = { ...m };
    delete out.group;
    return out;
  };
  const wantedOpp = (Array.isArray(c.opponents) ? c.opponents : []).map(take).filter(Boolean).slice(0, 2);
  const wantedMate = c.teammate != null ? take(c.teammate) : null;
  const myGroup = c.player?.group ?? (Array.isArray(c.cast) ? c.cast.find((m) => m && String(m.id) === player.id)?.group : undefined);

  const home = [player];
  const away = [...wantedOpp];
  const others = pool.length + away.length + (wantedMate ? 1 : 0);
  if (others >= 3) {
    let mate = wantedMate;
    if (!mate) {
      const i = myGroup == null ? -1 : pool.findIndex((m) => m.group === myGroup);
      mate = pool.splice(i >= 0 ? i : 0, 1)[0];
    }
    home.push(mate);
    while (away.length < 2 && pool.length) away.push(pool.shift());
  } else {
    if (wantedMate) pool.unshift(wantedMate); // not enough people for 2v2: they can be the opponent instead
    if (!away.length) away.push(pool.shift() || { id: 'guest', name: 'Guest' });
    away.length = 1;
  }
  return { home: home.map(strip), away: away.map(strip) };
}

function el(doc, tag, cls, text) {
  const node = doc.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

const easeInOut = (t) => {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
};

function rgba(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

// --- camera -----------------------------------------------------------------

function makeView(W, H, compact) {
  const cam = { x: 0, y: -3.5, z: 2.85 };
  const look = { x: 0, y: 1.6, z: 0.85 };
  const ly = look.y - cam.y;
  const lz = look.z - cam.z;
  const len = Math.hypot(ly, lz);
  const fy = ly / len;
  const fz = lz / len;
  const uy = -fz;
  const uz = fy;
  const raw = (p) => {
    const ry = p.y - cam.y;
    const rz = p.z - cam.z;
    const depth = ry * fy + rz * fz;
    return { u: p.x / depth, v: (ry * uy + rz * uz) / depth, depth };
  };
  const safe = compact ? { l: 6, r: W - 6, t: 108, b: H - 12 } : { l: 6, r: W - 6, t: 50, b: H - 10 };
  const farY = T_LEN + 0.8;
  const key = [
    { x: 0, y: farY, z: 1.96 }, // head + name label
    { x: BULB.x, y: BULB.y, z: BULB.z + 0.06 },
    { x: 0, y: -HAND_BACK, z: HAND_Z - 0.2 }, // hand under the ball
    { x: HALF_W + 0.1, y: 0, z: T_H },
    { x: -(HALF_W + 0.1), y: 0, z: T_H },
    { x: 0.62, y: farY, z: 1.4 },
    { x: -0.62, y: farY, z: 1.4 },
  ];
  let umax = 0;
  let vmin = Infinity;
  let vmax = -Infinity;
  for (const p of key) {
    const r = raw(p);
    umax = Math.max(umax, Math.abs(r.u));
    vmin = Math.min(vmin, r.v);
    vmax = Math.max(vmax, r.v);
  }
  const availH = Math.max(120, safe.b - safe.t);
  const availW = Math.max(120, safe.r - safe.l);
  const F = Math.min(availH / (vmax - vmin), availW / (2 * umax));
  const cx = W / 2;
  const cy = safe.t + (availH - F * (vmax - vmin)) / 2 + F * vmax;
  const project = (p) => {
    const ry = p.y - cam.y;
    const rz = p.z - cam.z;
    const depth = ry * fy + rz * fz;
    const d = Math.max(depth, 0.05);
    const dist = Math.hypot(p.x - cam.x, ry, rz) || 1;
    return { x: cx + (F * p.x) / d, y: cy - (F * (ry * uy + rz * uz)) / d, s: F / d, depth, q: Math.abs(rz) / dist };
  };
  return { W, H, F, cx, cy, cam, project, safe, compact };
}

// --- static backdrop ----------------------------------------------------------

function paintBackdrop(g, V) {
  const { W, H, project: P } = V;
  const rnd = mulberry32(20241);
  const BACK = 6.0;
  const WALL = 3.4;
  const TOP = 3.3;
  const NEAR = -1.7;
  const trace = (pts) => {
    g.beginPath();
    pts.forEach((p, i) => {
      const s = P(p);
      if (i) g.lineTo(s.x, s.y);
      else g.moveTo(s.x, s.y);
    });
    g.closePath();
  };
  const line = (a, b) => {
    const p = P(a);
    const q = P(b);
    g.beginPath();
    g.moveTo(p.x, p.y);
    g.lineTo(q.x, q.y);
    g.stroke();
  };
  const floorEllipse = (x, y, rx, ry, fill) => {
    const c = P({ x, y, z: 0 });
    g.fillStyle = fill;
    g.beginPath();
    g.ellipse(c.x, c.y, rx * c.s, ry * c.s * c.q, 0, 0, Math.PI * 2);
    g.fill();
  };
  const glow = (x, y, r, color, a) => {
    const gr = g.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, rgba(color, a));
    gr.addColorStop(1, rgba(color, 0));
    g.fillStyle = gr;
    g.fillRect(x - r, y - r, r * 2, r * 2);
  };
  const box = (x0, x1, y0, y1, z0, z1, cTop, cFront, cSide) => {
    const sx = x0 > 0 ? x0 : x1; // the side face turned towards the middle of the garage
    if ((x0 > 0 || x1 < 0) && cSide) {
      trace([{ x: sx, y: y0, z: z0 }, { x: sx, y: y1, z: z0 }, { x: sx, y: y1, z: z1 }, { x: sx, y: y0, z: z1 }]);
      g.fillStyle = cSide;
      g.fill();
    }
    trace([{ x: x0, y: y0, z: z0 }, { x: x1, y: y0, z: z0 }, { x: x1, y: y0, z: z1 }, { x: x0, y: y0, z: z1 }]);
    g.fillStyle = cFront;
    g.fill();
    trace([{ x: x0, y: y0, z: z1 }, { x: x1, y: y0, z: z1 }, { x: x1, y: y1, z: z1 }, { x: x0, y: y1, z: z1 }]);
    g.fillStyle = cTop;
    g.fill();
  };

  g.fillStyle = C_BG;
  g.fillRect(0, 0, W, H);

  // concrete floor
  const farLine = P({ x: 0, y: BACK, z: 0 }).y;
  const fg = g.createLinearGradient(0, farLine, 0, H);
  fg.addColorStop(0, '#131621');
  fg.addColorStop(0.5, '#1b1f2e');
  fg.addColorStop(1, '#161a28');
  g.fillStyle = fg;
  g.fillRect(0, farLine - 1, W, H - farLine + 1);

  // warm pool under the bulb
  {
    const c = P({ x: BULB.x * 0.6, y: BULB.y - 0.2, z: 0 });
    g.save();
    g.translate(c.x, c.y);
    g.scale(1, Math.max(0.2, c.q));
    const r = 3.3 * c.s;
    const gr = g.createRadialGradient(0, 0, 0, 0, 0, r);
    gr.addColorStop(0, rgba(C_AMBER, 0.2));
    gr.addColorStop(0.55, rgba(C_AMBER, 0.07));
    gr.addColorStop(1, rgba(C_AMBER, 0));
    g.fillStyle = gr;
    g.fillRect(-r, -r, r * 2, r * 2);
    g.restore();
  }

  // speckle, joints, stains
  for (let i = 0; i < 460; i++) {
    const p = P({ x: (rnd() * 2 - 1) * WALL, y: NEAR + rnd() * (BACK - NEAR), z: 0 });
    const light = rnd() < 0.5;
    const r = (0.005 + rnd() * 0.011) * p.s;
    if (p.depth < 0.6) continue;
    g.fillStyle = light ? 'rgba(255,255,255,.05)' : 'rgba(0,0,0,.2)';
    g.fillRect(p.x, p.y, Math.max(1, r * 2), Math.max(1, r));
  }
  g.lineWidth = 1.5;
  for (const y of [-0.95, 1.85, 4.35]) {
    g.strokeStyle = 'rgba(3,5,9,.6)';
    line({ x: -WALL, y, z: 0 }, { x: WALL, y, z: 0 });
  }
  for (const x of [-1.8, 1.8]) {
    g.strokeStyle = 'rgba(3,5,9,.5)';
    line({ x, y: NEAR, z: 0 }, { x, y: BACK, z: 0 });
  }
  floorEllipse(-1.2, 0.6, 0.36, 0.22, 'rgba(0,0,0,.2)');
  floorEllipse(-1.05, 0.75, 0.16, 0.1, 'rgba(0,0,0,.16)');
  floorEllipse(1.45, 2.7, 0.22, 0.15, 'rgba(0,0,0,.15)');

  // shadow of the table on the floor
  trace([
    { x: -HALF_W - 0.05, y: 0.02, z: 0 },
    { x: HALF_W + 0.22, y: 0.02, z: 0 },
    { x: HALF_W + 0.22, y: T_LEN + 0.06, z: 0 },
    { x: -HALF_W - 0.05, y: T_LEN + 0.06, z: 0 },
  ]);
  g.fillStyle = 'rgba(0,0,0,.34)';
  g.fill();

  // walls
  const wallTop = P({ x: 0, y: BACK, z: TOP }).y;
  g.fillStyle = '#0a0c12';
  g.fillRect(0, 0, W, Math.max(0, wallTop));
  trace([{ x: -WALL, y: BACK, z: 0 }, { x: WALL, y: BACK, z: 0 }, { x: WALL, y: BACK, z: TOP }, { x: -WALL, y: BACK, z: TOP }]);
  const wg = g.createLinearGradient(0, farLine, 0, wallTop);
  wg.addColorStop(0, '#171b2b');
  wg.addColorStop(1, '#0e111b');
  g.fillStyle = wg;
  g.fill();
  for (const sgn of [-1, 1]) {
    trace([
      { x: sgn * WALL, y: BACK, z: 0 },
      { x: sgn * WALL, y: BACK, z: TOP },
      { x: sgn * WALL, y: NEAR, z: TOP },
      { x: sgn * WALL, y: NEAR, z: 0 },
    ]);
    g.fillStyle = sgn < 0 ? '#121522' : '#10131e';
    g.fill();
  }

  // sectional garage door on the back wall
  const DOOR_W = 2.55;
  const DOOR_H = 2.45;
  trace([{ x: -DOOR_W, y: BACK, z: 0 }, { x: DOOR_W, y: BACK, z: 0 }, { x: DOOR_W, y: BACK, z: DOOR_H }, { x: -DOOR_W, y: BACK, z: DOOR_H }]);
  const dg = g.createLinearGradient(0, farLine, 0, P({ x: 0, y: BACK, z: DOOR_H }).y);
  dg.addColorStop(0, '#202639');
  dg.addColorStop(1, '#161b2a');
  g.fillStyle = dg;
  g.fill();
  g.lineWidth = 1;
  for (let k = 1; k * 0.49 < DOOR_H; k++) {
    g.strokeStyle = 'rgba(0,0,0,.42)';
    line({ x: -DOOR_W, y: BACK, z: k * 0.49 }, { x: DOOR_W, y: BACK, z: k * 0.49 });
    g.strokeStyle = 'rgba(255,255,255,.05)';
    line({ x: -DOOR_W, y: BACK, z: k * 0.49 - 0.02 }, { x: DOOR_W, y: BACK, z: k * 0.49 - 0.02 });
  }
  g.strokeStyle = 'rgba(0,0,0,.22)';
  for (const x of [-1.275, 0, 1.275]) line({ x, y: BACK, z: 0 }, { x, y: BACK, z: DOOR_H });
  g.strokeStyle = 'rgba(0,0,0,.6)';
  g.lineWidth = 2;
  line({ x: -DOOR_W, y: BACK, z: 0 }, { x: -DOOR_W, y: BACK, z: DOOR_H });
  line({ x: DOOR_W, y: BACK, z: 0 }, { x: DOOR_W, y: BACK, z: DOOR_H });
  // light from the bulb washing over the door and the wall
  {
    const c = P({ x: BULB.x, y: BACK, z: 1.5 });
    glow(c.x, c.y, 3.4 * c.s, C_AMBER, 0.13);
  }

  // shelves on the left wall, a surfboard on the right one
  box(-WALL, -WALL + 0.45, 2.3, 4.6, 0, 1.9, '#1d2233', '#151927', '#191e2e');
  g.strokeStyle = 'rgba(0,0,0,.45)';
  g.lineWidth = 1.5;
  for (const z of [0.5, 0.98, 1.45]) line({ x: -WALL + 0.45, y: 2.3, z }, { x: -WALL + 0.45, y: 4.6, z });
  box(-WALL + 0.02, -WALL + 0.44, 2.5, 2.95, 0.5, 0.82, '#3a3044', '#2a2233', '#30283b');
  box(-WALL + 0.02, -WALL + 0.44, 3.3, 3.9, 0.98, 1.3, '#27384a', '#1b2836', '#213040');
  {
    const a = P({ x: WALL - 0.12, y: 4.7, z: 0.05 });
    const b = P({ x: WALL - 0.02, y: 4.7, z: 2.15 });
    const w = 0.26 * a.s;
    g.save();
    g.translate((a.x + b.x) / 2, (a.y + b.y) / 2);
    g.rotate(Math.atan2(b.y - a.y, b.x - a.x) + Math.PI / 2);
    const hh = Math.hypot(b.x - a.x, b.y - a.y) / 2;
    g.beginPath();
    g.ellipse(0, 0, w, hh, 0, 0, Math.PI * 2);
    g.fillStyle = '#1f6f78';
    g.fill();
    g.fillStyle = rgba(C_AMBER, 0.75);
    g.fillRect(-w * 0.12, -hh * 0.92, w * 0.24, hh * 1.84);
    g.restore();
  }

  // cooler with a teal lid
  floorEllipse(1.5, 3.1, 0.36, 0.1, 'rgba(0,0,0,.25)');
  box(1.2, 1.72, 3.15, 3.5, 0, 0.34, '#1f8e94', '#c8ccd6', '#9fa5b3');
  box(1.18, 1.74, 3.13, 3.52, 0.34, 0.4, '#2de2e6', '#1fb3b8', '#1a9aa0');

  // potted palm
  {
    const px = -1.78;
    const py = 5.35;
    floorEllipse(px, py - 0.05, 0.3, 0.16, 'rgba(0,0,0,.3)');
    const base = P({ x: px, y: py, z: 0 });
    const lip = P({ x: px, y: py, z: 0.36 });
    const s = base.s;
    g.beginPath();
    g.moveTo(base.x - 0.13 * s, base.y);
    g.lineTo(base.x + 0.13 * s, base.y);
    g.lineTo(lip.x + 0.19 * s, lip.y);
    g.lineTo(lip.x - 0.19 * s, lip.y);
    g.closePath();
    g.fillStyle = '#7a4a34';
    g.fill();
    g.lineCap = 'round';
    const fr = [-1.25, -0.9, -0.55, -0.2, 0.15, 0.5, 0.85, 1.2];
    fr.forEach((a, i) => {
      const lenF = (1.0 + 0.25 * Math.sin(i * 2.1)) * s;
      const tipX = lip.x + Math.sin(a) * lenF * 0.75;
      const tipY = lip.y - Math.cos(a) * lenF * 0.72 + Math.abs(a) * lenF * 0.18;
      const ctlX = lip.x + Math.sin(a) * lenF * 0.25;
      const ctlY = lip.y - lenF * 0.95;
      g.strokeStyle = i % 2 ? '#1f6a55' : '#17503f';
      g.lineWidth = Math.max(1.5, 0.045 * s);
      g.beginPath();
      g.moveTo(lip.x, lip.y);
      g.quadraticCurveTo(ctlX, ctlY, tipX, tipY);
      g.stroke();
    });
  }

  // lawn flamingo
  {
    const fx = 1.35;
    const fyy = 5.5;
    floorEllipse(fx, fyy, 0.16, 0.07, 'rgba(0,0,0,.3)');
    const foot = P({ x: fx, y: fyy, z: 0 });
    const body = P({ x: fx, y: fyy, z: 0.48 });
    const head = P({ x: fx - 0.14, y: fyy, z: 0.84 });
    const s = body.s;
    g.strokeStyle = '#c93a7c';
    g.lineWidth = Math.max(1, 0.018 * s);
    g.beginPath();
    g.moveTo(foot.x, foot.y);
    g.lineTo(body.x, body.y);
    g.stroke();
    g.fillStyle = C_PINK;
    g.beginPath();
    g.ellipse(body.x, body.y - 0.03 * s, 0.15 * s, 0.09 * s, -0.15, 0, Math.PI * 2);
    g.fill();
    g.strokeStyle = C_PINK;
    g.lineWidth = Math.max(1.5, 0.035 * s);
    g.lineCap = 'round';
    g.beginPath();
    g.moveTo(body.x - 0.11 * s, body.y - 0.07 * s);
    g.bezierCurveTo(body.x - 0.24 * s, body.y - 0.2 * s, head.x + 0.14 * s, head.y + 0.12 * s, head.x, head.y);
    g.stroke();
    g.beginPath();
    g.arc(head.x, head.y, 0.035 * s, 0, Math.PI * 2);
    g.fill();
    g.strokeStyle = '#1a1c26';
    g.lineWidth = Math.max(1, 0.02 * s);
    g.beginPath();
    g.moveTo(head.x - 0.03 * s, head.y + 0.005 * s);
    g.lineTo(head.x - 0.085 * s, head.y + 0.04 * s);
    g.stroke();
    glow(body.x, body.y, 0.5 * s, C_PINK, 0.1);
  }

  // string lights across the garage door
  {
    const spans = 5;
    const x0 = -2.9;
    const x1 = 2.9;
    const pts = [];
    const N = 60;
    for (let i = 0; i <= N; i++) {
      const f = i / N;
      const sag = Math.abs(Math.sin(f * Math.PI * spans));
      pts.push(P({ x: lerp(x0, x1, f), y: BACK - 0.06, z: 2.0 - 0.3 * sag }));
    }
    g.strokeStyle = 'rgba(6,8,12,.9)';
    g.lineWidth = 1.2;
    g.beginPath();
    pts.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)));
    g.stroke();
    const cols = [C_AMBER, C_PINK, C_AMBER, C_TEAL];
    g.globalCompositeOperation = 'lighter';
    for (let i = 1; i < N; i += 2) {
      const p = pts[i];
      const col = cols[((i - 1) / 2) % cols.length];
      glow(p.x, p.y + 3, Math.max(9, 0.17 * p.s), col, 0.3);
    }
    g.globalCompositeOperation = 'source-over';
    for (let i = 1; i < N; i += 2) {
      const p = pts[i];
      const col = cols[((i - 1) / 2) % cols.length];
      g.fillStyle = col;
      g.beginPath();
      g.arc(p.x, p.y + 3, Math.max(1.6, 0.022 * p.s), 0, Math.PI * 2);
      g.fill();
      g.fillStyle = 'rgba(255,255,255,.8)';
      g.beginPath();
      g.arc(p.x, p.y + 3, Math.max(0.7, 0.009 * p.s), 0, Math.PI * 2);
      g.fill();
    }
  }

  // the bare bulb on its cord
  {
    const b = P(BULB);
    g.strokeStyle = 'rgba(5,6,10,.95)';
    g.lineWidth = 1.5;
    g.beginPath();
    g.moveTo(b.x, 0);
    g.lineTo(b.x, b.y - 0.07 * b.s);
    g.stroke();
    g.fillStyle = '#2a2f40';
    g.fillRect(b.x - 0.022 * b.s, b.y - 0.085 * b.s, 0.044 * b.s, 0.05 * b.s);
    g.globalCompositeOperation = 'lighter';
    glow(b.x, b.y, 1.15 * b.s, C_AMBER, 0.2);
    glow(b.x, b.y, 0.3 * b.s, C_AMBER, 0.55);
    g.globalCompositeOperation = 'source-over';
    g.fillStyle = '#fff3d6';
    g.beginPath();
    g.arc(b.x, b.y, Math.max(3, 0.042 * b.s), 0, Math.PI * 2);
    g.fill();
  }

  // vignette
  const vg = g.createRadialGradient(W / 2, H * 0.52, Math.min(W, H) * 0.3, W / 2, H * 0.52, Math.hypot(W, H) * 0.62);
  vg.addColorStop(0, 'rgba(5,6,10,0)');
  vg.addColorStop(1, 'rgba(5,6,10,.62)');
  g.fillStyle = vg;
  g.fillRect(0, 0, W, H);
}

// --- shared sprite helpers ------------------------------------------------------

function drawBall(g, x, y, r, alpha = 1) {
  g.save();
  g.globalAlpha *= alpha;
  const gr = g.createRadialGradient(x - r * 0.35, y - r * 0.4, r * 0.1, x, y, r);
  gr.addColorStop(0, '#ffffff');
  gr.addColorStop(0.6, '#f0f1f6');
  gr.addColorStop(1, '#b4bacb');
  g.fillStyle = gr;
  g.beginPath();
  g.arc(x, y, r, 0, Math.PI * 2);
  g.fill();
  g.restore();
}

function drawCup(g, V, x, y, lift, alpha) {
  const top = V.project({ x, y, z: RIM_Z + lift });
  const bot = V.project({ x, y, z: T_H + lift });
  const rt = RIM_R * top.s;
  const rb = BASE_R * bot.s;
  const qt = rt * top.q;
  const qb = rb * bot.q;
  g.save();
  g.globalAlpha = alpha;
  // body
  g.beginPath();
  g.moveTo(top.x - rt, top.y);
  g.lineTo(bot.x - rb, bot.y);
  g.ellipse(bot.x, bot.y, rb, qb, 0, Math.PI, 0, true);
  g.lineTo(top.x + rt, top.y);
  g.ellipse(top.x, top.y, rt, qt, 0, 0, Math.PI, true);
  g.closePath();
  const body = g.createLinearGradient(top.x - rt, 0, top.x + rt, 0);
  body.addColorStop(0, '#ff6f5e');
  body.addColorStop(0.3, '#ee3a40');
  body.addColorStop(1, '#8e1328');
  g.fillStyle = body;
  g.fill();
  if (rt > 8) {
    g.strokeStyle = 'rgba(70,0,14,.35)';
    g.lineWidth = 1;
    for (const f of [0.34, 0.6]) {
      const cx = lerp(top.x, bot.x, f);
      const cy = lerp(top.y, bot.y, f);
      g.beginPath();
      g.ellipse(cx, cy, lerp(rt, rb, f), lerp(qt, qb, f), 0, Math.PI, 0, true);
      g.stroke();
    }
  }
  // white inside, a sliver of beer, pale rolled rim
  g.beginPath();
  g.ellipse(top.x, top.y, rt, qt, 0, 0, Math.PI * 2);
  const inner = g.createLinearGradient(0, top.y - qt, 0, top.y + qt);
  inner.addColorStop(0, '#b9aeb2');
  inner.addColorStop(1, '#efe8e4');
  g.fillStyle = inner;
  g.fill();
  g.save();
  g.clip();
  g.fillStyle = '#d9962b';
  g.beginPath();
  g.ellipse(top.x, top.y + qt * 0.95, rt * 0.86, qt * 0.9, 0, 0, Math.PI * 2);
  g.fill();
  g.restore();
  g.strokeStyle = '#fff6f0';
  g.lineWidth = Math.max(1, rt * 0.15);
  g.beginPath();
  g.ellipse(top.x, top.y, rt, qt, 0, 0, Math.PI * 2);
  g.stroke();
  g.restore();
}

function drawLabel(g, text, x, bottom, color, active, maxW) {
  g.save();
  g.font = '600 12px system-ui, -apple-system, "Segoe UI", sans-serif';
  let label = text;
  while (label.length > 3 && g.measureText(label).width > maxW - 16) label = `${label.slice(0, -2).trimEnd()}\u2026`;
  const w = Math.ceil(g.measureText(label).width) + 14;
  const hgt = 19;
  const lx = Math.round(x - w / 2);
  const ty = Math.round(bottom - hgt);
  g.beginPath();
  if (g.roundRect) g.roundRect(lx, ty, w, hgt, 9.5);
  else g.rect(lx, ty, w, hgt);
  g.fillStyle = active ? rgba(color, 0.24) : 'rgba(20,24,38,.9)';
  g.fill();
  g.fillStyle = 'rgba(20,24,38,.55)';
  if (active) g.fill();
  g.strokeStyle = rgba(color, active ? 0.95 : 0.45);
  g.lineWidth = active ? 1.5 : 1;
  g.stroke();
  g.fillStyle = C_TEXT;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(label, lx + w / 2, ty + hgt / 2 + 0.5);
  g.restore();
  return { x: lx, y: ty, w, h: hgt };
}

function pathAt(path, t) {
  if (t <= 0) return path[0];
  const last = path[path.length - 1];
  if (t >= last.t) return last;
  let lo = 0;
  let hi = path.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (path[mid].t <= t) lo = mid;
    else hi = mid;
  }
  const a = path[lo];
  const b = path[hi];
  const f = (t - a.t) / Math.max(1e-9, b.t - a.t);
  return { x: lerp(a.x, b.x, f), y: lerp(a.y, b.y, f), z: lerp(a.z, b.z, f), t };
}

const MISS_TEXT = {
  rim_out: 'rim out',
  off_cup: 'off the cup',
  short: 'short',
  long: 'long',
  wide: 'wide',
  own_cup: 'own cup, oops',
};

/**
 * mount(root, ctx) -> { destroy(), getState() }
 * ctx = { player: {id,name}, cast?: [{id,name,group}], drunk?, seed?, onEvent?, onClose? }
 * Optional extras: ctx.teammate (id), ctx.opponents ([ids]), ctx.assist (0..1).
 */
export function mount(root, ctx = {}) {
  if (!root || typeof root.appendChild !== 'function') throw new TypeError('beer-pong mount(root, ctx): root must be an element');
  const context = ctx || {};
  const doc = root.ownerDocument;
  const win = doc.defaultView;
  const releaseStyle = acquireStyle(root, doc);
  const audio = createAudio(win);
  const now = () => (win.performance && win.performance.now ? win.performance.now() : Date.now());
  const player = { id: String(context.player?.id ?? 'player'), name: String(context.player?.name ?? 'You') };
  const baseSeed = Number.isFinite(context.seed) ? context.seed >>> 0 : ((Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0);
  const assistBase = Number.isFinite(context.assist) ? clamp(context.assist, 0, 1) : PLAYER_ASSIST;

  // --- DOM ----------------------------------------------------------------
  const wrap = el(doc, 'div', 'kh-bp');
  wrap.tabIndex = 0;
  wrap.setAttribute('role', 'application');
  wrap.setAttribute('aria-label', 'Beer pong');
  const canvas = el(doc, 'canvas', 'kh-bp-canvas');
  const hudEl = el(doc, 'div', 'kh-bp-hud');
  const teamEls = {};
  for (const side of ['home', 'away']) {
    const card = el(doc, 'div', `kh-bp-team kh-bp-team-${side}`);
    const tag = el(doc, 'div', 'kh-bp-team-tag', side === 'home' ? 'Home' : 'Away');
    const names = el(doc, 'div', 'kh-bp-team-names');
    const cups = el(doc, 'div', 'kh-bp-team-cups');
    const pips = [];
    const count = el(doc, 'span', 'kh-bp-count', '10');
    if (side === 'away') cups.appendChild(count);
    for (let i = 0; i < 10; i++) {
      const pip = el(doc, 'span', 'kh-bp-pip');
      pips.push(pip);
      cups.appendChild(pip);
    }
    if (side === 'home') cups.appendChild(count);
    card.append(tag, names, cups);
    hudEl.appendChild(card);
    teamEls[side] = { card, names, pips, count };
  }
  const turnEl = el(doc, 'div', 'kh-bp-turn');
  const turnName = el(doc, 'span', 'kh-bp-turn-name');
  const ballsEl = el(doc, 'span', 'kh-bp-balls');
  turnEl.append(turnName, ballsEl);
  const calloutEl = el(doc, 'div', 'kh-bp-callout');
  calloutEl.setAttribute('aria-live', 'polite');
  const calloutMain = el(doc, 'div', 'kh-bp-callout-main');
  const calloutExtra = el(doc, 'div', 'kh-bp-callout-extra');
  const calloutSub = el(doc, 'div', 'kh-bp-callout-sub');
  calloutEl.append(calloutMain, calloutExtra, calloutSub);
  const buzzEl = el(doc, 'div', 'kh-bp-buzz');
  const buzzFill = el(doc, 'div', 'kh-bp-buzz-fill');
  const buzzBar = el(doc, 'div', 'kh-bp-buzz-bar');
  buzzBar.appendChild(buzzFill);
  const buzzVal = el(doc, 'span', 'kh-bp-buzz-val', '0');
  buzzEl.append(el(doc, 'span', 'kh-bp-buzz-label', 'Buzz'), buzzBar, buzzVal);
  buzzEl.title = 'How drunk you are';
  const skipBtn = el(doc, 'button', 'kh-bp-btn kh-bp-skip', 'Skip \u25B8\u25B8');
  skipBtn.type = 'button';
  skipBtn.hidden = true;
  hudEl.append(turnEl, calloutEl, buzzEl, skipBtn);
  const endEl = el(doc, 'div', 'kh-bp-end');
  endEl.hidden = true;
  const endCard = el(doc, 'div', 'kh-bp-end-card');
  const endTitle = el(doc, 'div', 'kh-bp-end-title');
  const endSub = el(doc, 'div', 'kh-bp-end-sub');
  const endStats = el(doc, 'dl', 'kh-bp-end-stats');
  const endActions = el(doc, 'div', 'kh-bp-end-actions');
  const rematchBtn = el(doc, 'button', 'kh-bp-btn kh-bp-btn-primary kh-bp-rematch', 'Rematch');
  const doneBtn = el(doc, 'button', 'kh-bp-btn kh-bp-done', 'Done');
  rematchBtn.type = 'button';
  doneBtn.type = 'button';
  endActions.append(rematchBtn, doneBtn);
  endCard.append(endTitle, endSub, endStats, endActions);
  endEl.appendChild(endCard);
  wrap.append(canvas, hudEl, endEl);
  root.appendChild(wrap);
  const g = canvas.getContext('2d');
  const bgCanvas = doc.createElement('canvas');

  // --- game state -----------------------------------------------------------
  let model = null;
  let teams = null;
  let gameNo = 0;
  let gameStartedAt = 0;
  let destroyed = false;
  let view = null;
  let dpr = 1;
  let clock = 0;
  let lastTs = 0;
  let raf = 0;
  let drag = null;
  let lastThrowInfo = null;
  const counts = { shots: 0, results: 0 };
  const keys = new Set();
  const kb = { active: false, yaw: 0, loft: 42, charging: false, chargeAt: 0 };
  const ui = {
    mode: 'idle', // aim | wait | flight | pause | over
    flight: null,
    timer: null,
    cups: { home: [], away: [] },
    effects: [],
    calloutUntil: 0,
    hud: { cupsLeft: { home: 10, away: 10 }, thrower: null, ballsLeft: 2, drunk: 0 },
    playerThrows: 0,
    nudgeAt: -10,
  };

  const emit = (evt) => {
    if (typeof context.onEvent !== 'function') return;
    try {
      context.onEvent(evt);
    } catch (err) {
      if (win.console) win.console.error('[beer-pong] onEvent handler threw', err);
    }
  };
  const schedule = (delay, fn) => {
    ui.timer = { at: clock + delay, fn };
  };
  const nameOf = (id) => {
    for (const m of [...model.state.teams.home, ...model.state.teams.away]) if (m.id === id) return m.name;
    return String(id);
  };
  const who = (id) => (id === player.id ? 'You' : nameOf(id));
  const playerOrigin = () => throwOrigin('home', 0, model.state.teams.home.length);

  function newGame(carry) {
    const seed = (baseSeed + gameNo * 7919) >>> 0;
    const prev = carry && model ? model.state.drunk : null;
    if (!teams) teams = pickTeams({ ...context, player }, baseSeed);
    gameNo++;
    const withDrunk = (m) => (prev && prev[m.id] != null ? { ...m, drunk: prev[m.id] } : { ...m });
    model = createBeerPongModel({
      seed,
      playerId: player.id,
      playerDrunk: prev ? prev[player.id] : clamp(Number(context.drunk) || 0, 0, 100),
      teams: { home: teams.home.map(withDrunk), away: teams.away.map(withDrunk) },
      rules: context.rules,
    });
    gameStartedAt = now();
    ui.flight = null;
    ui.timer = null;
    ui.effects.length = 0;
    ui.playerThrows = 0;
    drag = null;
    kb.charging = false;
    for (const side of ['home', 'away']) {
      ui.cups[side] = model.state.cups[side].map((c) => ({ x: c.x, y: c.y, fx: c.x, fy: c.y, tx: c.x, ty: c.y, moveAt: -10, alive: true, goneAt: -10 }));
    }
    ui.hud.cupsLeft = { home: 10, away: 10 };
    ui.hud.drunk = model.state.drunk[player.id] || 0;
    teamEls.home.names.textContent = model.state.teams.home.map((m) => m.name).join(' & ');
    teamEls.away.names.textContent = model.state.teams.away.map((m) => m.name).join(' & ');
    endEl.hidden = true;
    hideCallout();
    step();
  }

  // --- flow -------------------------------------------------------------------
  function step() {
    if (destroyed) return;
    if (model.isOver()) {
      endGame();
      return;
    }
    const th = model.currentThrower();
    ui.hud.thrower = th;
    ui.hud.ballsLeft = model.state.turn.ballsLeft;
    if (th.isPlayer) {
      ui.mode = 'aim';
      kb.charging = false;
    } else {
      ui.mode = 'wait';
      schedule(AI_PAUSE, () => {
        if (ui.mode !== 'wait' || model.isOver()) return;
        launch(model.aiThrow(), null);
      });
    }
    refreshHud();
  }

  function launch(result, offset) {
    if (!result) {
      step();
      return;
    }
    ui.mode = 'flight';
    const isPlayer = result.by === player.id;
    ui.flight = { r: result, t0: clock, ev: 0, isPlayer, rate: isPlayer ? 1 : AI_RATE, offset: offset || { x: 0, y: 0 } };
    ui.hud.ballsLeft = Math.max(0, ui.hud.ballsLeft - 1);
    hideCallout();
    audio.play('throw');
    refreshHud();
  }

  function emitShot(r) {
    counts.shots++;
    emit({ type: 'beer_pong_shot', by: r.by, made: r.made, bounced: r.bounced, cupsLeft: { home: r.cupsLeft.home, away: r.cupsLeft.away } });
  }

  function syncCups() {
    for (const side of ['home', 'away']) {
      model.state.cups[side].forEach((mc, i) => {
        const vc = ui.cups[side][i];
        if (vc.alive && !mc.alive) {
          vc.alive = false;
          vc.goneAt = clock;
        }
        if (mc.alive && (Math.abs(mc.x - vc.tx) > 1e-6 || Math.abs(mc.y - vc.ty) > 1e-6)) {
          const p = cupPos(vc);
          vc.fx = p.x;
          vc.fy = p.y;
          vc.tx = mc.x;
          vc.ty = mc.y;
          vc.moveAt = clock + 0.3;
        }
      });
    }
    ui.hud.cupsLeft = { home: model.state.cupsLeft.home, away: model.state.cupsLeft.away };
    ui.hud.drunk = model.state.drunk[player.id] || 0;
  }

  function cupPos(vc) {
    const f = easeInOut((clock - vc.moveAt) / 0.5);
    return { x: lerp(vc.fx, vc.tx, f), y: lerp(vc.fy, vc.ty, f) };
  }

  function land() {
    const r = ui.flight.r;
    ui.flight = null;
    emitShot(r);
    syncCups();
    const mine = r.side === 'home';
    let main;
    let extra = '';
    let color = C_TEXT;
    const bits = [];
    if (r.by !== player.id) bits.push(r.byName);
    if (r.made) {
      color = mine ? C_TEAL : C_PINK;
      main = r.gameOver ? 'LAST CUP!' : r.bounced ? 'BOUNCE +2' : 'SPLASH';
      if (r.gameOver && r.bounced) extra = 'BOUNCE +2';
      if (r.ballsBack) extra = 'BALLS BACK';
      const drinkers = [...new Set(r.drinks.map((d) => who(d.id)))];
      if (drinkers.length) bits.push(`${drinkers.join(' & ')} ${drinkers.length === 1 && drinkers[0] !== 'You' ? 'drinks' : 'drink'}`);
      if (r.rerack) bits.push('re-rack');
      audio.play('cup');
      if (r.ballsBack) audio.play('back');
    } else {
      main = MISS_TEXT[r.outcome] || 'miss';
    }
    showCallout(main, extra, bits.join(' \u00B7 '), color, r.made ? 1.5 : 1.0);
    ui.mode = 'pause';
    refreshHud();
    schedule(r.gameOver ? 1.2 : r.made ? 1.0 : 0.55, step);
  }

  function canSkip() {
    if (!model || ui.mode === 'over' || ui.mode === 'aim' || ui.mode === 'idle') return false;
    if (ui.mode === 'flight') return !ui.flight.isPlayer;
    if (ui.mode === 'wait') return true;
    return !model.isOver() && !model.currentThrower().isPlayer;
  }

  function skipAi() {
    if (!canSkip()) return false;
    ui.timer = null;
    const done = [];
    if (ui.flight) {
      done.push(ui.flight.r);
      emitShot(ui.flight.r);
      ui.flight = null;
    }
    let guard = 0;
    while (!model.isOver() && !model.currentThrower().isPlayer && guard++ < 400) {
      const r = model.aiThrow();
      if (!r) break;
      emitShot(r);
      done.push(r);
    }
    syncCups();
    const sunk = done.reduce((n, r) => n + r.cupsRemoved.length, 0);
    const awayMade = done.some((r) => r.made && r.side === 'away');
    const line = done.map((r) => `${r.byName} ${r.made ? 'hit' : 'missed'}`).join(' \u00B7 ');
    if (done.length) showCallout(sunk ? `${sunk} ${sunk === 1 ? 'cup' : 'cups'} sunk` : 'all missed', done.some((r) => r.ballsBack) ? 'BALLS BACK' : '', line, sunk ? (awayMade ? C_PINK : C_TEAL) : C_TEXT, 1.4);
    if (sunk) audio.play('cup');
    ui.mode = 'pause';
    if (!model.isOver()) {
      ui.hud.thrower = model.currentThrower();
      ui.hud.ballsLeft = model.state.turn.ballsLeft;
    }
    refreshHud();
    schedule(model.isOver() ? 1.0 : 0.6, step);
    return true;
  }

  function buildResult() {
    const s = model.state;
    const winSide = s.winner;
    const loseSide = winSide === 'home' ? 'away' : 'home';
    const st = s.stats;
    return {
      type: 'beer_pong_result',
      winners: s.teams[winSide].map((m) => m.id),
      losers: s.teams[loseSide].map((m) => m.id),
      cupsLeft: { home: s.cupsLeft.home, away: s.cupsLeft.away },
      playerMade: st.madeBy[player.id] || 0,
      playerThrows: st.throwsBy[player.id] || 0,
      bounceShots: st.bounceShots.home + st.bounceShots.away,
      ballsBack: st.ballsBack.home + st.ballsBack.away,
      durationSec: Math.round((now() - gameStartedAt) / 100) / 10,
      // extras, beyond the agreed contract
      winnerSide: winSide,
      playerWon: s.teams[winSide].some((m) => m.id === player.id),
      playerBounceShots: st.bounceShotsBy[player.id] || 0,
      sides: {
        home: { bounceShots: st.bounceShots.home, ballsBack: st.ballsBack.home },
        away: { bounceShots: st.bounceShots.away, ballsBack: st.ballsBack.away },
      },
      drunk: { ...s.drunk },
      totalThrows: st.throws,
    };
  }

  function endGame() {
    if (ui.mode === 'over') return;
    ui.mode = 'over';
    ui.timer = null;
    ui.flight = null;
    drag = null;
    const res = buildResult();
    counts.results++;
    emit(res);
    const winners = model.state.teams[res.winnerSide].map((m) => m.name);
    endTitle.textContent = res.playerWon ? (winners.length > 1 ? 'Your table!' : 'You win!') : `${winners.join(' & ')} ${winners.length > 1 ? 'take' : 'takes'} it`;
    endSub.textContent = res.playerWon ? 'Nice shooting. Everyone hydrate.' : 'Good game. Run it back?';
    endStats.textContent = '';
    const rows = [
      ['Your shots', `${res.playerMade} of ${res.playerThrows}`],
      ['Cups left', `Home ${res.cupsLeft.home} \u00B7 Away ${res.cupsLeft.away}`],
      ['Bounce shots', String(res.bounceShots)],
      ['Balls back', String(res.ballsBack)],
    ];
    for (const [k, v] of rows) endStats.append(el(doc, 'dt', '', k), el(doc, 'dd', '', v));
    endEl.hidden = false;
    hideCallout();
    refreshHud();
    audio.play(res.playerWon ? 'win' : 'lose');
  }

  // --- HUD ----------------------------------------------------------------------
  function refreshHud() {
    const h = ui.hud;
    for (const side of ['home', 'away']) {
      const left = h.cupsLeft[side];
      teamEls[side].count.textContent = String(left);
      teamEls[side].pips.forEach((pip, i) => {
        const on = side === 'home' ? i < left : i >= 10 - left;
        pip.classList.toggle('kh-bp-pip-gone', !on);
      });
    }
    const th = h.thrower;
    if (th) {
      turnEl.dataset.side = th.side;
      turnName.textContent = ui.mode === 'over' ? 'Game over' : th.isPlayer ? 'Your throw' : `${th.name} is up`;
    }
    ballsEl.textContent = '';
    const per = model ? model.rules.ballsPerTurn : 2;
    for (let i = 0; i < per; i++) ballsEl.appendChild(el(doc, 'span', `kh-bp-ball${i < h.ballsLeft ? '' : ' kh-bp-ball-spent'}`));
    ballsEl.hidden = ui.mode === 'over';
    const d = Math.round(h.drunk);
    buzzVal.textContent = String(d);
    buzzFill.style.width = `${clamp(d, 0, 100)}%`;
    skipBtn.hidden = !canSkip();
  }

  function showCallout(main, extra, sub, color, secs) {
    calloutMain.textContent = main;
    calloutMain.style.color = color;
    calloutExtra.textContent = extra || '';
    calloutExtra.hidden = !extra;
    calloutSub.textContent = sub || '';
    calloutSub.hidden = !sub;
    calloutEl.classList.add('kh-bp-show');
    ui.calloutUntil = clock + secs;
  }

  function hideCallout() {
    calloutEl.classList.remove('kh-bp-show');
    ui.calloutUntil = 0;
  }

  // --- aiming -------------------------------------------------------------------
  function sway() {
    const a = Math.pow(clamp(ui.hud.drunk, 0, 100) / 100, 1.2);
    const t = clock;
    const yaw = a * 5.5 * (0.62 * Math.sin(t * 1.13 + 0.4) + 0.38 * Math.sin(t * 2.31 + 1.7));
    const power = a * 0.07 * Math.sin(t * 1.71 + 2.2);
    const k = view ? view.F / 800 : 1;
    return { yaw, power, px: yaw * 7.5 * k, py: a * 9 * k * Math.sin(t * 1.93 + 0.9) };
  }

  function handScreen() {
    const o = view.project(playerOrigin());
    const sw = sway();
    return { x: o.x + sw.px, y: o.y + sw.py, s: o.s };
  }

  function flickRef() {
    return FLICK_REF * clamp(view.H, 380, 820);
  }

  function flickVelocity(d, tNow) {
    const s = d.samples;
    if (s.length < 2) return null;
    const last = s[s.length - 1];
    if (tNow - last.t > 110) return { x: 0, y: 0 };
    let i = s.length - 1;
    while (i > 0 && last.t - s[i - 1].t <= 100) i--;
    let first = s[i];
    let span = last.t - first.t;
    if (span < 12) {
      first = s[0];
      span = Math.max(last.t - first.t, 16);
    }
    return { x: ((last.x - first.x) / span) * 1000, y: ((last.y - first.y) / span) * 1000 };
  }

  function yawFromScreen(dx, dy) {
    if (!(dy < 0)) return 0;
    const o = playerOrigin();
    const hand = view.project(o);
    const rc = rackCentre('away');
    const rack = view.project(rc);
    const t = (rack.y - hand.y) / dy;
    const sx = hand.x + dx * t;
    const worldX = ((sx - rack.x) / rack.s) * YAW_GAIN;
    return clamp(Math.atan2(worldX - o.x, rc.y - o.y) / DEG, -30, 30);
  }

  // What the current gesture would throw: { effort, yawDeg, loftDeg }.
  // At rest it is a medium flick straight ahead, shown as a fainter guide.
  const IDLE_INTENT = { effort: 1, yawDeg: 0, loftDeg: null, idle: true };
  function currentIntent() {
    if (ui.mode !== 'aim') return null;
    if (drag) {
      const v = flickVelocity(drag, now());
      if (!v) return IDLE_INTENT;
      const speed = Math.hypot(v.x, v.y);
      const effort = speed / flickRef();
      if (effort < MIN_EFFORT || v.y > -0.3 * speed) return IDLE_INTENT;
      return { effort: Math.min(effort, MAX_EFFORT), yawDeg: yawFromScreen(v.x, v.y), loftDeg: null };
    }
    if (kb.active) {
      return { effort: kb.charging ? chargeEffort() : 1, yawDeg: kb.yaw, loftDeg: kb.loft, idle: !kb.charging };
    }
    return IDLE_INTENT;
  }

  function chargeLevel() {
    const u = ((clock - kb.chargeAt) / 0.95) % 2;
    return u <= 1 ? u : 2 - u;
  }
  const chargeEffort = () => lerp(0.3, 1.5, chargeLevel());

  function intentToParams(intent) {
    const sw = sway();
    return flickToThrow({
      effort: intent.effort * (1 + sw.power),
      yawDeg: intent.yawDeg + sw.yaw,
      loftDeg: intent.loftDeg,
      origin: playerOrigin(),
    });
  }

  function playerThrow(intent, offset) {
    if (ui.mode !== 'aim' || !model.currentThrower().isPlayer) return null;
    const origin = playerOrigin();
    let params = intentToParams(intent);
    const strength = assistBase * (1 - clamp(ui.hud.drunk, 0, 100) / 100);
    params = assistThrow(params, origin, model.state.cups.away.filter((c) => c.alive), strength);
    lastThrowInfo = { effort: intent.effort, yawDeg: intent.yawDeg, speed: params.speed, elevationDeg: params.elevationDeg };
    const result = model.throwBall(params, { noise: true });
    ui.playerThrows++;
    launch(result, offset);
    return result;
  }

  // --- input ----------------------------------------------------------------------
  function localPoint(ev) {
    const r = canvas.getBoundingClientRect();
    const sx = r.width ? view.W / r.width : 1;
    const sy = r.height ? view.H / r.height : 1;
    return { x: (ev.clientX - r.left) * sx, y: (ev.clientY - r.top) * sy };
  }
  const stamp = (ev) => (ev.timeStamp > 0 ? ev.timeStamp : now());

  function onPointerDown(ev) {
    audio.unlock();
    if (!view || ui.mode !== 'aim' || drag || (ev.button != null && ev.button > 0)) return;
    const p = localPoint(ev);
    const hand = handScreen();
    const reach = Math.max(60, view.H * 0.11);
    if (Math.hypot(p.x - hand.x, p.y - hand.y) > reach) {
      ui.nudgeAt = clock;
      return;
    }
    kb.active = false;
    kb.charging = false;
    drag = { id: ev.pointerId, start: p, cur: p, samples: [{ x: p.x, y: p.y, t: stamp(ev) }] };
    try {
      canvas.setPointerCapture(ev.pointerId);
    } catch {
      /* not fatal */
    }
    if (typeof wrap.focus === 'function') wrap.focus({ preventScroll: true });
    ev.preventDefault();
  }

  function onPointerMove(ev) {
    if (!drag || ev.pointerId !== drag.id) return;
    const p = localPoint(ev);
    drag.cur = p;
    drag.samples.push({ x: p.x, y: p.y, t: stamp(ev) });
    if (drag.samples.length > 64) drag.samples.splice(0, drag.samples.length - 64);
    ev.preventDefault();
  }

  function dragOffset(d) {
    const dx = d.cur.x - d.start.x;
    const dy = d.cur.y - d.start.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) return { x: 0, y: 0 };
    const lim = (90 * len) / (90 + len);
    return { x: (dx / len) * lim, y: (dy / len) * lim };
  }

  function onPointerUp(ev) {
    if (!drag || ev.pointerId !== drag.id) return;
    const d = drag;
    drag = null;
    try {
      canvas.releasePointerCapture(ev.pointerId);
    } catch {
      /* not fatal */
    }
    if (ev.type === 'pointercancel') return;
    const p = localPoint(ev);
    const t = stamp(ev);
    const lastS = d.samples[d.samples.length - 1];
    if (Math.hypot(p.x - lastS.x, p.y - lastS.y) > 0.5) d.samples.push({ x: p.x, y: p.y, t });
    d.cur = p;
    const v = flickVelocity(d, t);
    if (!v) return;
    const speed = Math.hypot(v.x, v.y);
    const effort = speed / flickRef();
    if (effort < MIN_EFFORT || v.y > -0.3 * speed) {
      ui.nudgeAt = clock;
      return;
    }
    playerThrow({ effort: Math.min(effort, MAX_EFFORT), yawDeg: yawFromScreen(v.x, v.y), loftDeg: null }, dragOffset(d));
  }

  const AIM_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']);
  function onKeyDown(ev) {
    if (ev.altKey || ev.ctrlKey || ev.metaKey) return;
    if (ev.target && ev.target !== wrap && /^(BUTTON|INPUT|TEXTAREA|SELECT)$/.test(ev.target.tagName || '')) return;
    const k = ev.key;
    if (AIM_KEYS.has(k)) {
      audio.unlock();
      ev.preventDefault();
      keys.add(k);
      if (ui.mode === 'aim' && !drag) kb.active = true;
      return;
    }
    if (k === ' ' || k === 'Spacebar' || k === 'Enter') {
      audio.unlock();
      ev.preventDefault();
      if (ev.repeat) return;
      if (ui.mode === 'aim' && !drag) {
        kb.active = true;
        kb.charging = true;
        kb.chargeAt = clock;
      } else if (canSkip()) {
        skipAi();
      }
      return;
    }
    if (k === 'Escape' && kb.charging) {
      kb.charging = false;
      ev.preventDefault();
    }
  }

  function onKeyUp(ev) {
    const k = ev.key;
    if (AIM_KEYS.has(k)) {
      keys.delete(k);
      return;
    }
    if ((k === ' ' || k === 'Spacebar' || k === 'Enter') && kb.charging) {
      ev.preventDefault();
      const effort = chargeEffort();
      kb.charging = false;
      if (ui.mode === 'aim') playerThrow({ effort, yawDeg: kb.yaw, loftDeg: kb.loft }, null);
    }
  }

  function onBlur() {
    keys.clear();
    kb.charging = false;
  }

  const refocus = () => {
    try {
      wrap.focus({ preventScroll: true });
    } catch {
      /* focus is optional */
    }
  };
  const onSkipClick = (ev) => {
    audio.unlock();
    ev.preventDefault();
    skipAi();
    refocus(); // the button is about to hide; keep the keyboard on the game
  };
  const onRematch = () => {
    audio.unlock();
    newGame(true);
    refocus();
  };
  const onDone = () => {
    if (typeof context.onClose === 'function') {
      try {
        context.onClose();
      } catch (err) {
        if (win.console) win.console.error('[beer-pong] onClose handler threw', err);
      }
    }
  };

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerUp);
  wrap.addEventListener('keydown', onKeyDown);
  wrap.addEventListener('keyup', onKeyUp);
  wrap.addEventListener('blur', onBlur);
  skipBtn.addEventListener('click', onSkipClick);
  rematchBtn.addEventListener('click', onRematch);
  doneBtn.addEventListener('click', onDone);

  // --- layout ---------------------------------------------------------------------
  function layout() {
    if (destroyed) return;
    const W = Math.round(wrap.clientWidth);
    const H = Math.round(wrap.clientHeight);
    if (W < 40 || H < 40) {
      view = null;
      return;
    }
    dpr = clamp(win.devicePixelRatio || 1, 1, 3);
    const compact = W < 640;
    wrap.classList.toggle('kh-bp-compact', compact);
    view = makeView(W, H, compact);
    for (const c of [canvas, bgCanvas]) {
      c.width = Math.round(W * dpr);
      c.height = Math.round(H * dpr);
    }
    const bg = bgCanvas.getContext('2d');
    bg.setTransform(dpr, 0, 0, dpr, 0, 0);
    paintBackdrop(bg, view);
    draw();
  }

  let resizeObs = null;
  if (typeof win.ResizeObserver === 'function') {
    resizeObs = new win.ResizeObserver(() => layout());
    resizeObs.observe(wrap);
  } else {
    win.addEventListener('resize', layout);
  }

  // --- per-frame update -------------------------------------------------------------
  function update(dt) {
    if (kb.active && ui.mode === 'aim') {
      if (keys.has('ArrowLeft')) kb.yaw -= 9 * dt;
      if (keys.has('ArrowRight')) kb.yaw += 9 * dt;
      if (keys.has('ArrowUp')) kb.loft += 14 * dt;
      if (keys.has('ArrowDown')) kb.loft -= 14 * dt;
      kb.yaw = clamp(kb.yaw, -14, 14);
      kb.loft = clamp(kb.loft, 26, 60);
    }
    const f = ui.flight;
    if (f) {
      const ta = (clock - f.t0) * f.rate;
      const evs = f.r.events;
      while (f.ev < evs.length && evs[f.ev].t <= ta) {
        const e = evs[f.ev++];
        if (e.type === 'bounce') {
          audio.play('bounce');
          ui.effects.push({ kind: 'ripple', x: e.x, y: e.y, z: T_H, at: clock, life: 0.4 });
        } else if (e.type === 'rim') {
          audio.play('rim');
          ui.effects.push({ kind: 'spark', x: e.x, y: e.y, z: e.z, at: clock, life: 0.22 });
        } else if (e.type === 'wall') audio.play('wall');
        else if (e.type === 'floor') audio.play('floor');
        else if (e.type === 'cup') ui.effects.push({ kind: 'splash', x: e.x, y: e.y, z: RIM_Z, at: clock, life: 0.55, good: e.side === f.r.targetSide });
      }
      if (ta >= f.r.duration + 0.14) land();
    }
    if (ui.timer && clock >= ui.timer.at) {
      const fn = ui.timer.fn;
      ui.timer = null;
      fn();
    }
    if (ui.calloutUntil && clock > ui.calloutUntil) hideCallout();
    if (ui.effects.length) ui.effects = ui.effects.filter((e) => clock - e.at < e.life);
  }

  // --- drawing ----------------------------------------------------------------------
  function drawPerson(index, x, active, holding, origin) {
    const P = view.project;
    const y = T_LEN + 0.8;
    const feet = P({ x, y, z: 0 });
    const hip = P({ x, y, z: 0.94 });
    const sh = P({ x, y, z: 1.44 });
    const head = P({ x, y, z: 1.64 });
    const s = sh.s;
    const shirt = index === 0 ? ['#8a3a70', '#5a2750', '#3c1c3a'] : ['#6f4a96', '#4a3170', '#30224e'];
    const edge = rgba(C_PINK, active ? 0.95 : 0.3);
    g.save();
    g.lineCap = 'round';
    g.lineJoin = 'round';
    // legs
    g.beginPath();
    g.moveTo(hip.x - 0.165 * s, hip.y);
    g.lineTo(hip.x + 0.165 * s, hip.y);
    g.lineTo(feet.x + 0.14 * s, feet.y - 0.02 * s);
    g.lineTo(feet.x - 0.14 * s, feet.y - 0.02 * s);
    g.closePath();
    g.fillStyle = '#1b2034';
    g.fill();
    g.strokeStyle = 'rgba(8,10,18,.7)';
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(hip.x, hip.y + 0.1 * s);
    g.lineTo(feet.x, feet.y - 0.02 * s);
    g.stroke();
    // arms at rest (the throwing arm is drawn later)
    const sw = 0.215 * s;
    const side = origin && origin.x < x ? -1 : 1;
    for (const d of [-1, 1]) {
      if (holding && d === side) continue;
      g.strokeStyle = shirt[1];
      g.lineWidth = 0.085 * s;
      g.beginPath();
      g.moveTo(sh.x + d * sw, sh.y + 0.05 * s);
      g.lineTo(hip.x + d * 0.255 * s, hip.y - 0.04 * s);
      g.stroke();
    }
    // torso
    g.beginPath();
    g.moveTo(sh.x - sw, sh.y + 0.09 * s);
    g.quadraticCurveTo(sh.x - sw, sh.y - 0.035 * s, sh.x - sw * 0.45, sh.y - 0.05 * s);
    g.lineTo(sh.x + sw * 0.45, sh.y - 0.05 * s);
    g.quadraticCurveTo(sh.x + sw, sh.y - 0.035 * s, sh.x + sw, sh.y + 0.09 * s);
    g.lineTo(hip.x + 0.17 * s, hip.y + 0.04 * s);
    g.lineTo(hip.x - 0.17 * s, hip.y + 0.04 * s);
    g.closePath();
    const tg = g.createLinearGradient(sh.x - sw, 0, sh.x + sw, 0);
    tg.addColorStop(0, shirt[0]);
    tg.addColorStop(0.5, shirt[1]);
    tg.addColorStop(1, shirt[2]);
    g.fillStyle = tg;
    g.fill();
    g.strokeStyle = edge;
    g.lineWidth = active ? 2 : 1;
    g.stroke();
    // neck and head
    g.fillStyle = '#39405e';
    g.fillRect(head.x - 0.04 * s, head.y + 0.06 * s, 0.08 * s, 0.1 * s);
    const hg = g.createLinearGradient(head.x - 0.11 * s, 0, head.x + 0.11 * s, 0);
    hg.addColorStop(0, '#5a6288');
    hg.addColorStop(1, '#343b58');
    g.beginPath();
    g.arc(head.x, head.y, 0.108 * s, 0, Math.PI * 2);
    g.fillStyle = hg;
    g.fill();
    g.strokeStyle = edge;
    g.stroke();
    if (holding && origin) {
      const hand = P({ x: origin.x, y: origin.y, z: origin.z - 0.03 });
      g.strokeStyle = shirt[1];
      g.lineWidth = 0.085 * s;
      g.beginPath();
      g.moveTo(sh.x + side * sw * 0.95, sh.y + 0.06 * s);
      g.quadraticCurveTo(sh.x + side * sw * 1.45, lerp(sh.y, hand.y, 0.8), hand.x, hand.y);
      g.stroke();
      const b = P(origin);
      drawBall(g, b.x, b.y, Math.max(2.4, BALL_R * b.s * BALL_DRAW));
    }
    g.restore();
    return { x: head.x, top: head.y - 0.108 * s };
  }

  function drawTable() {
    const P = view.project;
    const a = P({ x: -HALF_W, y: 0, z: T_H });
    const b = P({ x: HALF_W, y: 0, z: T_H });
    const c = P({ x: HALF_W, y: T_LEN, z: T_H });
    const d = P({ x: -HALF_W, y: T_LEN, z: T_H });
    g.save();
    g.lineCap = 'round';
    // folding legs
    for (const ly of [0.24, T_LEN - 0.24]) {
      for (const lx of [-0.24, 0.24]) {
        const t = P({ x: lx, y: ly, z: T_H - 0.04 });
        const f = P({ x: lx, y: ly, z: 0 });
        g.strokeStyle = '#3b4563';
        g.lineWidth = Math.max(1.5, 0.028 * t.s);
        g.beginPath();
        g.moveTo(t.x, t.y);
        g.lineTo(f.x, f.y);
        g.stroke();
      }
      const l = P({ x: -0.24, y: ly, z: 0.2 });
      const r = P({ x: 0.24, y: ly, z: 0.2 });
      g.lineWidth = Math.max(1, 0.02 * l.s);
      g.beginPath();
      g.moveTo(l.x, l.y);
      g.lineTo(r.x, r.y);
      g.stroke();
    }
    // front edge thickness
    const a2 = P({ x: -HALF_W, y: 0, z: T_H - 0.045 });
    const b2 = P({ x: HALF_W, y: 0, z: T_H - 0.045 });
    g.beginPath();
    g.moveTo(a.x, a.y);
    g.lineTo(b.x, b.y);
    g.lineTo(b2.x, b2.y);
    g.lineTo(a2.x, a2.y);
    g.closePath();
    g.fillStyle = '#20263a';
    g.fill();
    // top
    g.beginPath();
    g.moveTo(a.x, a.y);
    g.lineTo(b.x, b.y);
    g.lineTo(c.x, c.y);
    g.lineTo(d.x, d.y);
    g.closePath();
    const tg = g.createLinearGradient(0, a.y, 0, d.y);
    tg.addColorStop(0, '#465173');
    tg.addColorStop(1, '#363f5e');
    g.fillStyle = tg;
    g.fill();
    g.save();
    g.clip();
    const lp = P({ x: BULB.x * 0.45, y: 1.75, z: T_H });
    g.translate(lp.x, lp.y);
    g.scale(1, Math.max(0.25, lp.q * 1.3));
    const r = 1.5 * lp.s;
    const lg = g.createRadialGradient(0, 0, 0, 0, 0, r);
    lg.addColorStop(0, rgba(C_AMBER, 0.26));
    lg.addColorStop(1, rgba(C_AMBER, 0));
    g.fillStyle = lg;
    g.fillRect(-r, -r, r * 2, r * 2);
    g.restore();
    // fold seam and edge
    const m1 = P({ x: -HALF_W, y: T_LEN / 2, z: T_H });
    const m2 = P({ x: HALF_W, y: T_LEN / 2, z: T_H });
    g.strokeStyle = 'rgba(8,10,18,.6)';
    g.lineWidth = 1.5;
    g.beginPath();
    g.moveTo(m1.x, m1.y);
    g.lineTo(m2.x, m2.y);
    g.stroke();
    g.strokeStyle = 'rgba(255,255,255,.06)';
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(m1.x, m1.y + 1.5);
    g.lineTo(m2.x, m2.y + 1.5);
    g.stroke();
    g.strokeStyle = '#7480a8';
    g.lineWidth = 1.5;
    g.lineJoin = 'round';
    g.beginPath();
    g.moveTo(a.x, a.y);
    g.lineTo(b.x, b.y);
    g.lineTo(c.x, c.y);
    g.lineTo(d.x, d.y);
    g.closePath();
    g.stroke();
    g.restore();
  }

  function drawHand(bx, by, r, fromRight, tint) {
    const dir = fromRight ? 1 : -1;
    const H = view.H;
    g.save();
    g.lineCap = 'round';
    g.lineJoin = 'round';
    const wx = bx + dir * r * 1.0;
    const wy = by + r * 2.6;
    const ex = bx + dir * r * 4.6;
    const ey = Math.max(H + r * 3, by + r * 10);
    // forearm
    g.strokeStyle = rgba(tint, 0.55);
    g.lineWidth = r * 3.5;
    g.beginPath();
    g.moveTo(ex, ey);
    g.lineTo(wx, wy);
    g.stroke();
    g.strokeStyle = '#3b466b';
    g.lineWidth = r * 3.5 - 2.4;
    g.stroke();
    // palm, cupped under the ball
    g.beginPath();
    g.ellipse(bx + dir * r * 0.3, by + r * 1.3, r * 2.15, r * 1.6, dir * 0.22, 0, Math.PI * 2);
    g.fillStyle = '#48547c';
    g.fill();
    g.strokeStyle = rgba(tint, 0.6);
    g.lineWidth = 1.2;
    g.stroke();
    // thumb
    g.beginPath();
    g.ellipse(bx - dir * r * 1.45, by + r * 0.45, r * 0.68, r * 1.2, -dir * 0.45, 0, Math.PI * 2);
    g.fillStyle = '#525f8a';
    g.fill();
    g.stroke();
    g.restore();
  }

  function draw() {
    if (!view || !model) return;
    const P = view.project;
    const V = view;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.globalAlpha = 1;
    g.globalCompositeOperation = 'source-over';
    g.drawImage(bgCanvas, 0, 0, V.W, V.H);

    const f = ui.flight;
    const st = model.state;
    const thrower = ui.hud.thrower;
    const awayTeam = st.teams.away;
    const homeTeam = st.teams.home;
    const waitingAi = ui.mode === 'wait' && thrower && !thrower.isPlayer;

    // opponents behind the far end
    const labels = [];
    awayTeam.forEach((m, i) => {
      const x = awayTeam.length > 1 ? (i === 0 ? 0.37 : -0.37) : 0;
      const isThrower = thrower && thrower.id === m.id && ui.mode !== 'over' && ui.mode !== 'pause';
      const holding = isThrower && waitingAi;
      const o = throwOrigin('away', i, awayTeam.length);
      const head = drawPerson(i, x, isThrower, holding, o);
      labels.push({ text: m.name, x: head.x, bottom: head.top - 5, active: isThrower });
    });

    drawTable();

    // ball position (if in flight)
    let ball = null;
    if (f) {
      const ta = (clock - f.t0) * f.rate;
      const p = pathAt(f.r.path, ta);
      const hidden = f.r.made && ta > f.r.duration - 0.075 && p.z < RIM_Z - 0.012;
      ball = { ...p, ta, hidden };
    }

    // shadows on the table
    for (const side of ['away', 'home']) {
      for (const vc of ui.cups[side]) {
        const fade = vc.alive ? 1 : 1 - clamp((clock - vc.goneAt) / 0.35, 0, 1);
        if (fade <= 0) continue;
        const cp = cupPos(vc);
        const sp = P({ x: cp.x + 0.02, y: cp.y - 0.004, z: T_H });
        g.fillStyle = `rgba(0,0,0,${0.3 * fade})`;
        g.beginPath();
        g.ellipse(sp.x, sp.y, BASE_R * 1.7 * sp.s, BASE_R * 1.7 * sp.s * sp.q, 0, 0, Math.PI * 2);
        g.fill();
      }
    }
    if (ball && !ball.hidden) {
      const over = Math.abs(ball.x) <= HALF_W && ball.y >= 0 && ball.y <= T_LEN && ball.z >= T_H;
      const gz = over ? T_H : 0;
      if (ball.z >= gz) {
        const sp = P({ x: ball.x, y: ball.y, z: gz });
        if (sp.depth > 0.4) {
          const hgt = ball.z - gz;
          const a = clamp(0.42 - hgt * 0.35, 0.1, 0.42);
          const rr = BALL_R * BALL_DRAW * sp.s * (1 + hgt * 0.8);
          g.fillStyle = `rgba(0,0,0,${a})`;
          g.beginPath();
          g.ellipse(sp.x, sp.y, rr, rr * sp.q, 0, 0, Math.PI * 2);
          g.fill();
        }
      }
    }
    // bounce ripples sit on the table, under the cups
    for (const e of ui.effects) {
      if (e.kind !== 'ripple') continue;
      const u = (clock - e.at) / e.life;
      const c = P(e);
      g.strokeStyle = `rgba(255,255,255,${0.5 * (1 - u)})`;
      g.lineWidth = 1.5;
      g.beginPath();
      g.ellipse(c.x, c.y, (0.02 + 0.07 * u) * c.s, (0.02 + 0.07 * u) * c.s * c.q, 0, 0, Math.PI * 2);
      g.stroke();
    }

    // cups and (when low) the ball, far to near
    const items = [];
    for (const side of ['away', 'home']) {
      for (const vc of ui.cups[side]) {
        const gone = vc.alive ? 0 : clamp((clock - vc.goneAt) / 0.35, 0, 1);
        if (gone >= 1) continue;
        const cp = cupPos(vc);
        items.push({ y: cp.y, x: cp.x, gone });
      }
    }
    const ballLow = ball && !ball.hidden && ball.z < RIM_Z - 0.004;
    if (ballLow) items.push({ y: ball.y, ball: true });
    items.sort((p, q) => q.y - p.y);
    const paintBall = () => {
      const bp = P(ball);
      if (bp.depth < 0.4) return;
      const r = Math.max(2.4, BALL_R * bp.s * BALL_DRAW);
      const k = clamp(1 - ball.ta / 0.14, 0, 1);
      const ox = f.offset.x * k * k;
      const oy = f.offset.y * k * k;
      for (let i = 5; i >= 1; i--) {
        const tp = ball.ta - i * 0.014;
        if (tp <= 0) continue;
        const q = P(pathAt(f.r.path, tp));
        if (q.depth < 0.4) continue;
        drawBall(g, q.x, q.y, Math.max(2, BALL_R * q.s * BALL_DRAW * (1 - i * 0.09)), 0.16 * (1 - i / 6));
      }
      const tail = clamp((f.r.duration + 0.14 - ball.ta) / 0.12, 0, 1);
      drawBall(g, bp.x + ox, bp.y + oy, r, f.r.made ? 1 : 0.35 + 0.65 * tail);
    };
    for (const it of items) {
      if (it.ball) paintBall();
      else drawCup(g, V, it.x, it.y, it.gone * 0.07, 1 - it.gone);
    }
    if (ball && !ball.hidden && !ballLow) paintBall();

    // sparks and splashes
    for (const e of ui.effects) {
      const u = (clock - e.at) / e.life;
      const c = P(e);
      if (e.kind === 'spark') {
        g.strokeStyle = `rgba(255,255,255,${0.9 * (1 - u)})`;
        g.lineWidth = 1.5;
        const rr = (0.02 + 0.05 * u) * c.s;
        for (let i = 0; i < 4; i++) {
          const a = i * (Math.PI / 2) + 0.6;
          g.beginPath();
          g.moveTo(c.x + Math.cos(a) * rr * 0.5, c.y + Math.sin(a) * rr * 0.5);
          g.lineTo(c.x + Math.cos(a) * rr, c.y + Math.sin(a) * rr);
          g.stroke();
        }
      } else if (e.kind === 'splash') {
        const col = e.good ? '#ffd27a' : '#c9ccd6';
        g.fillStyle = col;
        g.globalAlpha = 1 - u;
        for (let i = 0; i < 7; i++) {
          const a = -Math.PI / 2 + (i - 3) * 0.33;
          const dist = (0.05 + 0.13 * u) * c.s;
          const dx = Math.cos(a) * dist;
          const dy = Math.sin(a) * dist + 0.16 * u * u * c.s;
          g.beginPath();
          g.arc(c.x + dx, c.y + dy, Math.max(1.2, 0.011 * c.s), 0, Math.PI * 2);
          g.fill();
        }
        g.globalAlpha = 1;
        g.strokeStyle = rgba(e.good ? C_AMBER : C_TEXT, 0.8 * (1 - u));
        g.lineWidth = 2;
        g.beginPath();
        g.ellipse(c.x, c.y, (RIM_R + 0.05 * u) * c.s, (RIM_R + 0.05 * u) * c.s * c.q, 0, 0, Math.PI * 2);
        g.stroke();
      }
    }

    // name labels over the far end
    const labelW = labels.length > 1 ? Math.max(48, Math.abs(labels[0].x - labels[1].x) - 6) : 170;
    for (const l of labels) drawLabel(g, l.text, l.x, Math.max(l.bottom, V.safe.t - 2), C_PINK, l.active, labelW);

    // hands at the near end
    const mate = homeTeam.length > 1 ? homeTeam[1] : null;
    if (mate && thrower && thrower.id === mate.id && (ui.mode === 'wait' || ui.mode === 'flight')) {
      const o = P(throwOrigin('home', 1, homeTeam.length));
      const r = Math.max(5, BALL_R * o.s * BALL_DRAW);
      drawHand(o.x, o.y, r, false, C_TEAL);
      if (ui.mode === 'wait') drawBall(g, o.x, o.y, r);
      drawLabel(g, mate.name, clamp(o.x - r * 2, 60, V.W - 60), o.y - r * 2.4, C_TEAL, true, 150);
    }
    const playerUp = thrower && thrower.isPlayer && ui.mode === 'aim';
    const hand = handScreen();
    const br = Math.max(6, BALL_R * hand.s * BALL_DRAW);
    if (ui.mode !== 'over') {
      g.save();
      if (!playerUp) g.globalAlpha = 0.5;
      drawHand(hand.x, hand.y, br, true, C_TEAL);
      g.restore();
    }
    if (playerUp) {
      const off = drag ? dragOffset(drag) : { x: 0, y: 0 };
      const bx = hand.x + off.x;
      const by = hand.y + off.y;
      const intent = currentIntent();

      // predicted arc: shorter and wobblier the drunker the player is
      if (intent) {
        const d = clamp(ui.hud.drunk, 0, 100) / 100;
        const params = intentToParams(intent);
        const pts = predictArc(playerOrigin(), params, 'home', 0.022);
        const total = pts[pts.length - 1].t;
        const showT = total * lerp(0.62, 0.16, d);
        const base = intent.idle ? 0.34 : 0.85;
        const rest = P(playerOrigin());
        for (let i = 1; i < pts.length; i++) {
          const pt = pts[i];
          if (pt.t > showT) break;
          const u = pt.t / showT;
          const q = P(pt);
          const wob = d * 16 * u * Math.sin(clock * 6.5 + i * 0.9) * (V.F / 800);
          const k = (1 - u) * (1 - u);
          g.fillStyle = rgba(C_TEAL, base * (1 - u * 0.8));
          g.beginPath();
          g.arc(q.x + wob + (off.x + hand.x - rest.x) * k, q.y + (off.y + hand.y - rest.y) * k, Math.max(1.6, 3.1 - u * 1.4), 0, Math.PI * 2);
          g.fill();
        }
      }

      // grab ring
      if (!drag) {
        const pulse = 0.5 + 0.5 * Math.sin(clock * 3.2);
        const nudge = clamp(1 - (clock - ui.nudgeAt) / 0.5, 0, 1);
        g.strokeStyle = rgba(C_TEAL, 0.35 + 0.35 * pulse + 0.3 * nudge);
        g.lineWidth = 2 + nudge * 2;
        g.beginPath();
        g.arc(bx, by, br * (2.1 + 0.35 * pulse + nudge * 0.6), 0, Math.PI * 2);
        g.stroke();
      } else {
        g.strokeStyle = rgba(C_TEAL, 0.5);
        g.lineWidth = 2;
        g.lineCap = 'round';
        g.beginPath();
        g.moveTo(hand.x, hand.y);
        g.lineTo(bx, by);
        g.stroke();
      }
      drawBall(g, bx, by, br);

      // keyboard power meter
      if (kb.active) {
        const mx = hand.x - br * 5.2;
        const mh = 64;
        const my = hand.y - mh + br;
        g.fillStyle = 'rgba(20,24,38,.9)';
        g.fillRect(mx - 1, my - 1, 10, mh + 2);
        const lvl = kb.charging ? chargeLevel() : 0;
        g.fillStyle = C_TEAL;
        g.fillRect(mx, my + mh * (1 - lvl), 8, mh * lvl);
        const sweet = (1 - 0.3) / 1.2;
        g.fillStyle = C_AMBER;
        g.fillRect(mx - 3, my + mh * (1 - sweet) - 1, 14, 2);
      }

      // first-throw hint
      if (ui.playerThrows < 2 && gameNo === 1 && !drag) {
        g.save();
        g.font = '600 12px system-ui, -apple-system, "Segoe UI", sans-serif';
        g.textBaseline = 'middle';
        g.fillStyle = 'rgba(233,236,245,.82)';
        const tx = hand.x + br * 3.4;
        const lines = V.compact ? ['Flick the ball', 'up the table'] : ['Flick the ball up the table', 'or \u2190 \u2192 \u2191 \u2193 to aim, hold space'];
        lines.forEach((ln, i) => {
          if (i === 1) g.fillStyle = 'rgba(233,236,245,.55)';
          g.fillText(ln, tx, hand.y - br * 0.4 + i * 16);
        });
        g.restore();
      }
    }
  }

  function frame(ts) {
    if (destroyed) return;
    raf = win.requestAnimationFrame(frame);
    const dt = lastTs ? Math.min(0.05, Math.max(0, (ts - lastTs) / 1000)) : 0;
    lastTs = ts;
    clock += dt;
    if (!model) return;
    update(dt);
    draw();
  }

  // --- start ----------------------------------------------------------------------
  newGame(false);
  layout();
  raf = win.requestAnimationFrame(frame);
  if (doc.activeElement === doc.body || doc.activeElement == null) {
    try {
      wrap.focus({ preventScroll: true });
    } catch {
      /* focus is optional */
    }
  }

  const handle = {
    destroy() {
      if (destroyed) return;
      destroyed = true;
      win.cancelAnimationFrame(raf);
      if (resizeObs) resizeObs.disconnect();
      else win.removeEventListener('resize', layout);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointercancel', onPointerUp);
      wrap.removeEventListener('keydown', onKeyDown);
      wrap.removeEventListener('keyup', onKeyUp);
      wrap.removeEventListener('blur', onBlur);
      skipBtn.removeEventListener('click', onSkipClick);
      rematchBtn.removeEventListener('click', onRematch);
      doneBtn.removeEventListener('click', onDone);
      audio.close();
      wrap.remove();
      releaseStyle();
    },
    getState() {
      const s = model.snapshot();
      s.ui = {
        mode: ui.mode,
        layout: view ? (view.compact ? 'compact' : 'wide') : 'unsized',
        size: view ? { w: view.W, h: view.H, dpr } : null,
        game: gameNo,
        canSkip: canSkip(),
        inFlight: !!ui.flight,
        playerThrows: ui.playerThrows,
        shotEvents: counts.shots,
        resultEvents: counts.results,
        lastThrow: lastThrowInfo,
        hand: view ? handScreen() : null,
        flickRefPxPerSec: view ? flickRef() : null,
      };
      return s;
    },
    // Not part of the contract: hooks for automated checks on the dev page.
    debug: {
      model: () => model,
      /** Player throws these exact launch parameters through the normal UI path (no noise, no assist). */
      throwExact(params) {
        if (ui.mode !== 'aim') return null;
        const r = model.throwBall(params);
        ui.playerThrows++;
        launch(r, null);
        return { made: r.made, outcome: r.outcome, cupIndex: r.cupIndex };
      },
      /** Jump the running animation / pause to its end. */
      finishAnimation() {
        if (ui.flight) land();
        if (ui.timer) {
          const fn = ui.timer.fn;
          ui.timer = null;
          fn();
        }
      },
      skip: () => skipAi(),
      /** Auto-plays everyone (the player too) to the end of the game without animation. */
      playToEnd() {
        if (ui.mode === 'over') return false;
        ui.timer = null;
        if (ui.flight) {
          emitShot(ui.flight.r);
          ui.flight = null;
        }
        let guard = 0;
        while (!model.isOver() && guard++ < 5000) {
          const r = model.aiThrow();
          if (!r) break;
          emitShot(r);
        }
        syncCups();
        endGame();
        return true;
      },
    },
  };
  return handle;
}
