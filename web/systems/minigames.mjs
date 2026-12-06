// The bridge between the night and the two mini-games (web/systems/beer-pong.mjs, web/systems/dj-booth.mjs).
//
//   import { launchMini } from './minigames.mjs';
//   const run = await launchMini('beer_pong', withIds, { client, getView, host });
//   run.closed   // a promise: { game, reported, outputs } once the overlay has gone
//   run.close()  // leave now (Escape does the same)
//
// launchMini opens the game in a full-window overlay inside `host` (document.body by default): focus is
// trapped in it, everything else in `host` is inert while it is open, and Escape or the game's own Done
// closes it. The game's ctx is built from the view (the player, who is here with their groups, the
// player's drunk level, the party energy, the clock, and a seed taken from the save, so a replay
// differs night to night but not between undo and redo). The game's own events are translated into
// the director's mini-game events (server/DIRECTOR.md, "Mini-game events") and sent with
// client.miniGame. When the overlay closes it shows what the night made of it: the reaction line and
// the meter changes.
//
// Beer pong. `withIds` is the offer's list: the partner first, then the opponents. An offer that names
// everybody goes straight to the table; otherwise (no names, or the Garage button) a short lobby
// picks a partner and opponents from who is here, pre-filled, and the player can change them.
//   beer_pong_shot     kept, not sent: it feeds the highlights (the streak, a comeback from the last cup)
//   beer_pong_result   -> { game: 'beer_pong', type: 'result', won, cupsLeft, partnerId?, opponentIds,
//                           highlights: { bounces, ballsBack, redemption, streak } }
//                         won: the player's side won. cupsLeft: the winning side's own cups still standing.
//                         bounces / ballsBack: the player's side. streak: the player's side's longest run
//                         of made shots in a row. redemption: the winner was down to one cup while the
//                         other side still had three or more. A rematch is reported as another result.
// The DJ booth. `withIds[0]` is whoever has a request in: they are first (and listed twice) in the
// crowd the booth takes its requests from.
//   dj_set_tick        -> { game: 'dj_booth', type: 'tick', energy, noiseDb }, at most one call every
//                         five seconds (a tick that comes sooner waits and the newest one goes)
//   dj_moment          -> one call each: drop_landed -> drop_hit, trainwreck, request_played and
//                         request_ignored (with requesterId), dead_air -> floor_cleared (twice a set at
//                         most). clean_mix and drop_missed only move the booth's crowd, which reaches the
//                         night through the ticks.
//   crowd energy       -> 'peak' when the booth's crowd reaches 90 (again only after it has dropped
//                         under 75, twice a set at most)
//   Done / Escape      -> { game: 'dj_booth', type: 'set_end', avgEnergy, peakEnergy, trainwrecks }, the
//                         average taken once a second over the time music was playing. A set shorter
//                         than eight seconds of music is not reported.
//
// Everything shown that came from the server goes into the DOM as text.

import { h, avatar, clockTime, hashString, reducedMotion } from './ui-kit.mjs';

export const MINI_INFO = Object.freeze({
  beer_pong: Object.freeze({ title: 'Beer pong', place: 'Garage', icon: '\u{1F3D3}', label: 'Garage beer pong' }),
  dj_booth: Object.freeze({ title: 'The aux', place: 'Living room', icon: '\u{1F3A7}', label: 'The aux console' }),
});

const METERS = [
  { key: 'campusRep', label: 'Campus rep', up: 'good' },
  { key: 'partyEnergy', label: 'Energy', up: 'good' },
  { key: 'houseHeat', label: 'House heat', up: 'bad' },
  { key: 'mess', label: 'Mess', up: 'bad' },
  { key: 'drama', label: 'Drama', up: 'bad' },
];

const TICK_GAP_MS = 5000;
const SET_MIN_SECONDS = 8;
const PEAK_AT = 90;
const PEAK_REARM = 75;
const MAX_PEAKS = 2;
const MAX_CLEARS = 2;

/** True when the running night is at the house, where the garage table and the aux console are. */
export function atHouse(view) {
  const sc = view?.scenario;
  if (!sc) return false;
  return sc.hosted === true || /(^|_)house$/.test(String(sc.venue?.id ?? ''));
}

/** The people at the night who can play: humans, not the player. */
export function playersHere(view) {
  const ids = new Set(view?.scenario?.present ?? []);
  return (view?.cast ?? []).filter((c) => ids.has(c.id) && !c.isPet && !c.isPlayer);
}

/** A seed from the save: the same night and the same launch give the same game, the next night does not. */
export function miniSeed(view, game, launch = 0) {
  const d = view?.date ?? {};
  const sc = view?.scenario ?? {};
  return hashString(`kh-mini|${view?.player?.id}|${d.iso}|${d.dayIndex}|${sc.id ?? 'none'}|${game}|${launch}`) >>> 0;
}

// ---------------------------------------------------------------------------------------- beer pong

/** Keeps the shots of one game and turns its result into the director's event. */
export function createPongTracker({ home = [], away = [], playerId } = {}) {
  const homeIds = new Set(home);
  let run = 0;
  let streak = 0;
  const brink = { home: false, away: false };

  function shot(evt) {
    const side = homeIds.has(evt?.by) ? 'home' : 'away';
    if (side === 'home') {
      run = evt.made ? run + 1 : 0;
      streak = Math.max(streak, run);
    }
    const left = evt?.cupsLeft ?? {};
    for (const [s, o] of [['home', 'away'], ['away', 'home']]) {
      if (left[s] === 1 && left[o] >= 3) brink[s] = true;
    }
  }

  // The game's result -> { game: 'beer_pong', type: 'result', ... }. Resets for a rematch.
  function result(res, known = () => true) {
    const winnerSide = res?.winnerSide ?? ((res?.winners ?? []).includes(playerId) ? 'home' : 'away');
    const won = res?.playerWon === true || winnerSide === 'home';
    const cups = res?.cupsLeft ?? {};
    const partnerId = home.find((id) => id !== playerId && known(id));
    const opponentIds = away.filter((id) => known(id));
    const event = {
      game: 'beer_pong',
      type: 'result',
      won,
      cupsLeft: Math.max(0, Number(won ? cups.home : cups.away) || 0),
      opponentIds,
      highlights: {
        bounces: Number(res?.sides?.home?.bounceShots ?? res?.playerBounceShots ?? 0) || 0,
        ballsBack: Number(res?.sides?.home?.ballsBack ?? 0) || 0,
        redemption: brink[winnerSide] === true,
        streak,
      },
    };
    if (partnerId) event.partnerId = partnerId;
    run = 0;
    streak = 0;
    brink.home = false;
    brink.away = false;
    return event;
  }

  return { shot, result };
}

// ------------------------------------------------------------------------------------------- the DJ

const DJ_KINDS = { drop_landed: 'drop_hit', trainwreck: 'trainwreck', request_played: 'request_played', request_ignored: 'request_ignored' };

/**
 * Turns the booth's events into the director's. `send(event)` makes the call; `now()` is a clock in
 * milliseconds; `known(id)` says whether an id is in the cast. Timers go through setTimer/clearTimer.
 */
export function createDjBridge({ send, now = () => Date.now(), known = () => true, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let lastTickAt = -Infinity;
  let held = null;
  let timer = null;
  let peaks = 0;
  let peakArmed = true;
  let clears = 0;
  let samples = 0;
  let sum = 0;
  let peakEnergy = 0;
  let finished = false;

  function sendTick(tick) {
    lastTickAt = now();
    send({ game: 'dj_booth', type: 'tick', energy: tick.energy, noiseDb: tick.noiseDb });
  }

  function flushTick() {
    if (timer !== null) clearTimer(timer);
    timer = null;
    if (held) {
      const tick = held;
      held = null;
      sendTick(tick);
    }
  }

  function tick(evt) {
    const t = { energy: clampEnergy(evt.energy), noiseDb: Math.round((Number(evt.noiseDb) || 0) * 10) / 10 };
    const wait = lastTickAt + TICK_GAP_MS - now();
    if (wait <= 0 && !held) {
      sendTick(t);
      return;
    }
    held = t;
    if (timer === null) timer = setTimer(() => { timer = null; flushTick(); }, Math.max(0, wait));
  }

  const MAX_WRECKS = 2;
  const WRECK_GAP_MS = 20000;
  let wrecks = 0;
  let lastWreckAt = -Infinity;

  function moment(evt) {
    if (evt.kind === 'dead_air') {
      if (clears >= MAX_CLEARS) return;
      clears += 1;
      send({ game: 'dj_booth', type: 'moment', kind: 'floor_cleared' });
      return;
    }
    const kind = DJ_KINDS[evt.kind];
    if (!kind) return;
    if (kind === 'trainwreck') {
      const t = now();
      if (wrecks >= MAX_WRECKS || t - lastWreckAt < WRECK_GAP_MS) return;
      wrecks += 1;
      lastWreckAt = t;
    }
    const event = { game: 'dj_booth', type: 'moment', kind };
    if ((kind === 'request_played' || kind === 'request_ignored') && evt.requestBy != null && known(evt.requestBy)) event.requesterId = evt.requestBy;
    send(event);
  }

  return {
    /** A booth event, as the booth's onEvent gives it. */
    event(evt) {
      if (finished || !evt) return;
      if (Number.isFinite(Number(evt.energy))) watch(clampEnergy(evt.energy));
      if (evt.type === 'dj_set_tick') tick(evt);
      else if (evt.type === 'dj_moment') moment(evt);
    },
    /** One reading of the crowd's energy while music is playing (once a second). */
    sample(energy) {
      if (finished) return;
      const e = clampEnergy(energy);
      samples += 1;
      sum += e;
      watch(e);
    },
    /** The set is over: the held tick goes, then set_end (or nothing for a set that never got going). */
    finish({ playSeconds = 0, trainwrecks = 0, energy } = {}) {
      if (finished) return null;
      flushTick();
      finished = true;
      if (!(playSeconds >= SET_MIN_SECONDS)) return null;
      if (!samples && Number.isFinite(Number(energy))) {
        samples = 1;
        sum = clampEnergy(energy);
      }
      const event = {
        game: 'dj_booth',
        type: 'set_end',
        avgEnergy: samples ? Math.round(sum / samples) : 0,
        peakEnergy: Math.round(peakEnergy),
        trainwrecks: Math.max(0, Math.round(Number(trainwrecks) || 0)),
      };
      send(event);
      return event;
    },
    get stats() {
      return { avgEnergy: samples ? Math.round(sum / samples) : null, peakEnergy: Math.round(peakEnergy), peaks, clears };
    },
  };

  function watch(e) {
    peakEnergy = Math.max(peakEnergy, e);
    if (peakArmed && e >= PEAK_AT && peaks < MAX_PEAKS) {
      peakArmed = false;
      peaks += 1;
      send({ game: 'dj_booth', type: 'moment', kind: 'peak' });
    } else if (!peakArmed && e < PEAK_REARM) {
      peakArmed = true;
    }
  }
}

function clampEnergy(v) {
  const n = Math.round(Number(v) || 0);
  return n < 0 ? 0 : n > 100 ? 100 : n;
}

// ------------------------------------------------------------------------------------------- styles

const CSS = `
.kh-mini{position:fixed;inset:0;z-index:90;display:flex;flex-direction:column;background:#05060a;color:var(--kh-text,#e9ecf5);font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;font-size:14px;line-height:1.4;animation:kh-mini-in .18s ease-out both}
.kh-mini *{box-sizing:border-box}
.kh-mini [hidden]{display:none!important}
.kh-mini .kh-mini-bar{flex:0 0 auto;display:flex;align-items:center;gap:12px;min-height:52px;padding:6px 12px 6px 14px;background:var(--kh-panel,#141826);border-bottom:1px solid var(--kh-line,#262d45)}
.kh-mini .kh-mini-bar[hidden]{display:none}
.kh-mini .kh-mini-badge{flex:0 0 auto;width:36px;height:36px;border-radius:11px;display:grid;place-items:center;font-size:19px;background:linear-gradient(140deg,rgba(45,226,230,.28),rgba(45,226,230,.06));box-shadow:inset 0 0 0 1px rgba(45,226,230,.35)}
.kh-mini .kh-mini-bar-text{display:grid;min-width:0;flex:1 1 auto}
.kh-mini .kh-mini-bar-title{font-weight:750;font-size:15px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.kh-mini .kh-mini-bar-sub{color:var(--kh-dim,#8b93ab);font-size:12.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.kh-mini .kh-mini-stage{position:relative;flex:1 1 auto;min-height:0;overflow:hidden}
.kh-mini .kh-mini-stage>*{position:absolute;inset:0}
.kh-mini .kh-mini-sheet{position:absolute;inset:0;z-index:5;display:grid;place-items:center;padding:20px;overflow:auto;background:radial-gradient(1200px 700px at 50% 0%,rgba(45,226,230,.08),transparent 60%),rgba(5,6,10,.86);-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px)}
.kh-mini .kh-mini-sheet[hidden]{display:none}
.kh-mini .kh-mini-card{width:min(100%,460px);display:grid;gap:18px;padding:24px 22px 20px;border-radius:24px;background:var(--kh-panel,#141826);border:1px solid var(--kh-line,#262d45);box-shadow:0 30px 90px rgba(0,0,0,.55),0 0 0 1px rgba(255,255,255,.02);animation:kh-mini-rise .26s cubic-bezier(.2,.8,.2,1) both}
.kh-mini .kh-mini-head{display:flex;gap:14px;align-items:center;min-width:0}
.kh-mini .kh-mini-head-icon{flex:0 0 auto;width:52px;height:52px;border-radius:16px;display:grid;place-items:center;font-size:27px;background:linear-gradient(140deg,rgba(45,226,230,.3),rgba(45,226,230,.05));box-shadow:inset 0 0 0 1px rgba(45,226,230,.4),0 0 26px rgba(45,226,230,.18)}
.kh-mini .kh-mini-head h2{margin:0;font-size:21px;line-height:1.2;overflow-wrap:anywhere}
.kh-mini .kh-mini-head p{margin:2px 0 0;color:var(--kh-dim,#8b93ab);font-size:13.5px;overflow-wrap:anywhere}
.kh-mini .kh-mini-label{font-size:11.5px;font-weight:750;letter-spacing:.14em;text-transform:uppercase;color:var(--kh-dim,#8b93ab)}
.kh-mini .kh-mini-seg{display:inline-flex;padding:3px;border-radius:12px;background:var(--kh-bg,#0b0d14);border:1px solid var(--kh-line,#262d45);gap:3px}
.kh-mini .kh-mini-seg button{min-height:40px;min-width:76px;padding:6px 14px;border-radius:9px;border:0;background:transparent;color:var(--kh-dim,#8b93ab);font:inherit;font-weight:700;cursor:pointer}
.kh-mini .kh-mini-seg button[aria-pressed="true"]{background:var(--kh-panel-2,#1b2033);color:var(--kh-text,#e9ecf5);box-shadow:inset 0 0 0 1px rgba(45,226,230,.45)}
.kh-mini .kh-mini-seg button:disabled{opacity:.4;cursor:default}
.kh-mini .kh-mini-teams{display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr);gap:12px;align-items:start}
.kh-mini .kh-mini-team{display:grid;gap:8px;min-width:0}
.kh-mini .kh-mini-vs{align-self:center;color:var(--kh-dim,#8b93ab);font-weight:800;font-size:12px;letter-spacing:.12em;padding-top:18px}
.kh-mini .kh-mini-slot{display:flex;align-items:center;gap:8px;min-height:44px;padding:4px 6px 4px 4px;border-radius:14px;background:var(--kh-panel-2,#1b2033);border:1px solid var(--kh-line,#262d45);min-width:0}
.kh-mini .kh-mini-slot-you{padding-right:12px}
.kh-mini .kh-mini-slot-name{font-weight:650;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.kh-mini .kh-mini-select{flex:1 1 auto;min-width:0;min-height:36px;border:0;border-radius:10px;padding:4px 8px;background:transparent;color:var(--kh-text,#e9ecf5);font:inherit;font-weight:650;cursor:pointer;text-overflow:ellipsis}
.kh-mini .kh-mini-select:focus-visible{outline:2px solid var(--kh-teal,#2de2e6);outline-offset:1px}
.kh-mini .kh-mini-select option{background:var(--kh-panel,#141826);color:var(--kh-text,#e9ecf5)}
.kh-mini .kh-mini-note{margin:0;color:var(--kh-dim,#8b93ab);font-size:13.5px;overflow-wrap:anywhere}
.kh-mini .kh-mini-actions{display:flex;gap:10px;justify-content:flex-end;flex-wrap:wrap}
.kh-mini .kh-mini-btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:44px;padding:8px 18px;border-radius:13px;border:1px solid var(--kh-line,#262d45);background:var(--kh-panel-2,#1b2033);color:var(--kh-text,#e9ecf5);font:inherit;font-weight:700;cursor:pointer;white-space:nowrap}
.kh-mini .kh-mini-btn:hover:not(:disabled){border-color:#39426a;background:#232a42}
.kh-mini .kh-mini-btn:disabled{opacity:.45;cursor:default}
.kh-mini .kh-mini-btn-primary{border-color:transparent;background:linear-gradient(180deg,#4cebee,var(--kh-teal,#2de2e6));color:#041316;box-shadow:0 6px 24px rgba(45,226,230,.25)}
.kh-mini .kh-mini-btn-primary:hover:not(:disabled){background:linear-gradient(180deg,#6ff3f5,#3ae0e3);border-color:transparent}
.kh-mini .kh-mini-btn-ghost{background:transparent}
.kh-mini .kh-mini-btn-small{min-height:40px;padding:6px 14px;font-size:13px;border-radius:11px}
.kh-mini :focus-visible{outline:2px solid var(--kh-teal,#2de2e6);outline-offset:2px}
.kh-mini .kh-mini-react{display:grid;gap:10px;padding:14px;border-radius:16px;background:var(--kh-panel-2,#1b2033);border:1px solid var(--kh-line,#262d45)}
.kh-mini .kh-mini-line{display:flex;gap:10px;align-items:flex-start;min-width:0}
.kh-mini .kh-mini-line>span:last-child{min-width:0;display:grid;gap:2px}
.kh-mini .kh-mini-who{font-size:12.5px;font-weight:700;color:var(--kh-dim,#8b93ab)}
.kh-mini .kh-mini-say{font-size:15px;overflow-wrap:anywhere}
.kh-mini .kh-mini-line-by .kh-mini-say{font-size:13.5px;color:#c7cce0}
.kh-mini .kh-mini-chips{display:flex;flex-wrap:wrap;gap:8px}
.kh-mini .kh-mini-chip{display:inline-flex;align-items:center;gap:6px;min-height:28px;padding:3px 11px;border-radius:999px;font-size:13px;font-weight:650;background:var(--kh-panel-2,#1b2033);border:1px solid var(--kh-line,#262d45);white-space:nowrap;font-variant-numeric:tabular-nums}
.kh-mini .kh-mini-chip-good{color:var(--kh-good,#5be38b);border-color:rgba(91,227,139,.4);background:rgba(91,227,139,.08)}
.kh-mini .kh-mini-chip-bad{color:var(--kh-bad,#ff5d5d);border-color:rgba(255,93,93,.4);background:rgba(255,93,93,.08)}
.kh-mini .kh-mini-chip-pad{padding-left:3px}
.kh-mini .kh-mini-stats{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
.kh-mini .kh-mini-stat{display:grid;gap:2px;padding:10px 12px;border-radius:14px;background:var(--kh-bg,#0b0d14);border:1px solid var(--kh-line,#262d45);min-width:0}
.kh-mini .kh-mini-stat b{font-size:19px;font-variant-numeric:tabular-nums}
.kh-mini .kh-mini-stat span{font-size:12px;color:var(--kh-dim,#8b93ab)}
.kh-mini .kh-mini-wait{display:flex;align-items:center;gap:10px;color:var(--kh-dim,#8b93ab)}
.kh-mini .kh-mini-spin{width:18px;height:18px;border-radius:50%;border:2px solid var(--kh-line,#262d45);border-top-color:var(--kh-teal,#2de2e6);animation:kh-mini-spin .8s linear infinite}
@keyframes kh-mini-in{from{opacity:0}to{opacity:1}}
@keyframes kh-mini-rise{from{opacity:0;transform:translateY(12px) scale(.98)}to{opacity:1;transform:none}}
@keyframes kh-mini-spin{to{transform:rotate(360deg)}}
@media (max-width:520px){
.kh-mini .kh-mini-teams{grid-template-columns:minmax(0,1fr)}
.kh-mini .kh-mini-vs{padding:0;justify-self:center}
.kh-mini .kh-mini-card{padding:20px 16px 16px;border-radius:20px}
.kh-mini .kh-mini-actions .kh-mini-btn{flex:1 1 auto}
.kh-mini .kh-mini-sheet{padding:12px}
}
@media (prefers-reduced-motion:reduce){
.kh-mini,.kh-mini .kh-mini-card{animation:none}
.kh-mini .kh-mini-spin{animation-duration:2.4s}
}
`;

let styleNode = null;
let styleUsers = 0;
function acquireStyle(doc) {
  if (!styleNode || !styleNode.isConnected) {
    styleNode = doc.createElement('style');
    styleNode.setAttribute('data-kh-mini', '');
    styleNode.textContent = CSS;
    doc.head.append(styleNode);
  }
  styleUsers += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    styleUsers -= 1;
    if (styleUsers <= 0 && styleNode) {
      styleNode.remove();
      styleNode = null;
      styleUsers = 0;
    }
  };
}

// ---------------------------------------------------------------------------------------- the overlay

const launches = new Map(); // `${date}|${scenario}|${game}` -> how many times it was opened tonight
let openRun = null;

const nameOf = (person) => (person?.isPlayer ? 'You' : person?.displayName ?? person?.name ?? 'Someone');
const signed = (n) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n)}`;

function listNames(names) {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

/**
 * Opens `game` ('beer_pong' or 'dj_booth') in a full-window overlay.
 * Resolves to { close(), closed: Promise, game (the mounted game's handle, for tests), phase }.
 */
export async function launchMini(game, withIds = [], { client, getView = () => client?.view ?? null, host = null, toast = () => {} } = {}) {
  const info = MINI_INFO[game];
  if (!info) throw new Error(`no mini-game called ${game}`);
  if (openRun) return openRun.handle;
  const doc = host?.ownerDocument ?? document;
  const parent = host ?? doc.body;
  const win = doc.defaultView ?? window;
  const view0 = getView();
  if (!view0) throw new Error('no game running');

  const castById = new Map((view0.cast ?? []).map((c) => [c.id, c]));
  const known = (id) => castById.has(id);
  const me = (view0.cast ?? []).find((c) => c.isPlayer) ?? { id: view0.player?.id, displayName: view0.player?.name, isPlayer: true, drunk: 0 };
  const here = playersHere(view0);
  const launchKey = `${view0.date?.iso}|${view0.scenario?.id ?? 'none'}|${game}`;
  const launchNo = launches.get(launchKey) ?? 0;
  launches.set(launchKey, launchNo + 1);
  const seed = miniSeed(view0, game, launchNo);
  const opener = doc.activeElement instanceof win.HTMLElement ? doc.activeElement : null;

  // What the night made of it.
  const report = { calls: 0, failed: null, outputs: [], reactions: [], world: {}, results: [], setEnd: null, setStats: null };
  let chain = Promise.resolve();
  const startedScenarioId = view0.scenario?.id ?? null;
  function send(event) {
    if (startedScenarioId && getView()?.scenario?.id !== startedScenarioId) {
      report.failed = 'The night ended while you were playing.';
      return;
    }
    report.calls += 1;
    chain = chain.then(async () => {
      if (startedScenarioId && getView()?.scenario?.id !== startedScenarioId) {
        report.failed = 'The night ended while you were playing.';
        return;
      }
      try {
        const answer = await client.miniGame(event);
        for (const o of answer?.outputs ?? []) {
          report.outputs.push(o);
          if (o?.type === 'reaction' && o.reaction) report.reactions.push(o.reaction);
          if (o?.type === 'world' && o.deltas) for (const [k, v] of Object.entries(o.deltas)) report.world[k] = (report.world[k] ?? 0) + (Number(v) || 0);
        }
      } catch (error) {
        report.failed = error;
      }
    });
    return chain;
  }

  // ---- the frame ----------------------------------------------------------------------------------

  const releaseStyle = acquireStyle(doc);
  const barTitle = h('span', { class: 'kh-mini-bar-title' }, info.label);
  const barSub = h('span', { class: 'kh-mini-bar-sub' });
  const leaveBtn = h('button', { class: 'kh-mini-btn kh-mini-btn-small kh-mini-btn-ghost', type: 'button', on: { click: () => leave() } }, 'Leave table');
  const bar = h('div', { class: 'kh-mini-bar', hidden: true },
    h('span', { class: 'kh-mini-badge', attrs: { 'aria-hidden': 'true' } }, info.icon),
    h('span', { class: 'kh-mini-bar-text' }, barTitle, barSub),
    leaveBtn);
  const stage = h('div', { class: 'kh-mini-stage' });
  const sheet = h('div', { class: 'kh-mini-sheet', hidden: true });
  stage.append(sheet);
  const overlay = h('div', {
    class: 'kh-mini', attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': info.label },
    data: { game },
  }, bar, stage);

  // The page behind is inert while the overlay is up.
  const inertBefore = new Map();
  for (const child of [...parent.children]) {
    if (child === overlay || child.tagName === 'SCRIPT' || child.tagName === 'STYLE') continue;
    inertBefore.set(child, child.inert === true);
    child.inert = true;
  }
  parent.append(overlay);

  let phase = 'lobby'; // lobby | playing | closing | summary | closed
  let mounted = null; // the game's handle
  let gameRoot = null;
  let sampler = null;
  let bridge = null;
  let resolveClosed;
  const closed = new Promise((resolve) => { resolveClosed = resolve; });

  function focusables() {
    return [...overlay.querySelectorAll('button, select, input, textarea, a[href], [tabindex]')]
      .filter((n) => !n.disabled && n.tabIndex >= 0 && n.getClientRects().length > 0 && !n.closest('[hidden]'));
  }

  function onKeyDown(e) {
    if (e.key === 'Escape') {
      if (e.defaultPrevented) return;
      e.preventDefault();
      e.stopPropagation();
      if (phase === 'summary') finish();
      else leave();
      return;
    }
    if (e.key === 'Tab') {
      const list = focusables();
      if (!list.length) {
        e.preventDefault();
        return;
      }
      const first = list[0];
      const last = list[list.length - 1];
      const active = doc.activeElement;
      if (e.shiftKey && (active === first || !overlay.contains(active))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || !overlay.contains(active))) {
        e.preventDefault();
        first.focus();
      }
    }
    e.stopPropagation(); // the page's own shortcuts stay out of the game
  }
  function onFocusIn(e) {
    if (phase === 'closed') return;
    if (!overlay.contains(e.target)) (focusables()[0] ?? overlay).focus?.();
  }
  overlay.addEventListener('keydown', onKeyDown);
  doc.addEventListener('focusin', onFocusIn);

  // ---- sheets -------------------------------------------------------------------------------------

  function showSheet(card, focusEl) {
    sheet.replaceChildren(card);
    sheet.hidden = false;
    (focusEl ?? focusables()[0])?.focus({ preventScroll: true });
  }

  function hideSheet() {
    sheet.hidden = true;
    sheet.replaceChildren();
  }

  function head(icon, title, sub) {
    return h('div', { class: 'kh-mini-head' },
      h('span', { class: 'kh-mini-head-icon', attrs: { 'aria-hidden': 'true' } }, icon),
      h('div', { style: { minWidth: '0' } }, h('h2', null, title), sub ? h('p', null, sub) : null));
  }

  const whenLine = () => {
    const v = getView() ?? view0;
    return `${v.scenario?.title ?? 'Tonight'} · ${clockTime(v.date?.minutes ?? 0)}`;
  };

  // ---- beer pong ----------------------------------------------------------------------------------

  function pongLineup() {
    const ids = (withIds ?? []).filter((id) => here.some((p) => p.id === id));
    if (ids.length >= 3) return { mode: '2v2', partner: ids[0], opponents: ids.slice(1, 3), given: true };
    if (ids.length === 1 && (withIds ?? []).length === 1) return { mode: '1v1', partner: null, opponents: [ids[0]], given: true };
    // Pre-filled picks: the partner is the person who trusts you most, the opponents are whoever is
    // drunkest (they have been holding the table), ties broken by the seed.
    const tie = (p) => hashString(`${seed}|${p.id}`);
    const byTrust = [...here].sort((a, b) => ((b.rel?.trust ?? 0) - (a.rel?.trust ?? 0)) || tie(a) - tie(b));
    const named = ids.filter(Boolean);
    const partner = named[0] ?? byTrust[0]?.id ?? null;
    const rest = here.filter((p) => p.id !== partner && !named.includes(p.id)).sort((a, b) => ((b.drunk ?? 0) - (a.drunk ?? 0)) || tie(a) - tie(b));
    const opponents = [...named.slice(1), ...rest.map((p) => p.id)].slice(0, 2);
    if (here.length >= 3 && partner && opponents.length === 2) return { mode: '2v2', partner, opponents, given: false };
    return { mode: '1v1', partner: null, opponents: [opponents[0] ?? partner].filter(Boolean), given: false };
  }

  function lobby() {
    const pick = pongLineup();
    if (pick.given) {
      startPong(pick);
      return;
    }
    if (!here.length) {
      const back = h('button', { class: 'kh-mini-btn kh-mini-btn-primary', type: 'button', on: { click: () => finish() } }, 'Back to the party');
      showSheet(h('div', { class: 'kh-mini-card' },
        head(info.icon, info.label, whenLine()),
        h('p', { class: 'kh-mini-note' }, 'The table is set up and nobody is here to play. Even the cooler looks lonely.'),
        h('div', { class: 'kh-mini-actions' }, back)), back);
      return;
    }
    let mode = pick.mode;
    const lineup = { partner: pick.partner ?? here[0]?.id, opponents: [...pick.opponents] };
    if (lineup.opponents.length < 2) {
      for (const p of here) if (lineup.opponents.length < 2 && p.id !== lineup.partner && !lineup.opponents.includes(p.id)) lineup.opponents.push(p.id);
    }
    const can2v2 = here.length >= 3;

    const slots = [];
    function slot(role, index, label) {
      const pic = h('span');
      const select = h('select', { class: 'kh-mini-select', attrs: { 'aria-label': label } },
        here.map((p) => h('option', { value: p.id }, p.displayName ?? p.name)));
      const node = h('label', { class: 'kh-mini-slot' }, pic, select);
      const s = { role, index, select, pic, node };
      select.addEventListener('change', () => assign(s, select.value));
      slots.push(s);
      return s;
    }
    const get = (s) => (s.role === 'partner' ? lineup.partner : lineup.opponents[s.index]);
    const set = (s, id) => {
      if (s.role === 'partner') lineup.partner = id;
      else lineup.opponents[s.index] = id;
    };
    function assign(s, id) {
      const before = get(s);
      const clash = slots.find((o) => o !== s && active(o) && get(o) === id);
      if (clash) set(clash, before);
      set(s, id);
      render();
    }
    const active = (s) => (mode === '2v2' ? true : s.role === 'opponent' && s.index === 0);

    const partnerSlot = slot('partner', 0, 'Your partner');
    const opp1 = slot('opponent', 0, 'First opponent');
    const opp2 = slot('opponent', 1, 'Second opponent');
    const youSlot = h('div', { class: 'kh-mini-slot kh-mini-slot-you' }, avatar(me, { size: 32 }), h('span', { class: 'kh-mini-slot-name' }, 'You'));
    const seg1 = h('button', { type: 'button', on: { click: () => { mode = '1v1'; render(); } } }, '1 v 1');
    const seg2 = h('button', { type: 'button', disabled: !can2v2, title: can2v2 ? '' : 'Not enough people here for doubles', on: { click: () => { mode = '2v2'; render(); } } }, '2 v 2');
    const note = h('p', { class: 'kh-mini-note' });
    const go = h('button', { class: 'kh-mini-btn kh-mini-btn-primary', type: 'button', on: { click: () => startPong({ mode, partner: mode === '2v2' ? lineup.partner : null, opponents: mode === '2v2' ? lineup.opponents.slice(0, 2) : [lineup.opponents[0]] }) } }, "Rack 'em up");
    const notNow = h('button', { class: 'kh-mini-btn kh-mini-btn-ghost', type: 'button', on: { click: () => finish() } }, 'Not now');

    function render() {
      seg1.setAttribute('aria-pressed', String(mode === '1v1'));
      seg2.setAttribute('aria-pressed', String(mode === '2v2'));
      partnerSlot.node.hidden = mode !== '2v2';
      opp2.node.hidden = mode !== '2v2';
      for (const s of slots) {
        const id = get(s);
        if (id && s.select.value !== id) s.select.value = id;
        const person = here.find((p) => p.id === id);
        s.pic.replaceChildren(person ? avatar(person, { size: 32 }) : '');
      }
      const them = (mode === '2v2' ? lineup.opponents.slice(0, 2) : [lineup.opponents[0]]).map((id) => castById.get(id)?.displayName ?? 'Someone');
      note.textContent = mode === '2v2'
        ? `You and ${castById.get(lineup.partner)?.displayName ?? 'your partner'} against ${listNames(them)}. Ten cups a side, balls back, re-racks at six, three and one.`
        : `You against ${them[0]}, one on one. Ten cups each, and every cup you lose is a drink.`;
    }

    const card = h('div', { class: 'kh-mini-card' },
      head(info.icon, info.label, whenLine()),
      h('div', { style: { display: 'grid', gap: '8px', justifyItems: 'start' } }, h('span', { class: 'kh-mini-label' }, 'Format'), h('div', { class: 'kh-mini-seg', attrs: { role: 'group', 'aria-label': 'Format' } }, seg1, seg2)),
      h('div', { class: 'kh-mini-teams' },
        h('div', { class: 'kh-mini-team' }, h('span', { class: 'kh-mini-label' }, 'Your side'), youSlot, partnerSlot.node),
        h('span', { class: 'kh-mini-vs', attrs: { 'aria-hidden': 'true' } }, 'VS'),
        h('div', { class: 'kh-mini-team' }, h('span', { class: 'kh-mini-label' }, 'Their side'), opp1.node, opp2.node)),
      note,
      h('div', { class: 'kh-mini-actions' }, notNow, go));
    render();
    showSheet(card, go);
  }

  async function startPong(lineup) {
    hideSheet();
    phase = 'playing';
    let mod;
    try {
      mod = await import('./beer-pong.mjs');
    } catch {
      toast('Beer pong would not load.');
      finish();
      return;
    }
    if (phase !== 'playing') return;
    const v = getView() ?? view0;
    const ids = [lineup.partner, ...lineup.opponents].filter(Boolean);
    const person = (id) => {
      const c = castById.get(id);
      return { id, name: c?.displayName ?? c?.name ?? 'Someone', group: c?.group, drunk: Math.max(0, Math.min(100, Number(c?.drunk) || 0)) };
    };
    const mine = (v.cast ?? []).find((c) => c.isPlayer) ?? me;
    gameRoot = h('div');
    stage.prepend(gameRoot);
    bar.hidden = false;
    const homeNames = ['You', ...(lineup.partner ? [castById.get(lineup.partner)?.displayName ?? 'your partner'] : [])];
    const awayNames = lineup.opponents.map((id) => castById.get(id)?.displayName ?? 'Someone');
    barSub.textContent = `${listNames(homeNames)} vs ${listNames(awayNames)} · ${clockTime(v.date?.minutes ?? 0)}`;
    let tracker = null;
    try {
      mounted = mod.mount(gameRoot, {
        player: { id: mine.id, name: mine.displayName ?? mine.name ?? 'You', group: mine.group },
        cast: [{ id: mine.id, name: mine.displayName ?? 'You', group: mine.group }, ...ids.map(person)],
        teammate: lineup.partner ?? undefined,
        opponents: lineup.opponents,
        drunk: Math.max(0, Math.min(100, Number(mine.drunk) || 0)),
        seed,
        onEvent(evt) {
          if (!tracker) return;
          if (evt?.type === 'beer_pong_shot') tracker.shot(evt);
          else if (evt?.type === 'beer_pong_result') {
            const event = tracker.result(evt, known);
            report.results.push({ event, raw: { cupsLeft: evt.cupsLeft, playerMade: evt.playerMade, playerThrows: evt.playerThrows } });
            send(event);
          }
        },
        onClose: () => leave(),
      });
    } catch (error) {
      toast('Beer pong would not start.');
      finish();
      return;
    }
    const teams = mounted.getState?.().teams ?? {};
    tracker = createPongTracker({ home: (teams.home ?? []).map((m) => m.id), away: (teams.away ?? []).map((m) => m.id), playerId: mine.id });
    gameRoot.querySelector('[tabindex]')?.focus({ preventScroll: true });
  }

  // ------------------------------------------------------------------------------------------ the DJ

  async function startDj() {
    phase = 'playing';
    let mod;
    try {
      mod = await import('./dj-booth.mjs');
    } catch {
      toast('The aux console would not load.');
      finish();
      return;
    }
    if (phase !== 'playing') return;
    const v = getView() ?? view0;
    const requester = (withIds ?? []).find((id) => here.some((p) => p.id === id));
    const crowd = here.map((p) => ({ id: p.id, name: p.displayName ?? p.name, group: p.group }));
    if (requester) {
      const r = crowd.find((p) => p.id === requester);
      crowd.splice(crowd.indexOf(r), 1);
      crowd.unshift(r, { ...r }); // first in line, and twice as likely to ask
    }
    const mine = (v.cast ?? []).find((c) => c.isPlayer) ?? me;
    bridge = createDjBridge({ send, known, setTimer: (fn, ms) => win.setTimeout(fn, ms), clearTimer: (t) => win.clearTimeout(t) });
    gameRoot = h('div');
    stage.prepend(gameRoot);
    bar.hidden = false;
    barSub.textContent = `Aux booth · ${clockTime(v.date?.minutes ?? 0)}`;
    try {
      mounted = mod.mount(gameRoot, {
        player: { id: mine.id, name: mine.displayName ?? mine.name ?? 'You' },
        cast: crowd,
        partyEnergy: Number(v.world?.partyEnergy) || 0,
        clockMinutes: (Number(v.date?.minutes) || 0) - 18 * 60, // the booth counts from 6 PM
        crowdSize: Math.max(6, (v.scenario?.present ?? []).length),
        seed,
        onEvent: (evt) => bridge.event(evt),
        onClose: () => leave(),
      });
    } catch {
      toast('The aux console would not start.');
      finish();
      return;
    }
    let lastPlay = 0;
    sampler = win.setInterval(() => {
      const st = mounted?.model?.state;
      if (!st) return;
      if (st.playSec > lastPlay + 0.5) {
        lastPlay = st.playSec;
        bridge.sample(st.crowd?.energy);
      }
    }, 1000);
    gameRoot.querySelector('[tabindex]')?.focus({ preventScroll: true });
  }

  // ---------------------------------------------------------------------------------------- closing

  // The game stops reporting. Beer pong stays on screen (still, under the summary) until the overlay
  // goes; the booth goes at once, music and all.
  function stopGame() {
    if (sampler !== null) win.clearInterval(sampler);
    sampler = null;
    if (game === 'dj_booth' && bridge && mounted?.model?.state) {
      const st = mounted.model.state;
      report.setStats = { playSeconds: st.playSec ?? 0, score: st.score ?? 0, trainwrecks: st.counters?.trainwrecks ?? 0, peak: bridge.stats.peakEnergy };
      report.setEnd = bridge.finish({ playSeconds: st.playSec ?? 0, trainwrecks: st.counters?.trainwrecks ?? 0, energy: st.crowd?.energy });
    }
    bar.hidden = true;
    if (game === 'beer_pong' && gameRoot) gameRoot.inert = true;
    else destroyGame();
  }

  function destroyGame() {
    try {
      mounted?.destroy?.();
    } catch {
      /* the game is going away either way */
    }
    mounted = null;
    gameRoot?.remove();
    gameRoot = null;
    bar.hidden = true;
  }

  // Leave the game: the last events go out, then the summary (or straight back when nothing counted).
  async function leave() {
    if (phase === 'closing' || phase === 'summary' || phase === 'closed') return;
    const wasPlaying = phase === 'playing';
    phase = 'closing';
    stopGame();
    if (!wasPlaying || report.calls === 0) {
      if (wasPlaying) toast(game === 'beer_pong' ? 'You walked away from the table. No result, no story.' : 'You handed the aux back before anything really played.');
      finish();
      return;
    }
    showSheet(h('div', { class: 'kh-mini-card' },
      head(info.icon, game === 'beer_pong' ? 'Final cups' : 'Last track', whenLine()),
      h('div', { class: 'kh-mini-wait', attrs: { role: 'status' } }, h('span', { class: 'kh-mini-spin' }), 'The room is still talking about it…')));
    await chain;
    if (phase === 'closed') return;
    phase = 'summary';
    summary();
  }

  function summary() {
    const v = getView() ?? view0;
    const now = new Map((v.cast ?? []).map((c) => [c.id, c]));
    const blocks = [];
    let icon = info.icon;
    let title;
    let sub = whenLine();
    if (game === 'beer_pong') {
      const results = report.results;
      const last = results[results.length - 1]?.event;
      const won = results.filter((r) => r.event.won).length;
      const partner = last?.partnerId ? now.get(last.partnerId)?.displayName : null;
      const them = listNames((last?.opponentIds ?? []).map((id) => now.get(id)?.displayName ?? 'Someone'));
      const us = partner ? `You and ${partner}` : 'You';
      icon = last?.won ? '\u{1F3C6}' : '\u{1F37A}';
      title = last?.won
        ? `${us} beat ${them}${last.cupsLeft >= 2 ? ` with ${last.cupsLeft} cups to spare` : ''}`
        : `${them} beat ${us === 'You' ? 'you' : `you and ${partner}`}`;
      if (results.length > 1) sub = `${results.length} games tonight: ${won} won, ${results.length - won} lost`;
      const raw = results[results.length - 1]?.raw;
      if (last && raw) {
        blocks.push(h('div', { class: 'kh-mini-stats' },
          stat(`${raw.playerMade ?? 0}/${raw.playerThrows ?? 0}`, 'your shots'),
          stat(String(last.highlights.streak), 'best streak'),
          stat(String(last.highlights.ballsBack), 'balls back')));
      }
    } else {
      const s = report.setStats ?? {};
      const end = report.setEnd;
      icon = end && end.avgEnergy >= 70 ? '\u{1F525}' : '\u{1F3A7}';
      title = !end ? 'You handed the aux back' : end.avgEnergy >= 70 ? 'The whole place was moving' : end.avgEnergy >= 50 ? 'A solid set' : end.avgEnergy >= 30 ? 'A set nobody will remember' : 'You cleared the floor';
      blocks.push(h('div', { class: 'kh-mini-stats' },
        stat(fmtDur(s.playSeconds ?? 0), 'on the decks'),
        stat(end ? String(end.avgEnergy) : '–', 'crowd, on average'),
        stat(String(s.peak ?? 0), 'crowd at its peak')));
    }
    // The reaction lines.
    const lines = [];
    for (const r of report.reactions.slice(-2)) {
      if (r.speakerId && r.dialogue) {
        const who = now.get(r.speakerId) ?? { id: r.speakerId, displayName: 'Someone' };
        lines.push(h('div', { class: 'kh-mini-line' }, avatar(who, { size: 34 }),
          h('span', null, h('span', { class: 'kh-mini-who' }, nameOf(who)), h('span', { class: 'kh-mini-say' }, r.dialogue))));
      }
      if (r.bystanderId && r.bystanderReaction) {
        const who = now.get(r.bystanderId) ?? { id: r.bystanderId, displayName: 'Someone' };
        lines.push(h('div', { class: 'kh-mini-line kh-mini-line-by' }, avatar(who, { size: 26 }),
          h('span', null, h('span', { class: 'kh-mini-who' }, `${nameOf(who)}, watching`), h('span', { class: 'kh-mini-say' }, r.bystanderReaction))));
      }
    }
    if (lines.length) blocks.push(h('div', { class: 'kh-mini-react' }, lines));
    // The meters and the people.
    const chips = [];
    for (const m of METERS) {
      const d = Math.round(report.world[m.key] ?? 0);
      if (!d) continue;
      const good = (d > 0) === (m.up === 'good');
      chips.push(h('span', { class: `kh-mini-chip ${good ? 'kh-mini-chip-good' : 'kh-mini-chip-bad'}` }, `${m.label} ${signed(d)}`));
    }
    const involved = new Set([...report.results.flatMap((r) => [r.event.partnerId, ...r.event.opponentIds]), ...report.reactions.map((r) => r.speakerId)].filter(Boolean));
    for (const id of involved) {
      const before = castById.get(id)?.rel;
      const after = now.get(id)?.rel;
      if (!before || !after) continue;
      const dt = Math.round((after.trust ?? 0) - (before.trust ?? 0));
      const dx = Math.round((after.tension ?? 0) - (before.tension ?? 0));
      const person = now.get(id);
      if (dt) chips.push(h('span', { class: `kh-mini-chip kh-mini-chip-pad ${dt > 0 ? 'kh-mini-chip-good' : 'kh-mini-chip-bad'}` }, avatar(person, { size: 20, title: false }), `${person.displayName} trust ${signed(dt)}`));
      if (dx) chips.push(h('span', { class: `kh-mini-chip kh-mini-chip-pad ${dx > 0 ? 'kh-mini-chip-bad' : 'kh-mini-chip-good'}` }, avatar(person, { size: 20, title: false }), `${person.displayName} tension ${signed(dx)}`));
    }
    if (chips.length) blocks.push(h('div', { class: 'kh-mini-chips', attrs: { 'aria-label': 'What changed' } }, chips));
    if (!lines.length && !chips.length) blocks.push(h('p', { class: 'kh-mini-note' }, 'Nobody made a big deal of it. Which, at this house, is its own kind of review.'));
    if (report.failed) blocks.push(h('p', { class: 'kh-mini-note' }, report.failed.code === 'network' ? "The house server didn't hear about all of it. Some of that may not have counted." : 'The night had already moved on, so not all of it counted.'));
    const back = h('button', { class: 'kh-mini-btn kh-mini-btn-primary', type: 'button', on: { click: () => finish() } }, 'Back to the party');
    showSheet(h('div', { class: 'kh-mini-card kh-mini-summary', attrs: { 'aria-live': 'polite' } },
      head(icon, title, sub), blocks, h('div', { class: 'kh-mini-actions' }, back)), back);
  }

  function stat(value, label) {
    return h('div', { class: 'kh-mini-stat' }, h('b', null, value), h('span', null, label));
  }

  function finish() {
    if (phase === 'closed') return;
    if (phase === 'playing' || phase === 'lobby') stopGame();
    destroyGame();
    phase = 'closed';
    overlay.removeEventListener('keydown', onKeyDown);
    doc.removeEventListener('focusin', onFocusIn);
    overlay.remove();
    for (const [child, was] of inertBefore) child.inert = was;
    releaseStyle();
    openRun = null;
    if (opener?.isConnected) opener.focus({ preventScroll: true });
    resolveClosed({ game, reported: report.calls, outputs: report.outputs, reactions: report.reactions, world: { ...report.world } });
  }

  const handle = {
    game,
    closed,
    close: () => {
      if (phase === 'summary') finish();
      else leave();
      return closed;
    },
    get phase() { return phase; },
    get handle() { return mounted; },
    get overlay() { return overlay; },
  };
  openRun = { handle };

  if (!reducedMotion()) overlay.style.animationDuration = '';
  if (game === 'beer_pong') lobby();
  else startDj();
  return handle;
}

function fmtDur(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
