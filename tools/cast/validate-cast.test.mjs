import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { selectablePlayers, validateCast } from './validate-cast.mjs';

const load = () => JSON.parse(fs.readFileSync(new URL('../../KnightHouseUE5/Content/Data/cast_seed.json', import.meta.url), 'utf8'));
const find = (seed, id) => seed.characters.find((c) => c.id === id);

test('shipped seed is valid: 36 characters, 7 residents in 6 bedrooms', () => {
  const seed = load();
  const r = validateCast(seed);
  assert.deepEqual(r.errors, []);
  const residents = seed.characters.filter((c) => c.isResident && c.rig === 'metahuman').map((c) => c.id).sort();
  assert.deepEqual(residents, ['chance', 'jason', 'julia', 'kelsey', 'sara', 'somaya', 'taran']);
  assert.equal(find(seed, 'kelsey').bedroomNumber, find(seed, 'taran').bedroomNumber);
  assert.equal(seed.house.ownerId, 'kelsey');
});

test('player picker offers the residents by default, never Grizzly', () => {
  const seed = load();
  assert.equal(selectablePlayers(seed).length, 7);
  seed.playerSelection.eligible = 'all_humans';
  const all = selectablePlayers(seed).map((c) => c.id);
  assert.equal(all.length, 35);
  assert.ok(!all.includes('grizzly') && all.includes('rachel_main') && all.includes('rachel_dustin'));
  seed.playerSelection.eligible = ['dustin', 'grizzly'];
  assert.deepEqual(selectablePlayers(seed).map((c) => c.id), ['dustin']);
  assert.ok(validateCast(seed).errors.some((e) => e.includes('not a human')));
});

test('a fixed playerCharacterId must be selectable', () => {
  const seed = load();
  seed.playerCharacterId = 'dustin'; // not a resident
  assert.ok(validateCast(seed).errors.some((e) => e.includes('not one of the selectable')));
  seed.playerCharacterId = 'somaya';
  assert.deepEqual(validateCast(seed).errors, []);
});

test('only partners may share a bedroom, and no bedroom may be empty', () => {
  const seed = load();
  find(seed, 'jason').bedroomNumber = 3; // in with Chance, leaving room 2 empty
  const errors = validateCast(seed).errors;
  assert.ok(errors.some((e) => e.includes('bedroom 2 has no resident')));
  assert.ok(errors.some((e) => e.includes('bedroom 3 is shared')));
});

test('relationship links must be mirrored', () => {
  const seed = load();
  find(seed, 'taran').relationshipLinks = [];
  assert.ok(validateCast(seed).errors.some((e) => e.includes('not mirrored')));
});
