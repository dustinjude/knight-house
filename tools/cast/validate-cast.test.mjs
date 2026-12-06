import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { selectablePlayers, validateCast, TRAIT_NAMES, TEXT_STYLES, SOCIAL_KEYS, TAG_VOCABULARY } from './validate-cast.mjs';

const load = () => JSON.parse(fs.readFileSync(new URL('../../data/cast_seed.json', import.meta.url), 'utf8'));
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
  find(seed, 'somaya').bedroomNumber = 3; // in with Chance, leaving room 2 empty
  const errors = validateCast(seed).errors;
  assert.ok(errors.some((e) => e.includes('bedroom 2 has no resident')));
  assert.ok(errors.some((e) => e.includes('bedroom 3 is shared')));
});

test('relationship links must be mirrored', () => {
  const seed = load();
  find(seed, 'taran').relationshipLinks = [];
  assert.ok(validateCast(seed).errors.some((e) => e.includes('not mirrored')));
});

// --- Consequence Director additions: lore, tags, traits, textStyle, friendLinks, social, house.petKind (server/DIRECTOR.md) ---

test('shipped seed protects the one seed couple and leaves nobody out of romance', () => {
  const seed = load();
  assert.deepEqual(seed.social, { protectedCouples: [['kelsey', 'taran']], noRomanceIds: [], noRomancePairs: [] });
  const r = validateCast(seed);
  assert.deepEqual(r.errors, []);
  assert.ok(!r.warnings.some((w) => w.includes('social')), 'no social warnings on the shipped seed');
});

test('social is optional', () => {
  const seed = load();
  delete seed.social;
  assert.deepEqual(validateCast(seed).errors, []);
  seed.social = {};
  assert.deepEqual(validateCast(seed).errors, []);
  seed.social = [];
  assert.ok(validateCast(seed).errors.some((e) => e.includes('social must be an object')));
});

test('traits are optional integers 0-100 from the seven known names', () => {
  assert.deepEqual(TRAIT_NAMES, ['reckless', 'loyalty', 'social', 'petty', 'romantic', 'chill', 'chatty']);
  const seed = load();
  find(seed, 'jason').traits = { reckless: 70, loyalty: 0, social: 100, petty: 12, romantic: 55, chill: 40, chatty: 85 };
  find(seed, 'julia').traits = {};
  assert.deepEqual(validateCast(seed).errors, []);

  for (const [traits, expected] of [
    [{ brave: 50 }, 'unknown trait "brave"'],
    [{ petty: 101 }, 'traits.petty must be an integer 0-100'],
    [{ chill: -1 }, 'traits.chill must be an integer 0-100'],
    [{ social: 50.5 }, 'traits.social must be an integer 0-100'],
    [{ romantic: '60' }, 'traits.romantic must be an integer 0-100'],
    [{ chatty: 100.5 }, 'traits.chatty must be an integer 0-100'],
    [{ talkative: 80 }, 'unknown trait "talkative"'],
    [[70], 'traits must be an object'],
    [null, 'traits must be an object']
  ]) {
    const bad = load();
    find(bad, 'jason').traits = traits;
    const errors = validateCast(bad).errors;
    assert.ok(errors.some((e) => e.startsWith('jason:') && e.includes(expected)), `${JSON.stringify(traits)} -> ${expected}; got ${JSON.stringify(errors)}`);
  }
});

test('a trait that disagrees with a tuned recklessLevel or loyaltyBaseline is a warning, not an error', () => {
  const seed = load();
  const jason = find(seed, 'jason');
  jason.traits = { reckless: 70, loyalty: 30 };
  let r = validateCast(seed);
  assert.deepEqual(r.errors, []);
  assert.ok(!r.warnings.some((w) => w.includes('disagree')), 'a neutral 50 does not count as given');
  jason.recklessLevel = 20;
  jason.loyaltyBaseline = 30;
  r = validateCast(seed);
  assert.deepEqual(r.errors, []);
  assert.equal(r.warnings.filter((w) => w.includes('disagree')).length, 1);
  assert.ok(r.warnings.some((w) => w.includes('jason: traits.reckless (70) and recklessLevel (20) disagree')));
});

test('textStyle must be one of the six styles', () => {
  for (const style of TEXT_STYLES) {
    const seed = load();
    find(seed, 'julia').textStyle = style;
    assert.deepEqual(validateCast(seed).errors, []);
  }
  for (const style of ['shouty', 'CAPS', '', null, 3]) {
    const seed = load();
    find(seed, 'julia').textStyle = style;
    assert.ok(validateCast(seed).errors.some((e) => e.startsWith('julia: textStyle must be one of')), `rejects ${JSON.stringify(style)}`);
  }
});

test('protected couples are pairs of two different existing humans', () => {
  const errorsFor = (protectedCouples) => {
    const seed = load();
    seed.social.protectedCouples = protectedCouples;
    return validateCast(seed).errors;
  };
  assert.ok(errorsFor([['kelsey', 'nobody']]).some((e) => e.includes('unknown id "nobody"')));
  assert.ok(errorsFor([['kelsey', 'grizzly']]).some((e) => e.includes('"grizzly" is not a human')));
  assert.ok(errorsFor([['kelsey']]).some((e) => e.includes('must be a pair of two ids')));
  assert.ok(errorsFor([['kelsey', 'taran', 'jason']]).some((e) => e.includes('must be a pair of two ids')));
  assert.ok(errorsFor(['kelsey', 'taran']).some((e) => e.includes('must be a pair of two ids')));
  assert.ok(errorsFor([['kelsey', 'kelsey']]).some((e) => e.includes('names "kelsey" twice')));
  assert.ok(errorsFor([['kelsey', 'taran'], ['taran', 'kelsey']]).some((e) => e.includes('repeats')));
  assert.ok(errorsFor({ kelsey: 'taran' }).some((e) => e.includes('must be a list of [id, id] pairs')));
});

test('a protected couple cannot be family, overlap another couple, or be ruled out of romance', () => {
  let seed = load();
  seed.social.protectedCouples.push(['melanie', 'lianna']);
  assert.ok(validateCast(seed).errors.some((e) => e.includes('melanie + lianna are family')));

  seed = load();
  seed.social.protectedCouples.push(['taran', 'jason']);
  assert.ok(validateCast(seed).errors.some((e) => e.includes('"taran" is already in a protected couple with kelsey')));

  seed = load();
  seed.social.noRomanceIds = ['taran'];
  assert.ok(validateCast(seed).errors.some((e) => e.includes('"taran" is also in social.noRomanceIds')));

  seed = load();
  seed.social.noRomancePairs = [['taran', 'kelsey']];
  assert.ok(validateCast(seed).errors.some((e) => e.includes('kelsey + taran is also in social.noRomancePairs')));
});

test('seed partners are a couple even when protectedCouples is absent: they cannot be ruled out of romance', () => {
  let seed = load();
  delete seed.social.protectedCouples;
  seed.social.noRomanceIds = ['taran'];
  let { errors } = validateCast(seed);
  assert.ok(errors.some((e) => e.includes('kelsey + taran are partners in relationshipLinks, but "taran" is in social.noRomanceIds')), errors.join('\n'));

  seed = load();
  delete seed.social.protectedCouples;
  seed.social.noRomancePairs = [['taran', 'kelsey']];
  ({ errors } = validateCast(seed));
  assert.ok(errors.some((e) => e.includes('kelsey + taran are partners in relationshipLinks, but social.noRomancePairs lists them')), errors.join('\n'));

  // Listed in protectedCouples, the pair is reported once, by the couple check.
  seed = load();
  seed.social.noRomanceIds = ['taran'];
  ({ errors } = validateCast(seed));
  assert.equal(errors.filter((e) => e.includes('taran')).length, 1, errors.join('\n'));

  // Left off an explicit protectedCouples list, partners still cannot be out of romance.
  seed = load();
  seed.social.protectedCouples = [];
  seed.social.noRomanceIds = ['kelsey'];
  ({ errors } = validateCast(seed));
  assert.ok(errors.some((e) => e.includes('but "kelsey" is in social.noRomanceIds')), errors.join('\n'));
});

test('noRomanceIds and noRomancePairs must name existing characters', () => {
  let seed = load();
  seed.social.noRomanceIds = ['izzy', 'gabe'];
  seed.social.noRomancePairs = [['jason', 'sara'], ['rachel_main', 'rachel_dustin']];
  assert.deepEqual(validateCast(seed).errors, []);

  seed = load();
  seed.social.noRomanceIds = ['izzy', 'ghost', 'izzy'];
  let errors = validateCast(seed).errors;
  assert.ok(errors.some((e) => e.includes('social.noRomanceIds names unknown id "ghost"')));
  assert.ok(errors.some((e) => e.includes('lists "izzy" twice')));

  seed = load();
  seed.social.noRomanceIds = 'izzy';
  assert.ok(validateCast(seed).errors.some((e) => e.includes('social.noRomanceIds must be a list of ids')));

  seed = load();
  seed.social.noRomancePairs = [['jason', 'ghost'], ['sara', 'grizzly'], ['sara']];
  errors = validateCast(seed).errors;
  assert.ok(errors.some((e) => e.includes('social.noRomancePairs[0] names unknown id "ghost"')));
  assert.ok(errors.some((e) => e.includes('social.noRomancePairs[1]: "grizzly" is not a human')));
  assert.ok(errors.some((e) => e.includes('social.noRomancePairs[2] must be a pair of two ids')));

  seed = load();
  seed.social.blockList = [];
  assert.ok(validateCast(seed).errors.some((e) => e.includes('social: unknown key "blockList"')));
});

test('an explicit couple list that leaves out seed partners, or lists non-partners, warns', () => {
  let seed = load();
  seed.social.protectedCouples = [];
  let r = validateCast(seed);
  assert.deepEqual(r.errors, []);
  assert.equal(r.warnings.filter((w) => w.includes('kelsey + taran are partners but not in social.protectedCouples')).length, 1);

  seed = load();
  delete seed.social.protectedCouples; // absent: every seed partner link is protected, nothing to warn about
  r = validateCast(seed);
  assert.ok(!r.warnings.some((w) => w.includes('protectedCouples')));

  seed = load();
  seed.social.protectedCouples.push(['jason', 'sara']);
  r = validateCast(seed);
  assert.deepEqual(r.errors, []);
  assert.ok(r.warnings.some((w) => w.includes('jason + sara have no "partner" relationshipLinks entry')));
});

test('lore is an optional non-empty string', () => {
  const seed = load();
  find(seed, 'jason').lore = 'Whatever the owner said, word for word.';
  assert.deepEqual(validateCast(seed).errors, []);
  for (const lore of ['', '   ', 7, null, ['a line']]) {
    const bad = load();
    find(bad, 'jason').lore = lore;
    assert.ok(validateCast(bad).errors.some((e) => e === 'jason: lore must be a non-empty string'), `rejects ${JSON.stringify(lore)}`);
  }
});

test('tags are optional and come from the documented vocabulary', () => {
  assert.equal(TAG_VOCABULARY.length, 25);
  assert.equal(new Set(TAG_VOCABULARY).size, 25);
  const seed = load();
  find(seed, 'jason').tags = TAG_VOCABULARY.slice();
  find(seed, 'julia').tags = [];
  assert.deepEqual(validateCast(seed).errors, []);

  for (const [tags, expected] of [
    [['stoner', 'pothead'], 'jason: unknown tag "pothead"'],
    [['Stoner'], 'jason: unknown tag "Stoner"'],
    [['film buff'], 'jason: unknown tag "film buff"'],
    [[3], 'jason: unknown tag 3'],
    [['gamer', 'gamer'], 'jason: tag "gamer" is listed twice'],
    ['gamer', 'jason: tags must be a list of tags'],
    [{ gamer: true }, 'jason: tags must be a list of tags']
  ]) {
    const bad = load();
    find(bad, 'jason').tags = tags;
    const errors = validateCast(bad).errors;
    assert.ok(errors.some((e) => e.startsWith(expected)), `${JSON.stringify(tags)} -> ${expected}; got ${JSON.stringify(errors)}`);
  }
});

test('friendLinks name existing humans and need no mirror', () => {
  let seed = load();
  find(seed, 'jason').friendLinks = [{ id: 'julia', over: 'trivia night' }, { id: 'gabe' }];
  find(seed, 'julia').friendLinks = [];
  let r = validateCast(seed);
  assert.deepEqual(r.errors, [], 'one side is enough, "over" is optional, and it may cross groups');
  assert.ok(!r.warnings.some((w) => w.includes('friendLinks')));

  for (const [links, expected] of [
    [[{ id: 'ghost', over: 'x' }], 'jason: friendLinks[0] points at unknown id "ghost"'],
    [[{ id: 'grizzly', over: 'walks' }], 'jason: friendLinks[0]: "grizzly" is not a human'],
    [[{ id: 'jason', over: 'x' }], 'jason: friendLinks[0] points at jason itself'],
    [[{ id: 'julia' }, { id: 'julia' }], 'jason: friendLinks[1] repeats julia'],
    [[{ over: 'x' }], 'jason: friendLinks[0] must be { id, over }'],
    [['julia'], 'jason: friendLinks[0] must be { id, over }'],
    [[{ id: 'julia', over: '' }], 'jason: friendLinks[0].over must be a non-empty string'],
    [[{ id: 'julia', over: 4 }], 'jason: friendLinks[0].over must be a non-empty string'],
    [{ id: 'julia' }, 'jason: friendLinks must be a list of { id, over }']
  ]) {
    const bad = load();
    find(bad, 'jason').friendLinks = links;
    const errors = validateCast(bad).errors;
    assert.ok(errors.some((e) => e.startsWith(expected)), `${JSON.stringify(links)} -> ${expected}; got ${JSON.stringify(errors)}`);
  }

  seed = load();
  find(seed, 'grizzly').friendLinks = [{ id: 'jason', over: 'fetch' }];
  assert.ok(validateCast(seed).errors.some((e) => e === 'grizzly: friendLinks are between humans'));

  seed = load();
  find(seed, 'jason').friendLinks = [{ id: 'julia', over: 'trivia night' }];
  find(seed, 'julia').friendLinks = [{ id: 'jason', over: 'the gym' }];
  r = validateCast(seed);
  assert.deepEqual(r.errors, []);
  assert.equal(r.warnings.filter((w) => w.startsWith('jason + julia: the two friendLinks entries disagree on "over"')).length, 1);
});

test('house.petKind is an optional non-empty string', () => {
  const seed = load();
  assert.equal(seed.house.petKind, 'Lab');
  delete seed.house.petKind;
  assert.deepEqual(validateCast(seed).errors, []);
  for (const kind of ['', ' ', 3, null, ['Lab']]) {
    const bad = load();
    bad.house.petKind = kind;
    assert.ok(validateCast(bad).errors.some((e) => e.startsWith('house.petKind must be a non-empty string')), `rejects ${JSON.stringify(kind)}`);
  }
});

// What the owner has said about people, exactly as given. Nobody else carries lore, tags, traits,
// a text style or friend links: where the seed is silent the director rolls the person per save.
const DESCRIBED = {
  trevor: {
    archetype: 'gamer_film_buff', recklessLevel: 68, textStyle: 'caps',
    lore: 'A gamer, film buff, pot head, with good spirits and high energy but immature.',
    tags: ['gamer', 'film_buff', 'stoner', 'high_energy', 'immature'],
    traits: { reckless: 68, social: 72, chatty: 85, petty: 25, chill: 55 }
  },
  chance: {
    archetype: 'adventurer', recklessLevel: 78,
    lore: 'An adventurer, world wide traveling backpacker, mountain climber, long distance bike rider. High spirits and free spirit.',
    tags: ['adventurer', 'traveler', 'outdoorsy', 'climber', 'cyclist', 'free_spirit'],
    traits: { reckless: 78, chill: 70, social: 68, petty: 15 }
  },
  sara: {
    archetype: 'modern_hippie', recklessLevel: 50,
    lore: 'A modern hippy at spirit.',
    tags: ['hippie'],
    traits: { chill: 82, petty: 18 }
  },
  roddy: {
    archetype: 'nightlife_regular', recklessLevel: 72,
    lore: 'Always down to go out and is either at a concert or sports bar most nights. Usually out at a rave till 4 in the morning. Connects with Dustin over hip hop and music.',
    tags: ['always_out', 'concert_goer', 'sports_fan', 'raver', 'hip_hop', 'music_head'],
    traits: { social: 88, reckless: 72, chatty: 65 },
    friendLinks: [{ id: 'dustin', over: 'hip hop and music' }]
  },
  johannes: {
    archetype: 'quiet_flirt', recklessLevel: 50, textStyle: 'lower',
    lore: 'A laid back shy acting play boy flirt.',
    tags: ['laid_back', 'shy', 'flirt'],
    traits: { romantic: 90, chill: 80, chatty: 35, social: 58 }
  },
  dustin: {
    archetype: 'social_bridge', recklessLevel: 72, textStyle: 'dry',
    lore: "A free spirit, gets along with anyone, makes the shots to start the party. Doesn't say much but makes it count when he does. Down to try anything.",
    tags: ['free_spirit', 'easygoing', 'shot_maker', 'quiet', 'down_for_anything', 'hip_hop', 'music_head'],
    traits: { social: 85, reckless: 72, chatty: 15, petty: 10, chill: 82 },
    friendLinks: [{ id: 'roddy', over: 'hip hop and music' }]
  },
  grizzly: {
    archetype: 'house_dog', recklessLevel: 50,
    lore: 'A high energy Lab.',
    tags: ['high_energy']
  },
  kelsey: {
    archetype: 'homeowner_anchor', recklessLevel: 50,
    lore: 'Smart, family is from New Orleans like Dustin, server for now and future real estate manager. Fun, carefree, the mom of the group, loves traveling with Taran.',
    tags: ['traveler', 'easygoing'],
    traits: { social: 80, chill: 75, loyalty: 85, petty: 25 }
  },
  taran: {
    archetype: 'unassigned', recklessLevel: 50,
    lore: 'Goofy, carefree, good friend, loves traveling with Kelsey.',
    tags: ['traveler', 'easygoing'],
    traits: { social: 78, chill: 82, loyalty: 84, petty: 20 }
  },
  jason: {
    archetype: 'unassigned', recklessLevel: 50,
    lore: 'Manager at T-Mobile, smart with his money, chill and laid back.',
    tags: ['easygoing'],
    traits: { chill: 85, petty: 20 }
  },
  julia: {
    archetype: 'unassigned', recklessLevel: 50,
    lore: 'Goofy, best friends with Leah.',
    tags: ['easygoing'],
    traits: { social: 76, chill: 72 },
    friendLinks: [{ id: 'leah', over: 'best friends' }]
  },
  leah: {
    archetype: 'unassigned', recklessLevel: 50,
    friendLinks: [{ id: 'julia', over: 'best friends' }]
  },
  somaya: {
    archetype: 'unassigned', recklessLevel: 50,
    lore: 'Does not drink, which does not mean she is conservative — down for everything and always in the mix.',
    tags: ['down_for_anything'],
    traits: { social: 75, chill: 74, petty: 25 }
  }
};
const DIRECTOR_FIELDS = ['lore', 'tags', 'traits', 'textStyle', 'friendLinks'];

test('shipped seed describes exactly the people the owner has described, in the owner\'s words', () => {
  const seed = load();
  const r = validateCast(seed);
  assert.deepEqual(r.errors, []);
  assert.ok(!r.warnings.some((w) => w.includes('disagree')), 'recklessLevel matches traits.reckless wherever both are given');
  for (const [id, want] of Object.entries(DESCRIBED)) {
    const c = find(seed, id);
    for (const field of ['archetype', 'recklessLevel', ...DIRECTOR_FIELDS]) {
      assert.deepEqual(c[field], want[field], `${id}.${field}`);
    }
  }
  const others = seed.characters.filter((c) => !(c.id in DESCRIBED));
  assert.equal(others.length, 23);
  for (const c of others) {
    for (const field of DIRECTOR_FIELDS) {
      assert.ok(!(field in c), `${c.id} has "${field}". If the owner has now described them, add their words to DESCRIBED above; otherwise take it out`);
    }
    assert.equal(c.recklessLevel, 50, `${c.id}.recklessLevel`);
  }
  assert.ok(seed._notes.some((n) => DIRECTOR_FIELDS.every((f) => n.includes(`"${f}"`)) && n.includes('"social"')), '_notes explains the director fields');
});

test('the JSON schema lists the same traits, text styles, tags and social keys as the validator', () => {
  const schema = JSON.parse(fs.readFileSync(new URL('../../data/cast_seed.schema.json', import.meta.url), 'utf8'));
  const character = schema.properties.characters.items.properties;
  assert.deepEqual(Object.keys(character.traits.properties), TRAIT_NAMES);
  assert.equal(character.traits.additionalProperties, false);
  for (const name of TRAIT_NAMES) assert.deepEqual(character.traits.properties[name], { type: 'integer', minimum: 0, maximum: 100 });
  assert.deepEqual(character.textStyle.enum, TEXT_STYLES);
  assert.deepEqual(Object.keys(schema.properties.social.properties), SOCIAL_KEYS);
  assert.ok(!schema.required.includes('social'), 'social stays optional');
  assert.ok(!character.traits.required && !schema.properties.characters.items.required.includes('traits'));
  assert.deepEqual(character.tags.items.enum, TAG_VOCABULARY);
  assert.equal(character.tags.uniqueItems, true);
  assert.equal(character.lore.type, 'string');
  assert.deepEqual(character.friendLinks.items.required, ['id']);
  assert.deepEqual(Object.keys(character.friendLinks.items.properties), ['id', 'over']);
  assert.equal(schema.properties.house.properties.petKind.type, 'string');
  assert.ok(!schema.properties.house.required.includes('petKind'), 'petKind stays optional');
  for (const field of ['lore', 'tags', 'friendLinks', 'textStyle']) {
    assert.ok(!schema.properties.characters.items.required.includes(field), `${field} stays optional`);
  }
});
