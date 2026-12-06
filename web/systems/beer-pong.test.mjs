// Unit tests for the pure beer-pong model (no DOM).
//   node --test web/systems/beer-pong.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BEER_PONG,
  createBeerPongModel,
  rackPositions,
  rackCentre,
  throwOrigin,
  simulateBall,
  solveSpeed,
  flickToThrow,
  assistThrow,
  effortToTableY,
  aiErrorScale,
  mulberry32,
  pickTeams,
} from './beer-pong.mjs';

const T = BEER_PONG.table;
const CUP = BEER_PONG.cup;
const RIM_Z = BEER_PONG.rimZ;

const solo = (extra = {}) =>
  createBeerPongModel({
    seed: 1,
    teams: { home: [{ id: 'p', name: 'Pat' }], away: [{ id: 'q', name: 'Quinn' }] },
    playerId: 'p',
    playerDrunk: 0,
    ...extra,
  });

const duo = (extra = {}) =>
  createBeerPongModel({
    seed: 9,
    teams: {
      home: [{ id: 'p', name: 'Pat' }, { id: 'r', name: 'Robin' }],
      away: [{ id: 'q', name: 'Quinn' }, { id: 's', name: 'Sky' }],
    },
    playerId: 'p',
    ...extra,
  });

const WHIFF = { speed: 1, elevationDeg: 10, yawDeg: 0 }; // drops straight to the floor
const alive = (model, side) => model.state.cups[side].filter((c) => c.alive);
const firstAlive = (model, side) => model.state.cups[side].findIndex((c) => c.alive);

/** Home sinks the first standing away cup with an exact throw. */
function sink(model, opts = {}) {
  const side = model.state.turn.side;
  const target = side === 'home' ? 'away' : 'home';
  const cupIndex = opts.cupIndex ?? firstAlive(model, target);
  const aim = model.solveThrow({ cupIndex, bounce: !!opts.bounce });
  assert.ok(aim, 'a throw can be solved for the cup');
  return model.throwBall(aim);
}

/** Burns the away side's turn with two throws that cannot reach anything. */
function burnTurn(model) {
  const side = model.state.turn.side;
  while (!model.isOver() && model.state.turn.side === side) model.throwBall(WHIFF);
}

const sortXY = (list) => list.map((c) => [Number(c.x.toFixed(6)), Number(c.y.toFixed(6))]).sort((a, b) => a[1] - b[1] || a[0] - b[0]);

// ---------------------------------------------------------------------------
// Geometry
// ---------------------------------------------------------------------------

test('dimensions are the real ones, in metres', () => {
  assert.equal(T.length, 2.44);
  assert.equal(T.width, 0.61);
  assert.equal(T.height, 0.76);
  assert.equal(CUP.rimRadius, 0.046);
  assert.equal(CUP.baseRadius, 0.03);
  assert.equal(CUP.height, 0.12);
  assert.equal(BEER_PONG.ball.radius, 0.02);
  assert.equal(BEER_PONG.gravity, 9.81);
  assert.equal(BEER_PONG.tableRestitution, 0.75);
});

test('rack: 10 cups per side in a 4-3-2-1 triangle, tight spacing, all on the table', () => {
  const m = solo();
  for (const side of ['home', 'away']) {
    const cups = m.state.cups[side];
    assert.equal(cups.length, 10);
    assert.ok(cups.every((c) => c.alive));
    assert.equal(m.state.cupsLeft[side], 10);

    // rows: 4, 3, 2, 1 from the table end inwards
    const rows = new Map();
    for (const c of cups) {
      const key = c.y.toFixed(4);
      rows.set(key, (rows.get(key) || 0) + 1);
    }
    const fromEnd = [...rows.entries()].sort((a, b) => (side === 'home' ? a[0] - b[0] : b[0] - a[0])).map((e) => e[1]);
    assert.deepEqual(fromEnd, [4, 3, 2, 1]);

    // spacing: nearest neighbour is exactly one cup spacing away, and rims never overlap
    for (let i = 0; i < cups.length; i++) {
      let nearest = Infinity;
      for (let j = 0; j < cups.length; j++) {
        if (i === j) continue;
        nearest = Math.min(nearest, Math.hypot(cups[i].x - cups[j].x, cups[i].y - cups[j].y));
      }
      assert.ok(Math.abs(nearest - CUP.spacing) < 1e-9, `nearest neighbour ${nearest}`);
      assert.ok(nearest >= 2 * CUP.rimRadius);
      assert.ok(nearest <= 2 * CUP.rimRadius + 0.005, 'cups are racked tight');
    }

    // whole rim on the table
    for (const c of cups) {
      assert.ok(Math.abs(c.x) + CUP.rimRadius <= T.width / 2);
      assert.ok(c.y - CUP.rimRadius >= 0 && c.y + CUP.rimRadius <= T.length);
    }
    // centred on the table's centre line
    assert.ok(Math.abs(cups.reduce((s, c) => s + c.x, 0)) < 1e-9);
  }
  // home rack at the home end, away rack at the far end, mirror images
  assert.ok(m.state.cups.home.every((c) => c.y < 0.5));
  assert.ok(m.state.cups.away.every((c) => c.y > T.length - 0.5));
  const mirrored = m.state.cups.away.map((c) => ({ x: c.x, y: T.length - c.y }));
  assert.deepEqual(sortXY(mirrored), sortXY(m.state.cups.home));
});

test('re-rack formations are tight and keep the rack centre', () => {
  for (const n of [6, 5, 4, 3, 2, 1]) {
    const pos = rackPositions('away', n);
    assert.equal(pos.length, n);
    const cy = pos.reduce((s, p) => s + p.y, 0) / n;
    const cx = pos.reduce((s, p) => s + p.x, 0) / n;
    assert.ok(Math.abs(cy - rackCentre('away').y) < 1e-9);
    assert.ok(Math.abs(cx) < 1e-9);
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        assert.ok(Math.hypot(pos[i].x - pos[j].x, pos[i].y - pos[j].y) >= 2 * CUP.rimRadius, `no overlap in the ${n}-rack`);
      }
    }
  }
});

// ---------------------------------------------------------------------------
// Physics
// ---------------------------------------------------------------------------

test('a known-good straight throw is made', () => {
  // 5.52 m/s at 42 degrees, dead straight: drops into the middle cup of the 3-row
  const m = solo();
  const r = m.throwBall({ speed: 5.52, elevationDeg: 42, yawDeg: 0 });
  assert.equal(r.made, true);
  assert.equal(r.bounced, false);
  assert.equal(r.cupIndex, 5);
  assert.equal(m.state.cups.away[5].alive, false);
  assert.equal(m.state.cupsLeft.away, 9);
  assert.equal(m.state.score.home, 1);
  // result shape
  assert.ok(Array.isArray(r.path) && r.path.length > 10);
  for (const p of r.path) assert.ok(['x', 'y', 'z', 't'].every((k) => Number.isFinite(p[k])));
  for (let i = 1; i < r.path.length; i++) assert.ok(r.path[i].t > r.path[i - 1].t);
  assert.deepEqual({ x: r.path[0].x, y: r.path[0].y, z: r.path[0].z }, throwOrigin('home', 0, 1));
  // it went in through the rim plane, inside the rim
  const cup = m.state.cups.away[5];
  assert.ok(Math.abs(r.landed.z - RIM_Z) < 0.01);
  assert.ok(Math.hypot(r.landed.x - cup.x, r.landed.y - cup.y) < CUP.rimRadius);

  // a slightly softer one finds the front cup instead
  const m2 = solo();
  const r2 = m2.throwBall({ speed: 5.34, elevationDeg: 42, yawDeg: 0 });
  assert.equal(r2.made, true);
  assert.equal(r2.cupIndex, 9);
});

test('solved throws drop into any cup of the full rack, from both ends', () => {
  for (let i = 0; i < 10; i++) {
    const m = solo();
    const r = sink(m, { cupIndex: i });
    assert.equal(r.made, true, `home sinks cup ${i}`);
    assert.equal(r.cupIndex, i);
    const a = solo({ rules: { firstSide: 'away' } });
    const ra = sink(a, { cupIndex: i });
    assert.equal(ra.made, true, `away sinks cup ${i}`);
    assert.equal(ra.cupIndex, i);
    assert.equal(a.state.cupsLeft.home, 9);
  }
});

test('a weak throw falls short', () => {
  // lands on the table well before the rack and skips away
  const m = solo();
  const front = Math.min(...m.state.cups.away.map((c) => c.y)) - CUP.rimRadius;
  const r = m.throwBall({ speed: 4.8, elevationDeg: 42, yawDeg: 0 });
  assert.equal(r.made, false);
  assert.equal(r.cupIndex, -1);
  assert.equal(r.outcome, 'short');
  assert.ok(r.landed.y < front, `landed at ${r.landed.y}, rack starts at ${front}`);
  assert.equal(m.state.cupsLeft.away, 10);

  // so weak it never reaches the table
  const m2 = solo();
  const r2 = m2.throwBall({ speed: 1.5, elevationDeg: 42, yawDeg: 0 });
  assert.equal(r2.made, false);
  assert.equal(r2.outcome, 'short');
  assert.ok(r2.landed.y < 0);
});

test('a hard throw sails long and a sideways one goes wide', () => {
  const long = solo().throwBall({ speed: 7, elevationDeg: 42, yawDeg: 0 });
  assert.equal(long.made, false);
  assert.equal(long.outcome, 'long');
  const wide = solo().throwBall({ speed: 5.5, elevationDeg: 42, yawDeg: 25 });
  assert.equal(wide.made, false);
  assert.equal(wide.outcome, 'wide');
});

test('the table bounces the ball with a restitution of about 0.75', () => {
  const drop = 0.4;
  const z0 = T.height + BEER_PONG.ball.radius + drop;
  const sim = simulateBall({ x: 0, y: 1.2, z: z0 }, { x: 0, y: 0, z: 0 }, []);
  assert.ok(sim.bounces >= 2);
  const firstBounce = sim.events.find((e) => e.type === 'bounce');
  const after = sim.path.filter((p) => p.t > firstBounce.t);
  const secondBounce = sim.events.filter((e) => e.type === 'bounce')[1];
  const apex = Math.max(...after.filter((p) => p.t < secondBounce.t).map((p) => p.z)) - (T.height + BEER_PONG.ball.radius);
  const e = Math.sqrt(apex / drop);
  assert.ok(e > 0.7 && e < 0.76, `effective restitution ${e}`);
});

test('fast balls are never tunnelled through a cup or the table', () => {
  const cups = [{ x: 0, y: 1.2, side: 'away', index: 0 }];
  // straight down the middle of the cup at the speed limit
  const inCup = simulateBall({ x: 0, y: 1.2, z: 1.6 }, { x: 0, y: 0, z: -14 }, cups);
  assert.ok(inCup.made, 'a 14 m/s ball still registers as made');
  assert.equal(inCup.bounces, 0);
  // onto the rim: deflected, not passed through
  const onRim = simulateBall({ x: 0.046, y: 1.2, z: 1.6 }, { x: 0, y: 0, z: -14 }, cups);
  assert.equal(onRim.rimHit, true);
  // onto bare table: it bounces
  const onTable = simulateBall({ x: 0.2, y: 0.6, z: 1.6 }, { x: 0, y: 0, z: -14 }, cups);
  assert.ok(onTable.bounces >= 1);
  assert.ok(onTable.path.every((p) => p.z >= T.height + BEER_PONG.ball.radius - 1e-9 || Math.abs(p.x) > T.width / 2));
});

test('a ball leaving the table area is a miss', () => {
  const m = solo();
  const r = m.throwBall({ speed: 5.5, elevationDeg: 42, yawDeg: 40 });
  assert.equal(r.made, false);
  assert.ok(r.events.some((e) => e.type === 'off'));
  assert.equal(m.state.cupsLeft.away, 10);
});

// ---------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------

test('a bounce shot is detected and removes two cups', () => {
  const m = solo();
  const front = 9; // the single cup at the tip of the triangle
  const r = sink(m, { cupIndex: front, bounce: true });
  assert.equal(r.made, true);
  assert.equal(r.bounced, true);
  assert.equal(r.outcome, 'bounce_made');
  assert.equal(r.cupIndex, front);
  assert.ok(r.events.some((e) => e.type === 'bounce'), 'the ball hit the table first');
  assert.equal(r.cupsRemoved.length, 2);
  assert.equal(r.cupsRemoved[0], front);
  assert.equal(m.state.cupsLeft.away, 8);
  assert.equal(m.state.score.home, 2);
  assert.equal(m.state.stats.bounceShots.home, 1);
  // the second cup is the nearest one that was left
  const extra = m.state.cups.away[r.cupsRemoved[1]];
  const hit = m.state.cups.away[front];
  assert.ok(Math.abs(Math.hypot(extra.x - hit.x, extra.y - hit.y) - CUP.spacing) < 1e-9);
  // a bounce that misses removes nothing
  const m2 = solo();
  const miss = m2.throwBall({ speed: 4.8, elevationDeg: 42, yawDeg: 0 });
  assert.equal(miss.bounced, true);
  assert.equal(miss.made, false);
  assert.equal(m2.state.cupsLeft.away, 10);
});

test('two balls per turn, then the other side throws', () => {
  const m = solo();
  assert.equal(m.state.turn.side, 'home');
  assert.equal(m.state.turn.ballsLeft, 2);
  const a = m.throwBall(WHIFF);
  assert.equal(a.turnOver, false);
  assert.equal(m.state.turn.side, 'home');
  assert.equal(m.state.turn.ballsLeft, 1);
  const b = m.throwBall(WHIFF);
  assert.equal(b.turnOver, true);
  assert.equal(m.state.turn.side, 'away');
  assert.equal(m.state.turn.ballsLeft, 2);
  assert.equal(m.state.turn.throwerId, 'q');

  // 2v2: partners throw one ball each
  const d = duo();
  assert.equal(d.currentThrower().id, 'p');
  d.throwBall(WHIFF);
  assert.equal(d.currentThrower().id, 'r');
  d.throwBall(WHIFF);
  assert.equal(d.currentThrower().id, 'q');
  d.throwBall(WHIFF);
  assert.equal(d.currentThrower().id, 's');
  d.throwBall(WHIFF);
  assert.equal(d.currentThrower().id, 'p');
});

test('balls back: both made in one turn means the same side throws again', () => {
  const m = solo();
  const first = sink(m);
  assert.equal(first.made, true);
  assert.equal(first.ballsBack, false);
  const second = sink(m);
  assert.equal(second.made, true);
  assert.equal(second.ballsBack, true);
  assert.equal(second.turnOver, false);
  assert.equal(m.state.turn.side, 'home');
  assert.equal(m.state.turn.ballsLeft, 2);
  assert.equal(m.state.stats.ballsBack.home, 1);

  // one made, one missed: no balls back
  const n = solo();
  sink(n);
  const miss = n.throwBall(WHIFF);
  assert.equal(miss.ballsBack, false);
  assert.equal(miss.turnOver, true);
  assert.equal(n.state.turn.side, 'away');
  assert.equal(n.state.stats.ballsBack.home, 0);

  // and the rule can be switched off
  const off = solo({ rules: { ballsBack: false } });
  sink(off);
  const last = sink(off);
  assert.equal(last.ballsBack, false);
  assert.equal(off.state.turn.side, 'away');
});

test('automatic re-rack at 6, 3 and 1 cups', () => {
  const m = solo({ rules: { ballsBack: false } });
  const seen = [];
  while (!m.isOver()) {
    if (m.state.turn.side !== 'home') {
      burnTurn(m);
      continue;
    }
    const r = sink(m);
    assert.equal(r.made, true);
    const left = m.state.cupsLeft.away;
    if (r.rerack) {
      seen.push(left);
      assert.deepEqual(sortXY(alive(m, 'away')), sortXY(rackPositions('away', left)), `tight formation at ${left}`);
    }
  }
  assert.deepEqual(seen, [6, 3, 1]);
  assert.equal(m.state.winner, 'home');

  // the last cup stands alone on the rack centre
  const lone = rackPositions('away', 1)[0];
  assert.ok(Math.abs(lone.x) < 1e-12);
  assert.ok(Math.abs(lone.y - rackCentre('away').y) < 1e-12);
});

test('a bounce shot that skips past 6 still triggers that re-rack', () => {
  const m = solo({ rules: { ballsBack: false } });
  const step = (opts) => {
    while (m.state.turn.side !== 'home') burnTurn(m);
    return sink(m, opts);
  };
  step();
  step();
  step(); // 7 left
  assert.equal(m.state.cupsLeft.away, 7);
  const r = step({ bounce: true }); // 7 -> 5
  assert.equal(r.made && r.bounced, true);
  assert.equal(m.state.cupsLeft.away, 5);
  assert.equal(r.rerack, true);
  assert.deepEqual(sortXY(alive(m, 'away')), sortXY(rackPositions('away', 5)));
});

test('the side that gets hit drinks, and gets drunker', () => {
  const m = duo({ rules: { drinkPerCup: 4 } });
  const before = { ...m.state.drunk };
  const r = sink(m);
  assert.equal(r.drinks.length, 1);
  assert.equal(r.drinks[0].id, 'q');
  assert.equal(m.state.drunk.q, before.q + 4);
  assert.equal(m.state.drunk.s, before.s);
  const r2 = sink(m); // partners take turns drinking
  assert.equal(r2.drinks[0].id, 's');
  assert.equal(m.state.drunk.s, before.s + 4);
  assert.equal(m.state.drunk.p, before.p);
  // playerDrunk seeds the player's level
  assert.equal(solo({ playerDrunk: 37 }).state.drunk.p, 37);
});

test('the game ends with a winner when one side is cleared', () => {
  // home never misses: with balls back it runs the table
  const m = solo();
  let throws = 0;
  while (!m.isOver()) {
    const r = sink(m);
    throws++;
    assert.equal(r.made, true);
    assert.ok(throws <= 10);
  }
  assert.equal(throws, 10);
  assert.equal(m.isOver(), true);
  assert.equal(m.state.phase, 'over');
  assert.equal(m.state.winner, 'home');
  assert.equal(m.state.cupsLeft.away, 0);
  assert.equal(m.state.cupsLeft.home, 10);
  assert.equal(m.state.lastShot.made, true);
  assert.equal(m.throwBall({ speed: 5, elevationDeg: 40, yawDeg: 0 }), null, 'no throws after the end');
  assert.equal(m.aiThrow(), null);

  // AI against AI always finishes, and the loser is the side with no cups
  for (const seed of [3, 4, 5]) {
    const g = createBeerPongModel({
      seed,
      teams: { home: [{ id: 'a', name: 'A', skill: 0.8 }], away: [{ id: 'b', name: 'B', skill: 0.8 }] },
      playerId: 'a',
    });
    let n = 0;
    let last = null;
    while (!g.isOver() && n < 3000) {
      last = g.aiThrow();
      n++;
    }
    assert.equal(g.isOver(), true, `seed ${seed} finished in ${n} throws`);
    assert.ok(g.state.winner === 'home' || g.state.winner === 'away');
    const loser = g.state.winner === 'home' ? 'away' : 'home';
    assert.equal(g.state.cupsLeft[loser], 0);
    assert.ok(g.state.cupsLeft[g.state.winner] > 0);
    assert.equal(last.gameOver, true);
    assert.equal(last.winner, g.state.winner);
    assert.equal(g.state.stats.throws, n);
  }
});

// ---------------------------------------------------------------------------
// Determinism and state
// ---------------------------------------------------------------------------

test('determinism: same seed and same throws give identical state', () => {
  const run = (seed) => {
    const m = duo({ seed, playerDrunk: 45 });
    const log = [];
    for (let i = 0; i < 40 && !m.isOver(); i++) {
      const who = m.currentThrower();
      const r = who.isPlayer
        ? m.throwBall({ speed: 5.3 + (i % 5) * 0.06, elevationDeg: 42, yawDeg: (i % 3) - 1 }, { noise: true })
        : m.aiThrow();
      log.push([r.by, r.made, r.cupIndex, r.path.length, r.landed.x, r.landed.y, r.landed.z, r.params.speed]);
    }
    return { state: JSON.stringify(m.state), log: JSON.stringify(log) };
  };
  const a = run(1234);
  const b = run(1234);
  assert.equal(a.state, b.state);
  assert.equal(a.log, b.log);
  const c = run(1235);
  assert.notEqual(a.log, c.log, 'a different seed plays out differently');
});

test('state is plain, serialisable data', () => {
  const m = duo();
  m.aiThrow();
  const s = m.state;
  const copy = JSON.parse(JSON.stringify(s));
  assert.deepEqual(copy, s);
  for (const key of ['cups', 'cupsLeft', 'turn', 'drunk', 'score', 'phase', 'winner', 'teams']) assert.ok(key in s, key);
  assert.equal(typeof s.turn.side, 'string');
  assert.equal(typeof s.turn.ballsLeft, 'number');
  for (const c of s.cups.away) assert.deepEqual(Object.keys(c).sort(), ['alive', 'id', 'x', 'y']);
  assert.deepEqual(m.snapshot(), s);
});

test('skill comes from opts or deterministically from seed + id', () => {
  const a = solo({ seed: 77 });
  const b = solo({ seed: 77 });
  assert.equal(a.state.teams.away[0].skill, b.state.teams.away[0].skill);
  assert.ok(a.state.teams.away[0].skill >= 0.35 && a.state.teams.away[0].skill <= 0.85);
  const fixed = createBeerPongModel({ seed: 1, teams: { home: [{ id: 'p', name: 'P' }], away: [{ id: 'q', name: 'Q', skill: 0.12 }] }, playerId: 'p' });
  assert.equal(fixed.state.teams.away[0].skill, 0.12);
  const skills = new Set();
  for (let seed = 0; seed < 12; seed++) skills.add(solo({ seed }).state.teams.away[0].skill);
  assert.ok(skills.size > 6, 'different seeds give different skills');
});

// ---------------------------------------------------------------------------
// AI
// ---------------------------------------------------------------------------

test('a high-skill sober AI makes clearly more cups than a low-skill drunk one', () => {
  const N = 300;
  const rate = (skill, drunk) => {
    let made = 0;
    for (let i = 0; i < N; i++) {
      const m = createBeerPongModel({
        seed: 5000 + i,
        teams: { home: [{ id: 'p', name: 'P' }], away: [{ id: 'q', name: 'Q', skill, drunk }] },
        playerId: 'p',
        rules: { firstSide: 'away' },
      });
      const r = m.aiThrow(); // one throw at a fresh full rack, same physics as the player
      assert.equal(r.by, 'q');
      if (r.made) made++;
    }
    return made / N;
  };
  const sharp = rate(0.9, 0);
  const sloppy = rate(0.15, 85);
  assert.ok(sharp > 0.4, `sharp ${sharp}`);
  assert.ok(sloppy < 0.25, `sloppy ${sloppy}`);
  assert.ok(sharp - sloppy > 0.2, `sharp ${sharp} vs sloppy ${sloppy}`);
  // and each factor matters on its own
  assert.ok(aiErrorScale(0.9, 0) < aiErrorScale(0.3, 0));
  assert.ok(aiErrorScale(0.6, 0) < aiErrorScale(0.6, 70));
});

test('AI throws come from the far end towards the home rack', () => {
  const m = solo({ rules: { firstSide: 'away' } });
  const r = m.aiThrow();
  assert.equal(r.side, 'away');
  assert.equal(r.targetSide, 'home');
  assert.ok(r.path[0].y > T.length, 'starts behind the far end');
  assert.ok(r.path[5].y < r.path[0].y, 'and travels towards the player');
  assert.ok(r.ai && Number.isInteger(r.ai.targetCup));
});

// ---------------------------------------------------------------------------
// Input mapping (pure part)
// ---------------------------------------------------------------------------

test('a medium-effort flick straight ahead lands in the rack', () => {
  const rack = solo().state.cups.away;
  const front = Math.min(...rack.map((c) => c.y)) - CUP.rimRadius;
  const back = Math.max(...rack.map((c) => c.y)) + CUP.rimRadius;
  for (const effort of [0.85, 0.95, 1.0, 1.05, 1.15, 1.25]) {
    const m = solo();
    const p = flickToThrow({ effort, yawDeg: 0 });
    const r = m.throwBall(p);
    assert.ok(r.made || r.outcome === 'rim_out', `effort ${effort}: ${r.outcome}`);
    assert.ok(r.landed.y > front - 0.03 && r.landed.y < back + 0.03, `effort ${effort} landed at ${r.landed.y}`);
  }
  const exact = solo().throwBall(flickToThrow({ effort: 1, yawDeg: 0 }));
  assert.equal(exact.made, true, 'effort 1.0, dead straight, drops in');
  // softer falls short, harder goes long, and the mapping is monotonic
  assert.equal(solo().throwBall(flickToThrow({ effort: 0.66, yawDeg: 0 })).outcome, 'short');
  assert.equal(solo().throwBall(flickToThrow({ effort: 1.6, yawDeg: 0 })).outcome, 'long');
  let prev = -Infinity;
  for (let e = 0; e <= 2.6; e += 0.05) {
    const y = effortToTableY(e);
    assert.ok(y > prev);
    prev = y;
  }
  // launch speed rises with effort
  assert.ok(flickToThrow({ effort: 0.6 }).speed < flickToThrow({ effort: 1 }).speed);
  assert.ok(flickToThrow({ effort: 1 }).speed < flickToThrow({ effort: 1.5 }).speed);
});

test('a soft flick can bounce in', () => {
  let bounceMakes = 0;
  for (let e = 0.42; e <= 0.621; e += 0.01) {
    const r = solo().throwBall(flickToThrow({ effort: e, yawDeg: 0 }));
    if (r.made && r.bounced) bounceMakes++;
  }
  assert.ok(bounceMakes >= 3, `${bounceMakes} bounce makes on the soft shelf`);
});

test('aim assist nudges a near miss towards the nearest cup, and off means off', () => {
  const m = solo();
  const origin = throwOrigin('home', 0, 1);
  const cups = m.state.cups.away;
  const target = cups[5];
  const dist = Math.hypot(target.x - origin.x, target.y - origin.y);
  // aim 3 cm past the centre of the cup
  const speed = solveSpeed(dist + 0.03, 42, { z0: origin.z });
  const raw = { speed, elevationDeg: 42, yawDeg: 0 };
  assert.deepEqual(assistThrow(raw, origin, cups, 0), raw);
  const helped = assistThrow(raw, origin, cups, 0.5);
  assert.ok(helped.speed < raw.speed, 'pulled back towards the cup');
  const snapped = assistThrow(raw, origin, cups, 1);
  const r = solo().throwBall(snapped);
  assert.equal(r.made, true);
  assert.equal(r.cupIndex, 5);
});

test('release noise grows with how drunk the thrower is', () => {
  const spread = (drunk) => {
    const ys = [];
    for (let i = 0; i < 60; i++) {
      const m = solo({ seed: 100 + i, playerDrunk: drunk });
      const r = m.throwBall({ speed: 7, elevationDeg: 42, yawDeg: 0 }, { noise: true }); // long: lands on the floor untouched
      ys.push(r.params.speed);
    }
    const mean = ys.reduce((a, b) => a + b, 0) / ys.length;
    return Math.sqrt(ys.reduce((a, b) => a + (b - mean) ** 2, 0) / ys.length);
  };
  assert.ok(spread(90) > spread(0) * 3);
  // without the flag the throw is exact
  const exact = solo({ playerDrunk: 90 }).throwBall({ speed: 5.52, elevationDeg: 42, yawDeg: 0 });
  assert.equal(exact.params.speed, 5.52);
  assert.equal(exact.made, true);
});

// ---------------------------------------------------------------------------
// Team picking (pure helper used by mount)
// ---------------------------------------------------------------------------

test('teams: 2v2 when three other people are around, otherwise 1v1', () => {
  const player = { id: 'me', name: 'Me' };
  const cast = [
    { id: 'me', name: 'Me', group: 'g1' },
    { id: 'a', name: 'Ada', group: 'g1' },
    { id: 'b', name: 'Bo', group: 'g2' },
    { id: 'c', name: 'Cy', group: 'g2' },
    { id: 'd', name: 'Di', group: 'g2' },
  ];
  const four = pickTeams({ player, cast }, 42);
  assert.equal(four.home.length, 2);
  assert.equal(four.away.length, 2);
  assert.equal(four.home[0].id, 'me');
  assert.equal(four.home[1].id, 'a', 'the teammate comes from the player\'s own group when possible');
  const ids = [...four.home, ...four.away].map((m) => m.id);
  assert.equal(new Set(ids).size, 4, 'nobody plays twice');
  assert.deepEqual(pickTeams({ player, cast }, 42), four, 'same seed, same teams');

  const two = pickTeams({ player, cast: cast.slice(0, 3) }, 42);
  assert.equal(two.home.length, 1);
  assert.equal(two.away.length, 1);

  for (const ctx of [{ player }, { player, cast: [] }, { player, cast: [player] }, {}, undefined]) {
    const none = pickTeams(ctx, 1);
    assert.equal(none.home.length, 1);
    assert.equal(none.away.length, 1);
    assert.ok(none.away[0].name.length > 0);
  }
  // the house dog does not get a turn
  const withDog = pickTeams({ player, cast: [{ id: 'dog', name: 'Dog', rig: 'quadruped_dog' }, { id: 'a', name: 'Ada' }] }, 3);
  assert.equal(withDog.away[0].id, 'a');
});

test('mulberry32 is deterministic and uniform enough', () => {
  const a = mulberry32(99);
  const b = mulberry32(99);
  let sum = 0;
  for (let i = 0; i < 2000; i++) {
    const v = a();
    assert.equal(v, b());
    assert.ok(v >= 0 && v < 1);
    sum += v;
  }
  assert.ok(Math.abs(sum / 2000 - 0.5) < 0.03);
});
