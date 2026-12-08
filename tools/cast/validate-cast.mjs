#!/usr/bin/env node
// Validates data/cast_seed.json.
// Usage: node tools/cast/validate-cast.mjs [path]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PATH = path.resolve(here, '../../data/cast_seed.json');

const REQUIRED = ['id', 'name', 'group', 'isResident', 'bedroomNumber', 'familyLinks',
  'archetype', 'recklessLevel', 'loyaltyBaseline', 'metaHumanPreset'];

// Optional Consequence Director fields (server/DIRECTOR.md, "Cast seed additions").
// A trait or text style given in the seed is fixed; anything left out is rolled per save.
export const TRAIT_NAMES = ['reckless', 'loyalty', 'social', 'petty', 'romantic', 'chill', 'chatty'];
export const TEXT_STYLES = ['lower', 'proper', 'caps', 'emoji', 'dry', 'stretch'];
export const SOCIAL_KEYS = ['protectedCouples', 'noRomanceIds', 'noRomancePairs'];
// The labels scenario content may filter on. A tag outside this list is an error here, so a typo in
// the seed cannot quietly make a person invisible to every tag-filtered beat.
export const TAG_VOCABULARY = [
  'stoner', 'gamer', 'film_buff', 'music_head', 'hip_hop', 'raver', 'concert_goer', 'sports_fan',
  'adventurer', 'traveler', 'outdoorsy', 'climber', 'cyclist', 'hippie', 'free_spirit', 'flirt', 'shy',
  'laid_back', 'high_energy', 'immature', 'quiet', 'shot_maker', 'always_out', 'down_for_anything', 'easygoing'
];
// The two older stats are the same thing as these traits, and count as "given" only when not 50.
const LEGACY_TRAITS = { reckless: 'recklessLevel', loyalty: 'loyaltyBaseline' };

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const pairKey = (a, b) => [a, b].sort().join('|');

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
    if ('traits' in c) {
      if (!isObject(c.traits)) err(`${c.id}: traits must be an object`);
      else {
        for (const [name, value] of Object.entries(c.traits)) {
          if (!TRAIT_NAMES.includes(name)) err(`${c.id}: unknown trait "${name}" (traits are ${TRAIT_NAMES.join(', ')})`);
          else if (!Number.isInteger(value) || value < 0 || value > 100) err(`${c.id}: traits.${name} must be an integer 0-100`);
          else if (LEGACY_TRAITS[name] && c[LEGACY_TRAITS[name]] !== 50 && c[LEGACY_TRAITS[name]] !== value) {
            warnings.push(`${c.id}: traits.${name} (${value}) and ${LEGACY_TRAITS[name]} (${c[LEGACY_TRAITS[name]]}) disagree; set only one`);
          }
        }
      }
    }
    if ('textStyle' in c && !TEXT_STYLES.includes(c.textStyle)) {
      err(`${c.id}: textStyle must be one of ${TEXT_STYLES.join(', ')}`);
    }
    // lore is what the owner said about the person. Writers read it; the game never shows it.
    if ('lore' in c && (typeof c.lore !== 'string' || !c.lore.trim())) err(`${c.id}: lore must be a non-empty string`);
    if ('tags' in c) {
      if (!Array.isArray(c.tags)) err(`${c.id}: tags must be a list of tags`);
      else {
        const seen = new Set();
        for (const tag of c.tags) {
          if (typeof tag !== 'string' || !TAG_VOCABULARY.includes(tag)) {
            err(`${c.id}: unknown tag ${JSON.stringify(tag)} (the vocabulary is in server/DIRECTOR.md, "Cast seed additions")`);
          } else if (seen.has(tag)) err(`${c.id}: tag "${tag}" is listed twice`);
          seen.add(tag);
        }
      }
    }
  }

  const groupIds = new Set((seed.groups ?? []).map((g) => g.id));
  for (const c of chars) if (!groupIds.has(c.group)) err(`${c.id}: unknown group "${c.group}"`);
  for (const g of seed.groups ?? []) {
    if (g.bridgeCharacterId && !byId.has(g.bridgeCharacterId)) err(`group ${g.id}: unknown bridgeCharacterId`);
  }

  // Counts from the build brief: 38 total = 31 main-crew humans + 1 dog + 6 in Dustin's crew.
  const humans = chars.filter((c) => c.rig !== 'quadruped_dog');
  const count = (pred) => chars.filter(pred).length;
  if (chars.length !== 38) err(`expected 38 characters, found ${chars.length}`);
  if (count((c) => c.group === 'main_crew' && c.rig !== 'quadruped_dog') !== 31) err('expected 31 main-crew humans');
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
  if (seed.house && 'petKind' in seed.house && (typeof seed.house.petKind !== 'string' || !seed.house.petKind.trim())) {
    err('house.petKind must be a non-empty string (it renders as {pet.kind}: "Lab")');
  }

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

  // friendLinks: real friendships between two humans. Undirected: listing it on one side is enough,
  // and listing it on both is fine as long as the two agree on what it is over.
  const friendOver = new Map();
  for (const c of chars) {
    if (!('friendLinks' in c)) continue;
    if (!Array.isArray(c.friendLinks)) { err(`${c.id}: friendLinks must be a list of { id, over }`); continue; }
    if (c.rig === 'quadruped_dog' && c.friendLinks.length) { err(`${c.id}: friendLinks are between humans`); continue; }
    const mine = new Set();
    c.friendLinks.forEach((link, i) => {
      const where = `${c.id}: friendLinks[${i}]`;
      if (!isObject(link) || typeof link.id !== 'string') { err(`${where} must be { id, over }`); return; }
      if ('over' in link && (typeof link.over !== 'string' || !link.over.trim())) err(`${where}.over must be a non-empty string`);
      if (link.id === c.id) { err(`${where} points at ${c.id} itself`); return; }
      const other = byId.get(link.id);
      if (!other) { err(`${where} points at unknown id "${link.id}"`); return; }
      if (other.rig === 'quadruped_dog') { err(`${where}: "${link.id}" is not a human`); return; }
      if (mine.has(link.id)) { err(`${where} repeats ${link.id}`); return; }
      mine.add(link.id);
      const key = pairKey(c.id, link.id);
      const over = typeof link.over === 'string' ? link.over.trim() : null;
      if (friendOver.has(key) && over && friendOver.get(key) && friendOver.get(key) !== over) {
        warnings.push(`${key.replace('|', ' + ')}: the two friendLinks entries disagree on "over" ("${friendOver.get(key)}" and "${over}")`);
      }
      if (!friendOver.get(key)) friendOver.set(key, over);
    });
  }

  // social: romance guards for the Consequence Director. Every entry names existing humans.
  // Returns the pair as [a, b] when it is two different existing human ids, else null (after reporting).
  const humanPair = (pair, where) => {
    if (!Array.isArray(pair) || pair.length !== 2 || pair.some((id) => typeof id !== 'string')) {
      err(`${where} must be a pair of two ids`);
      return null;
    }
    let ok = true;
    for (const id of pair) {
      if (!byId.has(id)) { err(`${where} names unknown id "${id}"`); ok = false; }
      else if (byId.get(id).rig === 'quadruped_dog') { err(`${where}: "${id}" is not a human`); ok = false; }
    }
    if (ok && pair[0] === pair[1]) { err(`${where} names "${pair[0]}" twice`); ok = false; }
    return ok ? pair : null;
  };
  const pairList = (key) => {
    const list = seed.social[key];
    if (list === undefined) return [];
    if (!Array.isArray(list)) { err(`social.${key} must be a list of [id, id] pairs`); return []; }
    const seen = new Set();
    const out = [];
    list.forEach((raw, i) => {
      const pair = humanPair(raw, `social.${key}[${i}]`);
      if (!pair) return;
      if (seen.has(pairKey(...pair))) { err(`social.${key}[${i}] repeats ${pair.join(' + ')}`); return; }
      seen.add(pairKey(...pair));
      out.push(pair);
    });
    return out;
  };
  if (seed.social !== undefined && !isObject(seed.social)) err('social must be an object');
  if (isObject(seed.social)) {
    for (const key of Object.keys(seed.social)) {
      if (!SOCIAL_KEYS.includes(key)) err(`social: unknown key "${key}" (keys are ${SOCIAL_KEYS.join(', ')})`);
    }
    const couples = pairList('protectedCouples');
    const noPairs = new Set(pairList('noRomancePairs').map((p) => pairKey(...p)));
    const noIds = new Set();
    if (seed.social.noRomanceIds !== undefined && !Array.isArray(seed.social.noRomanceIds)) err('social.noRomanceIds must be a list of ids');
    for (const id of Array.isArray(seed.social.noRomanceIds) ? seed.social.noRomanceIds : []) {
      if (!byId.has(id)) err(`social.noRomanceIds names unknown id "${id}"`);
      else if (noIds.has(id)) err(`social.noRomanceIds lists "${id}" twice`);
      else noIds.add(id);
    }

    // A protected couple is a couple: no family, nobody in two of them, nobody who is out of romance.
    const coupledWith = new Map();
    for (const [a, b] of couples) {
      const where = `social.protectedCouples: ${a} + ${b}`;
      if ((byId.get(a).familyLinks ?? []).some((l) => l.id === b) || (byId.get(b).familyLinks ?? []).some((l) => l.id === a)) {
        err(`${where} are family and cannot be a couple`);
      }
      for (const id of [a, b]) {
        if (noIds.has(id)) err(`${where}: "${id}" is also in social.noRomanceIds`);
        if (coupledWith.has(id)) err(`${where}: "${id}" is already in a protected couple with ${coupledWith.get(id)}`);
      }
      if (noPairs.has(pairKey(a, b))) err(`${where} is also in social.noRomancePairs`);
      coupledWith.set(a, b);
      coupledWith.set(b, a);
      if (!arePartners(byId.get(a), byId.get(b))) {
        warnings.push(`${where} have no "partner" relationshipLinks entry, so they do not start out dating`);
      }
    }
    // A seed partner link is a couple as well (and a protected one when protectedCouples is absent):
    // nobody in it may be out of romance. Pairs listed in protectedCouples were checked just above.
    const listedCouples = new Set(couples.map((p) => pairKey(...p)));
    const partnerPairs = new Map();
    for (const c of humans) {
      for (const link of c.relationshipLinks ?? []) {
        if (link.relation === 'partner' && byId.has(link.id)) partnerPairs.set(pairKey(c.id, link.id), [c.id, link.id].sort());
      }
    }
    for (const [key, [a, b]] of partnerPairs) {
      if (listedCouples.has(key)) continue;
      const where = `${a} + ${b} are partners in relationshipLinks`;
      for (const id of [a, b]) if (noIds.has(id)) err(`${where}, but "${id}" is in social.noRomanceIds`);
      if (noPairs.has(key)) err(`${where}, but social.noRomancePairs lists them`);
    }
    // Once the list is given it is the whole list: seed partners left off it can be broken up.
    if (Array.isArray(seed.social.protectedCouples)) {
      const listed = new Set(couples.map((p) => pairKey(...p)));
      const warned = new Set();
      for (const c of humans) {
        for (const link of c.relationshipLinks ?? []) {
          const key = pairKey(c.id, link.id);
          if (link.relation !== 'partner' || !byId.has(link.id) || listed.has(key) || warned.has(key)) continue;
          warned.add(key);
          warnings.push(`${key.replace('|', ' + ')} are partners but not in social.protectedCouples, so the director may break them up`);
        }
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
