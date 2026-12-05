#!/usr/bin/env node
// Validates KnightHouseUE5/Content/Data/cast_seed.json.
// Usage: node tools/cast/validate-cast.mjs [path]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PATH = path.resolve(here, '../../KnightHouseUE5/Content/Data/cast_seed.json');

const REQUIRED = ['id', 'name', 'group', 'isResident', 'bedroomNumber', 'familyLinks',
  'archetype', 'recklessLevel', 'loyaltyBaseline', 'metaHumanPreset'];

// Who the player may pick at the start of a new game (humans only, never Grizzly).
// playerSelection.eligible: "residents" | "all_humans" | [ids]
export function selectablePlayers(seed) {
  const humans = (seed.characters ?? []).filter((c) => c.rig !== 'quadruped_dog');
  const eligible = seed.playerSelection?.eligible ?? 'residents';
  if (eligible === 'all_humans') return humans;
  if (Array.isArray(eligible)) return humans.filter((c) => eligible.includes(c.id));
  return humans.filter((c) => c.isResident);
}

export function validateCast(seed) {
  const errors = [];
  const warnings = [];
  const err = (m) => errors.push(m);
  const chars = Array.isArray(seed.characters) ? seed.characters : [];
  if (!chars.length) err('characters[] is missing or empty');

  const byId = new Map();
  for (const c of chars) {
    for (const f of REQUIRED) if (!(f in c)) err(`${c.id ?? c.name ?? '?'}: missing field "${f}"`);
    if (!/^[a-z][a-z0-9_]*$/.test(c.id ?? '')) err(`${c.id}: id must be lower_snake_case`);
    if (byId.has(c.id)) err(`duplicate id "${c.id}"`);
    byId.set(c.id, c);
    for (const f of ['recklessLevel', 'loyaltyBaseline']) {
      if (typeof c[f] !== 'number' || c[f] < 0 || c[f] > 100) err(`${c.id}: ${f} must be a number 0-100`);
    }
  }

  const groupIds = new Set((seed.groups ?? []).map((g) => g.id));
  for (const c of chars) if (!groupIds.has(c.group)) err(`${c.id}: unknown group "${c.group}"`);
  for (const g of seed.groups ?? []) {
    if (g.bridgeCharacterId && !byId.has(g.bridgeCharacterId)) err(`group ${g.id}: unknown bridgeCharacterId`);
  }

  // Counts from the build brief: 36 total = 29 main-crew humans + 1 dog + 6 in Dustin's crew.
  const humans = chars.filter((c) => c.rig !== 'quadruped_dog');
  const count = (pred) => chars.filter(pred).length;
  if (chars.length !== 36) err(`expected 36 characters, found ${chars.length}`);
  if (count((c) => c.group === 'main_crew' && c.rig !== 'quadruped_dog') !== 29) err('expected 29 main-crew humans');
  if (count((c) => c.group === 'dustin_crew') !== 6) err("expected 6 characters in Dustin's crew");
  if (count((c) => c.rig === 'quadruped_dog') !== 1) err('expected exactly 1 dog');

  // House: every bedroom is occupied, and two residents share a room only if they are partners.
  const bedrooms = seed.house?.bedroomCount ?? 6;
  const residents = humans.filter((c) => c.isResident);
  const arePartners = (a, b) => (a.relationshipLinks ?? []).some((l) => l.id === b.id && l.relation === 'partner');
  const rooms = new Map();
  for (const r of residents) {
    if (!Number.isInteger(r.bedroomNumber) || r.bedroomNumber < 1 || r.bedroomNumber > bedrooms) {
      err(`${r.id}: resident needs bedroomNumber 1-${bedrooms}`);
      continue;
    }
    rooms.set(r.bedroomNumber, [...(rooms.get(r.bedroomNumber) ?? []), r]);
  }
  for (let n = 1; n <= bedrooms; n++) {
    const who = rooms.get(n) ?? [];
    if (!who.length) err(`bedroom ${n} has no resident`);
    if (who.length > 2 || (who.length === 2 && !arePartners(who[0], who[1]))) {
      err(`bedroom ${n} is shared by ${who.map((c) => c.id).join(', ')}; only two partners may share a room`);
    }
  }
  for (const c of humans) if (!c.isResident && c.bedroomNumber !== null) err(`${c.id}: non-resident has a bedroomNumber`);
  const owner = byId.get(seed.house?.ownerId);
  if (!owner) err('house.ownerId does not match a character');
  else if (!owner.isResident) err('house owner must be a resident');
  if (!byId.has(seed.house?.petId)) err('house.petId does not match a character');

  // Family and relationship links must point at real ids and be mirrored on the other character.
  for (const field of ['familyLinks', 'relationshipLinks']) {
    for (const c of chars) {
      for (const link of c[field] ?? []) {
        const other = byId.get(link.id);
        if (!other) { err(`${c.id}: ${field} points at unknown id "${link.id}"`); continue; }
        if (!(other[field] ?? []).some((l) => l.id === c.id && l.relation === link.relation)) err(`${c.id} -> ${link.id} ${field} entry is not mirrored`);
      }
    }
  }

  // Same display name twice is fine only with distinct ids plus a disambiguation label.
  const byName = new Map();
  for (const c of chars) byName.set(c.name, [...(byName.get(c.name) ?? []), c]);
  for (const [name, list] of byName) {
    if (list.length > 1 && list.some((c) => !c.disambiguation)) err(`"${name}" appears ${list.length}x; each needs a "disambiguation" label`);
  }

  // Player selection.
  const eligible = seed.playerSelection?.eligible ?? 'residents';
  if (Array.isArray(eligible)) {
    for (const id of eligible) {
      if (!byId.has(id)) err(`playerSelection.eligible lists unknown id "${id}"`);
      else if (byId.get(id).rig === 'quadruped_dog') err(`playerSelection.eligible: "${id}" is not a human`);
    }
  } else if (!['residents', 'all_humans'].includes(eligible)) {
    err('playerSelection.eligible must be "residents", "all_humans" or a list of ids');
  }
  const selectable = selectablePlayers(seed);
  if (!selectable.length) err('nobody is selectable as the player character');
  if (seed.playerCharacterId != null && !selectable.some((c) => c.id === seed.playerCharacterId)) {
    err(`playerCharacterId "${seed.playerCharacterId}" is not one of the selectable characters`);
  }
  if (seed.residentsConfirmed !== true) warnings.push('residentsConfirmed is false: bedroom assignments are provisional');
  const untuned = count((c) => c.archetype === 'unassigned');
  if (untuned) warnings.push(`${untuned} characters still have archetype "unassigned" and default 50/50 stats`);

  return { errors, warnings, total: chars.length, selectable: selectable.map((c) => c.id) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = path.resolve(process.argv[2] ?? DEFAULT_PATH);
  const { errors, warnings, total, selectable } = validateCast(JSON.parse(fs.readFileSync(file, 'utf8')));
  for (const w of warnings) console.log(`warn  ${w}`);
  for (const e of errors) console.log(`ERROR ${e}`);
  if (!errors.length) console.log(`playable at new game: ${selectable.join(', ')}`);
  console.log(errors.length ? `cast_seed.json: ${errors.length} error(s)` : `cast_seed.json OK: ${total} characters`);
  process.exit(errors.length ? 1 : 0);
}
