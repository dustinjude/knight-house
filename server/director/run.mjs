// A "run" is one call into the engine: the engine, the save being changed, and the outputs so far.
// Every internal function takes a run. Public methods open one, do their work and close it.
import { WORLD_STATS, LIMITS } from './constants.mjs';
import { DirectorError } from './errors.mjs';

export function beginRun(eng, state) {
  if (!state || state.version !== 1) throw new DirectorError('bad_state', 'not a director save (version 1)');
  return { eng, state, out: [], world0: { ...state.world }, memo: {}, once: {}, clash: null, recap: null, ripples: [], answered: new Set() };
}

export function emit(run, output) {
  run.out.push(output);
  return output;
}

// Closes the run: one 'world' output if this call moved the world. The outputs are a copy, so a
// caller that edits them in place (a writer pass, a UI trimming options) never reaches the save or
// the content behind it.
export function finishRun(run) {
  const deltas = worldDeltas(run.world0, run.state.world);
  if (Object.keys(deltas).length) run.out.push({ type: 'world', world: { ...run.state.world }, deltas });
  return structuredClone(run.out);
}

export function worldDeltas(before, after) {
  const deltas = {};
  for (const stat of WORLD_STATS) if (after[stat] !== before[stat]) deltas[stat] = after[stat] - before[stat];
  return deltas;
}

export function nextId(state, prefix) {
  state.seq += 1;
  return `${prefix}${state.seq}`;
}

export const stamp = (state) => ({ day: state.clock.day, minutes: state.clock.minutes });

export function logLine(run, kind, text) {
  const { log, clock } = run.state;
  log.push({ day: clock.day, minutes: clock.minutes, kind, text });
  trimStart(log, LIMITS.log);
}

// Content that slipped past the validator (a slot with nobody behind it) is reported here, never thrown.
export function reportIssue(run, issue) {
  run.eng.onIssue?.(issue);
}

// The night's running summary: on the scenario while it runs, on the run while the night is being closed.
export const recapOf = (run) => run.state.scenario?.recap ?? run.recap ?? null;

export function trimStart(list, max) {
  if (list.length > max) list.splice(0, list.length - max);
}
