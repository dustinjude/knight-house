// The clock between nights out: slots of the day, the morning rollover, and the dev jump.
import { AMBIENT_LOW_WATER, SLOT_MINUTES } from './constants.mjs';
import { DirectorError } from './errors.mjs';
import { randInt } from './rng.mjs';
import { logLine } from './run.mjs';
import { dailyDrift, trustOf } from './relations.mjs';
import { dayIndexOf, dayInfo } from './calendar.mjs';
import { playAmbient } from './beats.mjs';
import { gossipRound } from './gossip.mjs';

const SLOTS = Object.values(SLOT_MINUTES);

function requireIdle(run, what) {
  if (run.state.scenario) throw new DirectorError('scenario_running', `${what} has to wait until the night out is over`);
}

// Moves to 10:00 on a later day, applying the daily drift once per day crossed.
export function toMorning(run, days = 1) {
  const { state, eng: { cast } } = run;
  const { clock } = state;
  for (let i = 0; i < days; i++) {
    clock.day += 1;
    dailyDrift(run);
  }
  clock.minutes = SLOT_MINUTES.morning;
  if (days > 0) {
    state.dayTrust = Object.fromEntries(
      cast.humanIds.filter((id) => id !== state.playerId).map((id) => [id, trustOf(run, state.playerId, id)]),
    );
  }
  dropExpiredOffers(state);
  if (days > 0) logLine(run, 'day', dayInfo(run.eng, clock.day).label);
}

// A one-off offer is gone the morning after its last day.
function dropExpiredOffers(state) {
  state.offers = (state.offers ?? []).filter((offer) => offer.untilDay >= state.clock.day);
}

// One slot: the clock moves, up to three ambient beats play (fewer while few are rested), rumours make one round.
function passSlot(run) {
  const { clock } = run.state;
  const next = SLOTS.find((minutes) => minutes > clock.minutes);
  if (next) clock.minutes = next;
  else toMorning(run);
  playAmbient(run, randInt(run.state, 1, 3), undefined, AMBIENT_LOW_WATER);
  gossipRound(run);
  run.eng.hooks.slot?.(run);
}

export function passTime(run) {
  requireIdle(run, 'passTime');
  passSlot(run);
}

export function nextDay(run) {
  requireIdle(run, 'nextDay');
  const today = run.state.clock.day;
  do passSlot(run); while (run.state.clock.day === today);
}

// Dev: straight to that morning. Daily drift for the days skipped, and nothing else.
export function jumpTo(run, iso) {
  requireIdle(run, 'jumpTo');
  const target = dayIndexOf(run.eng, iso);
  const today = run.state.clock.day;
  if (target === null) throw new DirectorError('bad_date', `"${iso}" is not a YYYY-MM-DD date`);
  if (target < today) throw new DirectorError('bad_date', `${iso} is in the past`);
  toMorning(run, target - today);
}
