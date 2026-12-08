// The cast index: the seed file turned into lookups. Nothing here knows a person by id;
// the only structure is owner, pet, bridge, groups, tags, and family, partner, friend and namesake links.
import { DirectorError } from './errors.mjs';
import { TRAITS, TEXT_STYLES } from './constants.mjs';
import { isObject } from './util.mjs';

const ID = /^[a-z][a-z0-9_]*$/;

export const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);

// What would break the engine. The full cast rules live in tools/cast/validate-cast.mjs.
export function castProblems(seed) {
  if (!isObject(seed) || !Array.isArray(seed.characters) || !seed.characters.length) return ['characters must be a non-empty array'];
  const problems = [];
  const ids = new Set();
  const groups = new Set((Array.isArray(seed.groups) ? seed.groups : []).map((g) => g?.id));
  if (!groups.size) problems.push('groups must be a non-empty array');
  for (const c of seed.characters) {
    if (!isObject(c) || typeof c.name !== 'string' || !c.name || !ID.test(c.id ?? '')) {
      problems.push(`character "${c?.id ?? '?'}" needs a snake_case id and a name`);
      continue;
    }
    if (ids.has(c.id)) problems.push(`duplicate character id "${c.id}"`);
    ids.add(c.id);
    if (groups.size && !groups.has(c.group)) problems.push(`character "${c.id}" is in unknown group "${c.group}"`);
    problems.push(...personalityProblems(c));
  }
  if (!ids.has(seed.house?.ownerId)) problems.push('house.ownerId must name a character');
  if (seed.house?.petId != null && !ids.has(seed.house.petId)) problems.push('house.petId must name a character');
  return problems;
}

function personalityProblems(c) {
  const problems = [];
  if (c.tags !== undefined && !(Array.isArray(c.tags) && c.tags.every((t) => typeof t === 'string'))) problems.push(`character "${c.id}": tags must be a list of strings`);
  if (c.textStyle !== undefined && !TEXT_STYLES.includes(c.textStyle)) problems.push(`character "${c.id}": unknown textStyle "${c.textStyle}"`);
  for (const [name, value] of Object.entries(c.traits ?? {})) {
    if (!TRAITS.includes(name) || !(value >= 0 && value <= 100)) problems.push(`character "${c.id}": trait "${name}" must be one of ${TRAITS.join(', ')} with a value 0-100`);
  }
  return problems;
}

export function buildCast(seed) {
  const problems = castProblems(seed);
  if (problems.length) throw new DirectorError('bad_cast', `cast seed: ${problems[0]}`, problems);

  const byId = Object.fromEntries(seed.characters.map((c) => [c.id, c]));
  const ids = seed.characters.map((c) => c.id);
  const petId = seed.house.petId ?? null;
  const ownerId = seed.house.ownerId;
  const humanIds = ids.filter((id) => id !== petId);
  const bridgeIds = bridgesOf(seed, byId);
  const tags = Object.fromEntries(ids.map((id) => [id, new Set(byId[id].tags ?? [])]));
  const family = linkSet(seed, 'familyLinks', () => true);
  const alliance = linkSet(seed, 'familyLinks', (link) => link.alliance === true);
  const bonds = linkSet(seed, 'friendLinks', () => true);
  const noRomanceIds = new Set(seed.social?.noRomanceIds ?? []);
  const noRomancePairs = new Set((seed.social?.noRomancePairs ?? []).map(([a, b]) => pairKey(a, b)));
  // The guards of ground rule 4 win over a couple in the seed: a pair that is family, has the pet in it,
  // or is out of romance (noRomanceIds, noRomancePairs) is not seeded as dating and is not protected.
  // The seed validator refuses such a seed; the engine still never lets the couple through.
  const romanceBarred = (key) => {
    const [a, b] = key.split('|');
    return a === petId || b === petId || family.has(key) || noRomanceIds.has(a) || noRomanceIds.has(b) || noRomancePairs.has(key);
  };
  const withoutBarred = (pairs) => new Set([...pairs].filter((key) => !romanceBarred(key)));
  const seedPartners = withoutBarred(linkSet(seed, 'relationshipLinks', (link) => link.relation === 'partner'));
  const seedExes = withoutBarred(linkSet(seed, 'relationshipLinks', (link) => link.relation === 'exes'));
  const protectedPairs = withoutBarred(protectedSet(seed, seedPartners, byId));
  const protectedPartner = partnerMap(protectedPairs);
  const namesakes = namesakeMap(humanIds, byId);

  const isPet = (id) => id === petId;
  const isProtectedPair = (a, b) => protectedPairs.has(pairKey(a, b));
  const isFamily = (a, b) => family.has(pairKey(a, b));

  // The static half of ground rule 4. "Dating a third person" is state, so it lives in relations.mjs.
  function romanceAllowed(a, b) {
    if (a === b || isPet(a) || isPet(b) || isFamily(a, b)) return false;
    if (noRomanceIds.has(a) || noRomanceIds.has(b) || noRomancePairs.has(pairKey(a, b))) return false;
    if (isProtectedPair(a, b)) return true;
    return !protectedPartner[a] && !protectedPartner[b];
  }

  function eligiblePlayerIds() {
    const eligible = seed.playerSelection?.eligible ?? 'residents';
    if (eligible === 'all_humans') return humanIds.slice();
    if (Array.isArray(eligible)) return humanIds.filter((id) => eligible.includes(id));
    return humanIds.filter((id) => byId[id].isResident);
  }

  // A trait the seed pins. The two legacy fields count only when someone moved them off the neutral 50.
  function seedTraits(id) {
    const c = byId[id];
    const given = { ...(c.traits ?? {}) };
    if (given.reckless === undefined && Number.isFinite(c.recklessLevel) && c.recklessLevel !== 50) given.reckless = c.recklessLevel;
    if (given.loyalty === undefined && Number.isFinite(c.loyaltyBaseline) && c.loyaltyBaseline !== 50) given.loyalty = c.loyaltyBaseline;
    return given;
  }

  return {
    seed, byId, ids, humanIds, petId, ownerId,
    petKind: seed.house.petKind ?? 'dog',
    bridgeId: bridgeIds[0] ?? null,
    bridgeIds,
    groupIds: seed.groups.map((g) => g.id),
    primaryGroupId: byId[ownerId].group,
    residentIds: humanIds.filter((id) => byId[id].isResident),
    allTags: new Set(ids.flatMap((id) => [...tags[id]])),
    has: (id) => typeof id === 'string' && Object.hasOwn(byId, id),
    isPet,
    isHuman: (id) => typeof id === 'string' && Object.hasOwn(byId, id) && id !== petId,
    firstName: (id) => byId[id].name,
    fullName: (id) => byId[id].disambiguation ?? byId[id].name,
    displayName: (id) => (namesakes[id]?.length ? byId[id].disambiguation ?? byId[id].name : byId[id].name),
    groupOf: (id) => byId[id].group,
    isResident: (id) => byId[id].isResident === true,
    sameGroup: (a, b) => byId[a].group === byId[b].group,
    isBridge: (id) => bridgeIds.includes(id),
    hasTag: (id, tag) => tags[id].has(tag),
    tagsOf: (id) => [...tags[id]],
    seedTraits,
    seedTextStyle: (id) => byId[id].textStyle ?? null,
    isFamily,
    isAlliance: (a, b) => alliance.has(pairKey(a, b)),
    isBond: (a, b) => bonds.has(pairKey(a, b)),
    isSeedPartner: (a, b) => seedPartners.has(pairKey(a, b)),
    seedPartnerOf: (id) => (byId[id].relationshipLinks ?? []).find((l) => l.relation === 'partner' && byId[l.id])?.id ?? null,
    isSeedExes: (a, b) => seedExes.has(pairKey(a, b)),
    exes: [...seedExes].map((key) => key.split('|')),
    couples: [...new Set([...seedPartners, ...protectedPairs])].map((key) => key.split('|')),
    isProtectedPair,
    isProtected: (id) => Boolean(protectedPartner[id]),
    protectedPartnerOf: (id) => protectedPartner[id] ?? null,
    namesakesOf: (id) => namesakes[id] ?? [],
    romanceAllowed,
    eligiblePlayerIds,
  };
}

function bridgesOf(seed, byId) {
  const fromGroups = seed.groups.map((g) => g.bridgeCharacterId).filter((id) => id && byId[id]);
  const fromRoles = seed.characters.filter((c) => (c.roles ?? []).includes('group_bridge')).map((c) => c.id);
  return [...new Set([...fromGroups, ...fromRoles])];
}

// Links are undirected: one side naming the other is enough.
function linkSet(seed, field, keep) {
  const known = new Set(seed.characters.map((c) => c.id));
  const set = new Set();
  for (const c of seed.characters) {
    for (const link of c[field] ?? []) if (known.has(link?.id) && link.id !== c.id && keep(link)) set.add(pairKey(c.id, link.id));
  }
  return set;
}

function protectedSet(seed, seedPartners, byId) {
  const listed = seed.social?.protectedCouples;
  if (!Array.isArray(listed)) return seedPartners;
  return new Set(listed.filter(([a, b]) => byId[a] && byId[b] && a !== b).map(([a, b]) => pairKey(a, b)));
}

function partnerMap(pairs) {
  const map = {};
  for (const key of pairs) {
    const [a, b] = key.split('|');
    map[a] = b;
    map[b] = a;
  }
  return map;
}

function namesakeMap(humanIds, byId) {
  const byName = {};
  for (const id of humanIds) (byName[byId[id].name] ??= []).push(id);
  const map = {};
  for (const group of Object.values(byName)) {
    if (group.length < 2) continue;
    for (const id of group) map[id] = group.filter((other) => other !== id);
  }
  return map;
}
