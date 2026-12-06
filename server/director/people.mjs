// Who is where, and who a name in content points at.
import { isTalking, partnerOf } from './relations.mjs';
import { reportIssue } from './run.mjs';
import { unique } from './util.mjs';

// Outside a night out, everyone is "around": ambient beats draw on the whole cast.
export function presentSet(run) {
  const sc = run.state.scenario;
  return new Set(sc ? sc.present : run.eng.cast.ids);
}

export function humansPresent(run) {
  const here = presentSet(run);
  return run.eng.cast.humanIds.filter((id) => here.has(id));
}

export function petPresent(run) {
  const { petId } = run.eng.cast;
  return Boolean(petId) && presentSet(run).has(petId);
}

export function venueOf(run) {
  const { index } = run.eng;
  return index.venues[run.state.scenario?.venueId ?? index.homeVenueId] ?? null;
}

export function atHouse(run) {
  return Boolean(run.state.scenario) && venueOf(run)?.kind === 'house';
}

// Whoever speaks for the house: the owner, or the owner's partner when the player is the owner.
// Never the player; null when nobody can.
export function hostId(run) {
  const { cast } = run.eng;
  const player = run.state.playerId;
  if (cast.ownerId !== player) return cast.ownerId;
  const partner = partnerOf(run, cast.ownerId) ?? cast.seedPartnerOf(cast.ownerId);
  return partner && partner !== player ? partner : null;
}

export function structural(run, name) {
  const { cast } = run.eng;
  if (name === 'player') return run.state.playerId;
  if (name === 'host') return hostId(run);
  if (name === 'owner') return cast.ownerId;
  if (name === 'bridge') return cast.bridgeId;
  return name === 'pet' ? cast.petId : null;
}

// A detail that sticks to someone for the night (a costume, a drink). Null when they have none.
export const propOf = (run, id, key) => run.state.scenario?.props?.[id]?.[key] ?? null;

// A slot name in content: a role cast for this beat first, then the people the engine always knows.
export function resolveRef(run, ctx, name) {
  if (typeof name !== 'string') return null;
  const id = ctx?.roles?.[name] ?? structural(run, name);
  if (!id) reportIssue(run, { kind: 'unresolved_ref', name, beatId: ctx?.beatId ?? null });
  return id ?? null;
}

export function resolveRefs(run, ctx, names) {
  return unique((names ?? []).map((name) => resolveRef(run, ctx, name)).filter(Boolean));
}

export function playerIs(run, key) {
  const { cast } = run.eng;
  const { state } = run;
  const player = state.playerId;
  if (key === 'owner') return cast.ownerId === player;
  if (key === 'host') return cast.ownerId === player || state.scenario?.playerHost === true;
  if (key === 'bridge') return cast.isBridge(player);
  if (key === 'resident') return cast.isResident(player);
  if (key === 'single') return partnerOf(run, player) === null;
  if (key === 'talking') return isTalking(run, player);
  if (key === 'dating') return partnerOf(run, player) !== null;
  if (key === 'seeing') return isTalking(run, player) || partnerOf(run, player) !== null;
  return key === 'protected' && cast.isProtected(player);
}
