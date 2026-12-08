import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { selectablePlayers, validateCast, TRAIT_NAMES, TEXT_STYLES, SOCIAL_KEYS, TAG_VOCABULARY } from './validate-cast.mjs';

const load = () => JSON.parse(fs.readFileSync(new URL('../../data/cast_seed.json', import.meta.url), 'utf8'));
const find = (seed, id) => seed.characters.find((c) => c.id === id);

test('shipped seed is valid: 38 characters, 7 residents in 6 bedrooms', () => {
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
  assert.equal(all.length, 37);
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

test('shipped seed protects the two seed couples and leaves nobody out of romance', () => {
  const seed = load();
  assert.deepEqual(seed.social, { protectedCouples: [['kelsey', 'taran'], ['ryan', 'adriana']], noRomanceIds: [], noRomancePairs: [] });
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
  assert.equal(r.warnings.filter((w) => w.includes('are partners but not in social.protectedCouples')).length, 2);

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
    lore: 'A gamer, film buff, pot head, with good spirits and high energy but immature. Grew up with Taran, Jason, and Chance.',
    tags: ['gamer', 'film_buff', 'stoner', 'high_energy', 'immature'],
    traits: { reckless: 68, social: 72, chatty: 85, petty: 25, chill: 55 },
    friendLinks: [
      { id: 'taran', over: 'grew up together' },
      { id: 'jason', over: 'grew up together' },
      { id: 'chance', over: 'grew up together' },
    ],
  },
  chance: {
    archetype: 'adventurer', recklessLevel: 78,
    lore: 'An adventurer, world wide traveling backpacker, mountain climber, long distance bike rider. High spirits and free spirit. Grew up with Taran, Jason, and Trevor.',
    tags: ['adventurer', 'traveler', 'outdoorsy', 'climber', 'cyclist', 'free_spirit'],
    traits: { reckless: 78, chill: 70, social: 68, petty: 15 },
    friendLinks: [
      { id: 'taran', over: 'grew up together' },
      { id: 'jason', over: 'grew up together' },
      { id: 'trevor', over: 'grew up together' },
    ],
  },
  sara: {
    archetype: 'modern_hippie', recklessLevel: 50,
    lore: "A modern hippy at spirit. Kelsey's best friend.",
    tags: ['hippie'],
    traits: { chill: 82, petty: 18 },
    friendLinks: [{ id: 'kelsey', over: 'best friends' }],
  },
  roddy: {
    archetype: 'nightlife_regular', recklessLevel: 72,
    lore: 'Always down to go out, knows everyone, chill and laid back, loves music and concerts, and is either at a concert or sports bar most nights. Usually out at a rave till 4 in the morning. Best friends with Dustin, connects over hip hop and music.',
    tags: ['always_out', 'concert_goer', 'sports_fan', 'raver', 'hip_hop', 'music_head', 'laid_back', 'easygoing'],
    traits: { social: 92, reckless: 72, chill: 82, chatty: 65 },
    friendLinks: [{ id: 'dustin', over: 'best friends, hip hop and music' }],
  },
  johannes: {
    archetype: 'quiet_flirt', recklessLevel: 50, textStyle: 'lower',
    lore: 'A laid back shy acting play boy flirt. Best friends with Dustin. Dated Lianna in high school and still casually sees her late nights.',
    tags: ['laid_back', 'shy', 'flirt'],
    traits: { romantic: 90, chill: 80, chatty: 35, social: 58 },
    friendLinks: [{ id: 'dustin', over: 'best friends' }],
  },
  dustin: {
    archetype: 'social_bridge', recklessLevel: 72, textStyle: 'dry',
    lore: "A free spirit, gets along with anyone, makes the shots to start the party. Doesn't say much but makes it count when he does. Down to try anything. Newest to the main crew, best friends with Roddy and Johannes, welcomed into Lianna, Melanie, and Izzy's group.",
    tags: ['free_spirit', 'easygoing', 'shot_maker', 'quiet', 'down_for_anything', 'hip_hop', 'music_head'],
    traits: { social: 85, reckless: 72, chatty: 15, petty: 10, chill: 82 },
    friendLinks: [
      { id: 'roddy', over: 'best friends, hip hop and music' },
      { id: 'johannes', over: 'best friends' },
      { id: 'lianna', over: 'welcomed into their group' },
      { id: 'melanie', over: 'welcomed into their group' },
      { id: 'izzy', over: 'welcomed into their group' },
    ],
  },
  grizzly: {
    archetype: 'house_dog', recklessLevel: 50,
    lore: 'A high energy Lab.',
    tags: ['high_energy'],
  },
  kelsey: {
    archetype: 'homeowner_anchor', recklessLevel: 50,
    lore: 'Smart, family is from New Orleans like Dustin, server for now and future real estate manager. Fun, carefree, the mom of the group, loves traveling with Taran. Best friends with Sara; grew up with Caroline, Camille, and Celeste.',
    tags: ['traveler', 'easygoing'],
    traits: { social: 80, chill: 75, loyalty: 85, petty: 25 },
    friendLinks: [
      { id: 'sara', over: 'best friends' },
      { id: 'caroline', over: 'grew up together' },
      { id: 'camille', over: 'grew up together' },
      { id: 'celeste', over: 'grew up together' },
    ],
  },
  taran: {
    archetype: 'house_dad', recklessLevel: 50,
    lore: 'Goofy, carefree, good friend, dad of the group with Kelsey as mom, loves traveling with Kelsey. Grew up with Jason, Chance, and Trevor.',
    tags: ['traveler', 'easygoing'],
    traits: { social: 78, chill: 82, loyalty: 84, petty: 20 },
    friendLinks: [
      { id: 'jason', over: 'grew up together' },
      { id: 'chance', over: 'grew up together' },
      { id: 'trevor', over: 'grew up together' },
    ],
  },
  jason: {
    archetype: 'level_headed_roommate', recklessLevel: 50,
    lore: 'Manager at T-Mobile, smart with his money, chill and laid back. Grew up with Taran, Chance, and Trevor.',
    tags: ['easygoing'],
    traits: { chill: 85, petty: 20 },
    friendLinks: [
      { id: 'taran', over: 'grew up together' },
      { id: 'chance', over: 'grew up together' },
      { id: 'trevor', over: 'grew up together' },
    ],
  },
  julia: {
    archetype: 'goofy_roommate', recklessLevel: 50,
    lore: 'Goofy, best friends with Leah.',
    tags: ['easygoing'],
    traits: { social: 76, chill: 72 },
    friendLinks: [{ id: 'leah', over: 'best friends' }],
  },
  leah: {
    archetype: 'best_friend_regular', recklessLevel: 50,
    friendLinks: [{ id: 'julia', over: 'best friends' }],
  },
  somaya: {
    archetype: 'sober_spark', recklessLevel: 50,
    lore: 'Does not drink, which does not mean she is conservative — down for everything and always in the mix. Friends with Lisa.',
    tags: ['down_for_anything'],
    traits: { social: 75, chill: 74, petty: 25 },
    friendLinks: [{ id: 'lisa', over: 'friends' }],
  },
  lisa: {
    archetype: 'loyal_friend', recklessLevel: 50,
    lore: 'Friends with Somaya.',
    friendLinks: [{ id: 'somaya', over: 'friends' }],
  },
  ryan: {
    archetype: 'main_crew_couple', recklessLevel: 50,
    lore: 'Part of the main crew, dating Adriana.',
    traits: { loyalty: 75, social: 70 },
  },
  adriana: {
    archetype: 'main_crew_couple', recklessLevel: 50,
    lore: 'Part of the main crew, dating Ryan.',
    traits: { loyalty: 75, social: 72 },
  },
  caroline: {
    archetype: 'it_girl', recklessLevel: 50, textStyle: 'emoji',
    lore: "One of the 'it girls' with Camille and Celeste who grew up with Kelsey; semi famous Instagram type.",
    tags: ['always_out', 'high_energy'],
    traits: { social: 90, chatty: 82, petty: 48 },
    friendLinks: [
      { id: 'kelsey', over: 'grew up together' },
      { id: 'camille', over: 'grew up together' },
      { id: 'celeste', over: 'grew up together' },
    ],
  },
  camille: {
    archetype: 'it_girl', recklessLevel: 50, textStyle: 'emoji',
    lore: "One of the 'it girls' with Caroline and Celeste who grew up with Kelsey; semi famous Instagram type.",
    tags: ['always_out', 'high_energy'],
    traits: { social: 90, chatty: 82, petty: 48 },
    friendLinks: [
      { id: 'kelsey', over: 'grew up together' },
      { id: 'caroline', over: 'grew up together' },
      { id: 'celeste', over: 'grew up together' },
    ],
  },
  celeste: {
    archetype: 'it_girl', recklessLevel: 50, textStyle: 'stretch',
    lore: "One of the 'it girls' with Caroline and Camille who grew up with Kelsey; semi famous Instagram type.",
    tags: ['always_out', 'high_energy'],
    traits: { social: 90, chatty: 82, petty: 48 },
    friendLinks: [
      { id: 'kelsey', over: 'grew up together' },
      { id: 'caroline', over: 'grew up together' },
      { id: 'camille', over: 'grew up together' },
    ],
  },
  mikey: {
    archetype: 'downtown_bartender', recklessLevel: 76,
    lore: 'Bartender downtown and big party guy.',
    tags: ['always_out', 'shot_maker', 'down_for_anything', 'high_energy'],
    traits: { reckless: 76, social: 90, chatty: 78, chill: 68 },
  },
  melanie: {
    archetype: 'dustin_crew_anchor', recklessLevel: 50,
    lore: "Lianna's sister; best friends with Lianna and Izzy, welcomed Dustin into their group.",
    tags: ['easygoing'],
    traits: { loyalty: 86, social: 78 },
    friendLinks: [
      { id: 'izzy', over: 'best friends' },
      { id: 'dustin', over: 'welcomed into their group' },
    ],
  },
  lianna: {
    archetype: 'late_night_flame', recklessLevel: 50,
    lore: "Melanie's sister; best friends with Melanie and Izzy, welcomed Dustin into their group. Dated Johannes in high school and still casually sees him late nights.",
    tags: ['flirt', 'easygoing'],
    traits: { loyalty: 84, social: 78, romantic: 76 },
    friendLinks: [
      { id: 'izzy', over: 'best friends' },
      { id: 'dustin', over: 'welcomed into their group' },
    ],
  },
  izzy: {
    archetype: 'sweet_wildcard', recklessLevel: 95, textStyle: 'emoji',
    lore: 'Best friends with Lianna and Melanie, welcomed Dustin into their group. Craziest person in the game, wildcard when drinking, but sweetest nicest person.',
    tags: ['high_energy', 'down_for_anything', 'free_spirit', 'easygoing'],
    traits: { reckless: 95, loyalty: 88, social: 90, petty: 5, chill: 62, chatty: 84 },
    friendLinks: [
      { id: 'lianna', over: 'best friends' },
      { id: 'melanie', over: 'best friends' },
      { id: 'dustin', over: 'welcomed into their group' },
    ],
  },
  rachel_main: {
    archetype: 'house_regular', recklessLevel: 58, textStyle: 'lower',
    lore: 'Main crew regular who is always down for pregame nights on the lanai and weekend beach runs. Close with Amanda and Alysia.',
    tags: ['easygoing', 'traveler', 'always_out'],
    traits: { reckless: 58, social: 78, chill: 74, loyalty: 76, chatty: 68 },
    friendLinks: [
      { id: 'amanda', over: 'lanai pregame regulars' },
      { id: 'alysia', over: 'weekend plans' },
    ],
  },
  joey: {
    archetype: 'tailgate_regular', recklessLevel: 66,
    lore: 'Main crew tailgate regular and UCF sports diehard who brings coolers to Memory Mall and never misses a watch party. Tight with Sean and Jose.',
    tags: ['sports_fan', 'always_out', 'shot_maker', 'easygoing'],
    traits: { reckless: 66, social: 82, chill: 72, chatty: 74, loyalty: 76 },
    friendLinks: [
      { id: 'sean', over: 'tailgates and watch parties' },
      { id: 'jose', over: 'game days' },
    ],
  },
  amanda: {
    archetype: 'sunset_socialite', recklessLevel: 54, textStyle: 'emoji',
    lore: 'Warm, social main crew regular who loves live sets, poolside afternoons, and keeping everyone connected. Close with Rachel and Brittany.',
    tags: ['concert_goer', 'music_head', 'easygoing'],
    traits: { reckless: 54, social: 80, chill: 76, loyalty: 78, chatty: 70 },
    friendLinks: [
      { id: 'rachel_main', over: 'lanai pregame regulars' },
      { id: 'brittany', over: 'concerts and pool days' },
    ],
  },
  alysia: {
    archetype: 'kitchen_confidante', recklessLevel: 50, textStyle: 'proper',
    lore: 'Grounded, sharp-witted friend in the main crew who always ends up holding court around the kitchen island. Close with Rachel and Jacqueline.',
    tags: ['laid_back', 'easygoing'],
    traits: { social: 74, chill: 80, loyalty: 82, petty: 22 },
    friendLinks: [
      { id: 'rachel_main', over: 'weekend plans' },
      { id: 'jacqueline', over: 'late kitchen talks' },
    ],
  },
  brittany: {
    archetype: 'festival_spark', recklessLevel: 70, textStyle: 'stretch',
    lore: 'High-spirited main crew regular who lives for EDC weekend, downtown dancefloors, and spontaneous late nights. Close with Amanda and Michelle.',
    tags: ['raver', 'concert_goer', 'high_energy', 'down_for_anything'],
    traits: { reckless: 70, social: 84, chatty: 76, chill: 66 },
    friendLinks: [
      { id: 'amanda', over: 'concerts and pool days' },
      { id: 'michelle', over: 'festival nights' },
    ],
  },
  jacqueline: {
    archetype: 'downtown_insider', recklessLevel: 56, textStyle: 'proper',
    lore: 'Stylish, composed main crew friend who knows every downtown rooftop lounge and keeps receipts when drama flares up. Close with Alysia and Sharon.',
    tags: ['always_out', 'flirt'],
    traits: { reckless: 56, social: 79, romantic: 72, petty: 38, chill: 70 },
    friendLinks: [
      { id: 'alysia', over: 'late kitchen talks' },
      { id: 'sharon', over: 'downtown nights' },
    ],
  },
  sean: {
    archetype: 'steady_anchor', recklessLevel: 50, textStyle: 'dry',
    lore: 'Dependable, laid-back guy in the main crew who loves weekend springs trips, game nights, and backing up his friends when a night gets chaotic. Tight with Joey and Kevin.',
    tags: ['outdoorsy', 'sports_fan', 'laid_back', 'easygoing'],
    traits: { social: 72, chill: 84, loyalty: 85, petty: 15 },
    friendLinks: [
      { id: 'joey', over: 'tailgates and watch parties' },
      { id: 'kevin', over: 'game nights' },
    ],
  },
  michelle: {
    archetype: 'indie_night_owl', recklessLevel: 62, textStyle: 'lower',
    lore: 'Creative night owl in the main crew with great aux taste, always down for late movie room marathons or festival sets. Close with Brittany and Kathleen.',
    tags: ['music_head', 'film_buff', 'raver', 'free_spirit'],
    traits: { reckless: 62, social: 77, chill: 75, chatty: 68 },
    friendLinks: [
      { id: 'brittany', over: 'festival nights' },
      { id: 'kathleen', over: 'movie nights' },
    ],
  },
  jose: {
    archetype: 'smooth_connector', recklessLevel: 64,
    lore: 'Easygoing, charismatic main crew regular who bridges downtown bar crawls, hip-hop sessions, and game-day tailgates. Friends with Joey and Mikey.',
    tags: ['hip_hop', 'music_head', 'sports_fan', 'flirt', 'easygoing'],
    traits: { reckless: 64, social: 83, chill: 78, romantic: 70, chatty: 66 },
    friendLinks: [
      { id: 'joey', over: 'game days' },
      { id: 'mikey', over: 'downtown bars' },
    ],
  },
  kathleen: {
    archetype: 'warm_peacekeeper', recklessLevel: 50, textStyle: 'proper',
    lore: 'Warm-hearted, observant friend in the main crew who loves spring runs, Sunday recovery brunches, and defusing tension before it blows up. Close with Michelle and Sharon.',
    tags: ['outdoorsy', 'traveler', 'easygoing', 'laid_back'],
    traits: { social: 74, chill: 83, loyalty: 84, petty: 12 },
    friendLinks: [
      { id: 'michelle', over: 'movie nights' },
      { id: 'sharon', over: 'weekend trips' },
    ],
  },
  kevin: {
    archetype: 'late_night_strategist', recklessLevel: 55, textStyle: 'dry',
    lore: 'Dry-humored film and gaming regular in the main crew who dominates trivia and garage pong runs past midnight. Friends with Sean and Trevor.',
    tags: ['gamer', 'film_buff', 'laid_back', 'quiet'],
    traits: { reckless: 55, social: 66, chill: 80, chatty: 42, loyalty: 78 },
    friendLinks: [
      { id: 'sean', over: 'game nights' },
      { id: 'trevor', over: 'gaming and movies' },
    ],
  },
  sharon: {
    archetype: 'bold_truth_teller', recklessLevel: 60,
    lore: 'Confident, charismatic main crew regular who brings instant energy to any pregame and says what everyone else is thinking. Close with Jacqueline and Kathleen.',
    tags: ['always_out', 'down_for_anything', 'high_energy'],
    traits: { reckless: 60, social: 84, chatty: 78, loyalty: 79, petty: 30 },
    friendLinks: [
      { id: 'jacqueline', over: 'downtown nights' },
      { id: 'kathleen', over: 'weekend trips' },
    ],
  },
  rachel_dustin: {
    archetype: 'dustin_crew_spark', recklessLevel: 64, textStyle: 'emoji',
    lore: "Upbeat, adventurous regular in Dustin's other friend group who loves beach drives, concerts, and jumping straight into cross-crew house parties. Close with Melanie and Timmy.",
    tags: ['concert_goer', 'free_spirit', 'down_for_anything', 'easygoing'],
    traits: { reckless: 64, social: 82, chill: 74, loyalty: 80, chatty: 72 },
    friendLinks: [
      { id: 'melanie', over: 'same crew' },
      { id: 'timmy', over: 'concert runs' },
    ],
  },
  timmy: {
    archetype: 'dustin_crew_jokester', recklessLevel: 74, textStyle: 'stretch',
    lore: "High-energy prankster and late-night instigator in Dustin's crew who is always down for garage pong challenges, road trips, or after-hours mischief. Tight with Gabe and Rachel.",
    tags: ['high_energy', 'shot_maker', 'gamer', 'immature', 'down_for_anything'],
    traits: { reckless: 74, social: 83, chatty: 80, chill: 64, petty: 24 },
    friendLinks: [
      { id: 'gabe', over: 'best friends' },
      { id: 'rachel_dustin', over: 'concert runs' },
    ],
  },
  gabe: {
    archetype: 'dustin_crew_wingman', recklessLevel: 60, textStyle: 'lower',
    lore: "Cool-headed, loyal regular in Dustin's crew into hip-hop, sports, and late garage sessions who holds his crew together when cross-group tension spikes. Tight with Timmy and Dustin.",
    tags: ['hip_hop', 'music_head', 'sports_fan', 'laid_back', 'easygoing'],
    traits: { reckless: 60, social: 76, chill: 82, loyalty: 84, chatty: 58 },
    friendLinks: [
      { id: 'timmy', over: 'best friends' },
      { id: 'dustin', over: 'music and late nights' },
    ],
  },
};
const DIRECTOR_FIELDS = ['lore', 'tags', 'traits', 'textStyle', 'friendLinks'];

test('shipped seed describes every cast member with zero unassigned warnings', () => {
  const seed = load();
  const r = validateCast(seed);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings, []);
  for (const [id, want] of Object.entries(DESCRIBED)) {
    const c = find(seed, id);
    for (const field of ['archetype', 'recklessLevel', ...DIRECTOR_FIELDS]) {
      assert.deepEqual(c[field], want[field], `${id}.${field}`);
    }
  }
  const others = seed.characters.filter((c) => !(c.id in DESCRIBED));
  assert.equal(others.length, 0);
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
