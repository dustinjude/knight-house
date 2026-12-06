import test from 'node:test';
import assert from 'node:assert/strict';
import { validateContent, createDirector, DirectorError, beginRun, castRoles, readPair, touchPair } from '../director-core.mjs';
import { fixtureCast, fixtureContent, testPack } from './fixtures.mjs';

// Runs the validator over the fixtures after `edit(content, cast)` has broken (or changed) something.
function report(edit) {
  const cast = fixtureCast();
  const content = fixtureContent();
  edit?.(content, cast);
  return validateContent(content, cast);
}
const shown = (issues) => issues.map((issue) => `${issue.path}: ${issue.message}`);
const pack = (c, id) => c.packs.find((p) => p.id === id);
const party = (c) => pack(c, 'house_party');
const allBeats = (c) => c.packs.flatMap((p) => [...(p.beats ?? []), p.intro, p.outro].filter(Boolean));
const beat = (c, id) => allBeats(c).find((b) => b.id === id);
const person = (cast, id) => cast.characters.find((ch) => ch.id === id);
// Adds one more beat to the house party: valid unless `extra` breaks it.
const add = (extra, into = 'house_party') => (c) => { pack(c, into).beats.push({ id: 'hp_new', narration: ['Something happens.'], ...extra }); };
const withPlayer = (extra) => add({ roles: { p: { who: 'player' }, a: {} }, narration: ['{a} looks at you.'], ...extra });
const option = (extra) => ({ id: 'yes', label: 'Yes', tone: 'chill', ...extra });
const choice = (...options) => ({ prompt: 'Well?', options: options.length ? options : [option(), option({ id: 'no' })] });
const fx = (...effects) => add({ roles: { p: { who: 'player' }, a: {}, b: {}, d: { who: 'pet' } }, narration: ['{a} and {b} look at you. {d} does not.'], effects });

test('the fixtures are valid, with no warnings', () => {
  assert.deepEqual(report(), { ok: true, errors: [], warnings: [] });
});

test('the result is { ok, errors: [{ path, message }], warnings: [{ path, message }] }', () => {
  const result = report(add({ weight: 0, roles: { a: { where: { tag: 'climber' } } }, narration: ['{a} climbs the fence.'] }));
  assert.deepEqual(Object.keys(result), ['ok', 'errors', 'warnings']);
  assert.equal(result.ok, false);
  for (const issue of [...result.errors, ...result.warnings]) {
    assert.deepEqual(Object.keys(issue), ['path', 'message']);
    assert.equal(typeof issue.path, 'string');
    assert.equal(typeof issue.message, 'string');
  }
  assert.deepEqual(shown(result.errors), ['packs[house_party].beats[hp_new].weight: must be a number above 0']);
  assert.equal(result.warnings.length, 2, 'the tag nobody has, and the role nobody can fill');
});

test('content that is not an object is one error', () => {
  for (const bad of [null, undefined, 'packs', 7]) {
    const result = validateContent(bad, fixtureCast());
    assert.equal(result.ok, false);
    assert.match(shown(result.errors)[0], /^content: must be an object/);
  }
});

test('createDirector throws invalid_content and carries the errors', () => {
  const content = fixtureContent();
  add({ weight: 0 })(content);
  assert.throws(() => createDirector({ cast: fixtureCast(), content }), (error) => {
    assert.ok(error instanceof DirectorError);
    assert.equal(error.code, 'invalid_content');
    assert.match(error.message, /1 error: packs\[house_party\]\.beats\[hp_new\]\.weight/);
    assert.deepEqual(error.details, [{ path: 'packs[house_party].beats[hp_new].weight', message: 'must be a number above 0' }]);
    return true;
  });
  const d = createDirector({ cast: fixtureCast(), content: fixtureContent() });
  assert.deepEqual(d.engine.warnings, []);
});

// --- one broken variant for each rule ---------------------------------------------------------------

const BROKEN = [
  // cast
  ['cast: no characters', (c, cast) => { cast.characters = []; }, /^cast: characters must be a non-empty array/],
  ['cast: owner missing', (c, cast) => { cast.house.ownerId = 'nobody'; }, /^cast: house\.ownerId must name a character/],
  ['cast: pet missing', (c, cast) => { cast.house.petId = 'ghost_dog'; }, /^cast: house\.petId/],
  ['cast: unknown group', (c, cast) => { person(cast, 'ivy').group = 'the_void'; }, /^cast: character "ivy" is in unknown group/],
  ['cast: duplicate id', (c, cast) => { cast.characters.push({ ...person(cast, 'ivy') }); }, /^cast: duplicate character id "ivy"/],
  ['cast: unknown text style', (c, cast) => { person(cast, 'ivy').textStyle = 'shouty'; }, /^cast: character "ivy": unknown textStyle/],
  ['cast: trait out of range', (c, cast) => { person(cast, 'ivy').traits = { petty: 140 }; }, /^cast: character "ivy": trait "petty"/],
  ['cast: unknown trait', (c, cast) => { person(cast, 'ivy').traits = { vibes: 50 }; }, /^cast: character "ivy": trait "vibes"/],
  ['cast: tags not a list', (c, cast) => { person(cast, 'ivy').tags = 'stoner'; }, /^cast: character "ivy": tags/],

  // venues
  ['venues: empty', (c) => { c.venues = []; }, /^venues: must be a non-empty array/],
  ['venue: bad id', (c) => { c.venues[1].id = 'The Pub'; }, /^venues\[The Pub\]\.id: must be a snake_case id/],
  ['venue: duplicate id', (c) => { c.venues.push({ ...c.venues[1] }); }, /duplicate venue id "pub"/],
  ['venue: unknown kind', (c) => { c.venues[1].kind = 'spaceship'; }, /^venues\[pub\]\.kind: must be one of/],
  ['venue: no spots', (c) => { c.venues[1].spots = []; }, /^venues\[pub\]\.spots: must be a non-empty array/],
  ['venue: a slot in a name', (c) => { c.venues[1].name = "{a's} pub"; }, /^venues\[pub\]\.name: unknown slot \{a's\}/],

  // calendar
  ['calendar: missing', (c) => { delete c.calendar; }, /^calendar: must be an object/],
  ['calendar: startDate not a date', (c) => { c.calendar.startDate = '2025-02-30'; }, /^calendar\.startDate: must be a real/],
  ['calendar: ends before it starts', (c) => { c.calendar.endDate = '2024-01-01'; }, /^calendar\.endDate: must not be before startDate/],
  ['calendar: unknown weekday', (c) => { c.calendar.weekly[0].weekday = 'thursday'; }, /^calendar\.weekly\[0\]\.weekday: must be one of/],
  ['calendar: weekly without tags', (c) => { c.calendar.weekly[0].tags = []; }, /^calendar\.weekly\[0\]\.tags: must be a non-empty array/],
  ['calendar: date not real', (c) => { c.calendar.dates[0].date = 'halloween'; }, /^calendar\.dates\[0\]\.date: must be a real/],
  ['calendar: range backwards', (c) => { c.calendar.ranges[0].to = '2025-08-01'; }, /^calendar\.ranges\[0\]\.to: must not be before "from"/],
  ['calendar: dates not a list', (c) => { c.calendar.dates = {}; }, /^calendar\.dates: must be an array/],

  // lines
  ['lines: missing', (c) => { delete c.lines; }, /^lines: must be an object/],
  ['lines: a table missing', (c) => { delete c.lines.gossip.share; }, /^lines\.gossip\.share: must be a non-empty array/],
  ['lines: a nested table missing', (c) => { delete c.lines.rsvp.noBecause.exes; }, /^lines\.rsvp\.noBecause\.exes: must be a non-empty array/],
  ['lines: a label missing', (c) => { delete c.lines.system.joined; }, /^lines\.system\.joined: must be a non-empty string/],
  ['lines: unknown slot', (c) => { c.lines.rsvp.yes[0] = 'see you there {b}'; }, /^lines\.rsvp\.yes\[0\]: unknown slot \{b\}/],
  ['lines: gendered word', (c) => { c.lines.owner.no[1] = 'ask her next week'; }, /^lines\.owner\.no\[1\]: gendered word "her"/],
  // Every quick comment is shown to the player and posted, whatever its key: all of them are checked.
  ['lines: one of the three quick comments missing', (c) => { delete c.lines.feed.comments.tease; }, /^lines\.feed\.comments\.tease: is required/],
  ['lines: a quick comment label takes no slots', (c) => { c.lines.feed.comments.hype.label = 'go off {player}'; }, /^lines\.feed\.comments\.hype\.label: unknown slot \{player\}/],
  ['lines: an extra quick comment label, gendered', (c) => { c.lines.feed.comments.roast = { label: 'roast her', says: ['ok', 'rude', 'fair'] }; }, /^lines\.feed\.comments\.roast\.label: gendered word "her"/],
  ['lines: an extra quick comment label, a slot', (c) => { c.lines.feed.comments.roast = { label: 'roast {zz}', says: ['ok', 'rude', 'fair'] }; }, /^lines\.feed\.comments\.roast\.label: unknown slot \{zz\}/],
  ['lines: an extra quick comment answer, gendered', (c) => { c.lines.feed.comments.roast = { label: 'roast', says: ['tell her boyfriend', 'rude', 'fair'] }; }, /^lines\.feed\.comments\.roast\.says\[0\]: gendered word "her"/],
  ['lines: an extra quick comment answer, a slot', (c) => { c.lines.feed.comments.roast = { label: 'roast', says: ['{nope} said what', 'rude', 'fair'] }; }, /^lines\.feed\.comments\.roast\.says\[0\]: unknown slot \{nope\}/],
  ['lines: an extra quick comment with no answers', (c) => { c.lines.feed.comments.roast = { label: 'roast' }; }, /^lines\.feed\.comments\.roast\.says: must be a non-empty array/],
  ['lines: an extra quick comment that is not one', (c) => { c.lines.feed.comments.roast = 'roast'; }, /^lines\.feed\.comments\.roast: must be an object/],
  // Ground rule 1: nobody is written in by name, in any text that can take a slot.
  ['lines: a line names a cast member', (c) => { c.lines.rsvp.yes[0] = 'only if remy is going'; }, /^lines\.rsvp\.yes\[0\]: names "remy" outright/],
  ['lines: a quick comment answer names a cast member', (c) => { c.lines.feed.comments.tease.says[0] = 'says the one who dated Kit'; }, /^lines\.feed\.comments\.tease\.says\[0\]: names "Kit" outright/],
  ['reaction: a line names a cast member', (c) => { c.reactions.events.spilled_drink.byDisposition.warm.dialogue[0] = 'Pax would never.'; }, /spilled_drink\.byDisposition\.warm\.dialogue\[0\]: names "Pax" outright/],

  // reactions
  ['reactions: missing', (c) => { delete c.reactions; }, /^reactions: must be an object/],
  ['reactions: no events', (c) => { delete c.reactions.events; }, /^reactions\.events: must be an object/],
  ['reaction: unknown target', (c) => { c.reactions.events.spilled_drink.target = 'everyone'; }, /^reactions\.events\.spilled_drink\.target: must be one of/],
  ['reaction: a disposition missing', (c) => { delete c.reactions.events.spilled_drink.byDisposition.cold; }, /byDisposition\.cold: is required/],
  ['reaction: no dialogue', (c) => { c.reactions.events.spilled_drink.byDisposition.warm.dialogue = []; }, /byDisposition\.warm\.dialogue: needs at least one line/],
  ['reaction: unknown delta', (c) => { c.reactions.events.spilled_drink.deltas.vibes = 2; }, /deltas\.vibes: unknown delta "vibes"/],
  ['reaction: unknown mood', (c) => { c.reactions.events.spilled_drink.byDisposition.warm.mood = 'jazzed'; }, /byDisposition\.warm\.mood: must be one of/],
  ['reaction: unknown slot', (c) => { c.reactions.events.spilled_drink.memory = '{a} spilled a drink'; }, /spilled_drink\.memory: unknown slot \{a\}/],
  ['reaction: unknown ripple tag', (c) => { c.reactions.events.spilled_drink.ripple.tag = 'Event.Nope'; }, /spilled_drink\.ripple\.tag: must be one of/],
  ['reaction: keywords not strings', (c) => { c.reactions.freeTextKeywords = { hype: [1, 2] }; }, /^reactions\.freeTextKeywords\.hype: must be an array of strings/],

  // packs
  ['packs: not a list', (c) => { c.packs = {}; }, /^packs: must be an array/],
  ['pack: not an object', (c) => { c.packs.push('house_party_2'); }, /^packs\[\d+\]: must be an object/],
  ['pack: duplicate id', (c) => { c.packs.push({ ...pack(c, 'amb_home'), beats: [{ id: 'amb_other', narration: ['A quiet one.'] }] }); }, /duplicate pack id "amb_home"/],
  ['pack: bad id', (c) => { pack(c, 'amb_home').id = 'Ambient Home'; }, /\.id: must be a snake_case id/],
  ['pack: unknown kind', (c) => { pack(c, 'amb_home').kind = 'vibes'; }, /^packs\[amb_home\]\.kind: must be one of/],
  ['pack: no beats', (c) => { pack(c, 'amb_home').beats = []; }, /^packs\[amb_home\]\.beats: must be a non-empty array/],
  ['scenario: no title', (c) => { delete party(c).title; }, /^packs\[house_party\]\.title: must be a non-empty string/],
  ['scenario: unknown venue', (c) => { party(c).venue = 'the_moon'; }, /^packs\[house_party\]\.venue: unknown venue "the_moon"/],
  ['scenario: hosted not a boolean', (c) => { party(c).hosted = 'yes'; }, /\.hosted: must be true or false/],
  ['scenario: start not minutes', (c) => { party(c).start = '21:00'; }, /\.start: must be minutes since midnight/],
  ['scenario: energyStart out of range', (c) => { party(c).energyStart = 140; }, /\.energyStart: must be 0-100/],
  ['offer: missing', (c) => { delete party(c).offer; }, /^packs\[house_party\]\.offer: is required/],
  ['offer: tags not a list', (c) => { party(c).offer.tags = 'house_party_night'; }, /\.offer\.tags: must be an array of calendar tags/],
  ['offer: weight zero', (c) => { party(c).offer.weight = 0; }, /\.offer\.weight: must be a number above 0/],
  ['offer: no blurbs', (c) => { party(c).offer.blurbs = []; }, /\.offer\.blurbs: must be a non-empty array/],
  ['offer: a blurb with a role slot', (c) => { party(c).offer.blurbs[0] = '{a} is throwing a party.'; }, /\.offer\.blurbs\[0\]: unknown slot \{a\}/],
  ['offer: a blurb with {spot}', (c) => { party(c).offer.blurbs[0] = 'Meet at the {spot}.'; }, /\.offer\.blurbs\[0\]: unknown slot \{spot\}/],
  ['offer.when: a key about the room', (c) => { party(c).offer.when = { minPresent: 4 }; }, /\.offer\.when\.minPresent: "minPresent" cannot be asked before the night starts/],
  ['offer.when: a key about tonight\'s clock', (c) => { party(c).offer.when = { clock: [1200, 1500] }; }, /\.offer\.when\.clock: "clock" cannot be asked/],
  ['offer.when: unknown key', (c) => { party(c).offer.when = { mood: 'good' }; }, /\.offer\.when\.mood: unknown key "mood"/],
  ['offer.when: bad value', (c) => { party(c).offer.when = { playerIs: 'famous' }; }, /\.offer\.when\.playerIs: must be one of/],
  ['attendance: missing', (c) => { delete party(c).cast; }, /^packs\[house_party\]\.cast: is required/],
  ['attendance: unknown base', (c) => { party(c).cast.base = 'whoever'; }, /\.cast\.base: must be one of/],
  ['attendance: bad size', (c) => { party(c).cast.size = [12, 8]; }, /\.cast\.size: must be \[min, max\]/],
  ['attendance: crossGroup out of range', (c) => { party(c).cast.crossGroup = 2; }, /\.cast\.crossGroup: must be a number 0-1/],
  ['attendance: pet not a boolean', (c) => { party(c).cast.pet = 'biscuit'; }, /\.cast\.pet: must be true or false/],
  ['phases: none', (c) => { party(c).phases = []; }, /^packs\[house_party\]\.phases: must be a non-empty array/],
  ['phase: bad id', (c) => { party(c).phases[0].id = 'Pre Game'; }, /\.phases\[Pre Game\]\.id: must be a snake_case id/],
  ['phase: duplicate id', (c) => { party(c).phases[1].id = 'pregame'; }, /duplicate phase id "pregame"/],
  ['phase: no label', (c) => { delete party(c).phases[0].label; }, /\.phases\[pregame\]\.label: must be a non-empty string/],
  ['phase: bad beat count', (c) => { party(c).phases[0].beats = [3, 2]; }, /\.phases\[pregame\]\.beats: must be \[min, max\]/],
  ['phase: zero minutes a beat', (c) => { party(c).phases[0].minutesPerBeat = 0; }, /\.minutesPerBeat: must be a number above 0/],
  ['phase: unknown venue', (c) => { party(c).phases[1].venue = 'downtown'; }, /\.phases\[peak\]\.venue: unknown venue "downtown"/],
  ['phase: at.dayOffset negative', (c) => { party(c).phases[1].at = { dayOffset: -1 }; }, /\.at\.dayOffset: must be a whole number of days/],
  ['phase: at.minutes not minutes', (c) => { party(c).phases[1].at = { minutes: 'noon' }; }, /\.at\.minutes: must be minutes since midnight/],
  ['phase: narration with a role slot', (c) => { party(c).phases[0].narration = ['{a} opens the garage.']; }, /\.phases\[pregame\]\.narration\[0\]: unknown slot \{a\}/],
  ['overlay: bad "into"', (c) => { pack(c, 'ov_messy').into = ['party', 'ambient']; }, /^packs\[ov_messy\]\.into: must be "any" or a list of/],
  ['overlay: share out of range', (c) => { pack(c, 'ov_messy').share = 1.5; }, /^packs\[ov_messy\]\.share: must be a number 0-1/],

  // beats: the fields that decide the draw
  ['beat: not an object', (c) => { party(c).beats.push('hp_new'); }, /\.beats\[\d+\]: must be an object/],
  ['beat: bad id', add({ id: 'HP New' }), /\.beats\[HP New\]\.id: must be a snake_case id/],
  ['beat: duplicate id, even across packs', add({ id: 'pn_round' }), /duplicate beat id "pn_round"/],
  ['beat: nothing to show', add({ narration: undefined, effects: [{ op: 'world', drama: 1 }] }), /beats\[hp_new\]: needs at least one of narration, chat, feed/],
  ['beat: unknown phase', add({ phase: ['afterparty'] }), /\.phase: unknown phase "afterparty" in this pack/],
  ['beat: weight zero', add({ weight: 0 }), /\.weight: must be a number above 0/],
  ['beat: max zero', add({ max: 0 }), /\.max: must be a whole number, 1 or more/],
  ['beat: negative cooldown', add({ cooldownDays: -1 }), /\.cooldownDays: must be a whole number of days/],
  ['beat: after an unknown beat', add({ after: 'hp_nothing' }), /\.after: unknown beat "hp_nothing"/],
  ['beat: after itself', add({ after: 'hp_new' }), /\.after: unknown beat "hp_new"/],
  ['beat: unknown ripple tag', add({ ripple: 'Event.Earthquake' }), /\.ripple: must be one of/],
  ['beat: in a ripple pack without a ripple', add({}, 'rip_answers'), /\.ripple: every beat in a ripple pack answers a ripple tag/],
  ['beat: tags not a list', add({ tags: 'drama' }), /\.tags: must be an array of strings/],
  ['intro: broken like any beat', (c) => { party(c).intro.narration = ['{zz} arrives.']; }, /^packs\[house_party\]\.intro\.narration\[0\]: unknown slot \{zz\}/],

  // when
  ['when: not an object', add({ when: 'late' }), /\.when: must be an object/],
  ['when: unknown key', add({ when: { vibe: 'good' } }), /\.when\.vibe: unknown key "vibe"/],
  ['when.world: unknown stat', add({ when: { world: { hype: [0, 10] } } }), /\.when\.world\.hype: unknown world stat/],
  ['when.world: not a range', add({ when: { world: { drama: 40 } } }), /\.when\.world\.drama: must be \[lo, hi\]/],
  ['when.world: backwards range', add({ when: { world: { drama: [60, 40] } } }), /\.when\.world\.drama: must be \[lo, hi\]/],
  ['when.flags: not names', add({ when: { flags: [true] } }), /\.when\.flags: must be a list of flag names/],
  ['when.notFlags: not names', add({ when: { notFlags: [3] } }), /\.when\.notFlags: must be a list of flag names/],
  ['when.minPresent: negative', add({ when: { minPresent: -2 } }), /\.when\.minPresent: must be a whole number/],
  ['when.maxPresent: not a number', add({ when: { maxPresent: 'few' } }), /\.when\.maxPresent: must be a whole number/],
  ['when.playerIs: unknown', add({ when: { playerIs: 'cool' } }), /\.when\.playerIs: must be one of/],
  ['when.playerNot: unknown', add({ when: { playerNot: ['owner', 'cool'] } }), /\.when\.playerNot: must be one of/],
  ['when.clock: not a range', add({ when: { clock: 1500 } }), /\.when\.clock: must be \[fromMinutes, toMinutes\]/],
  ['when.slot: unknown', add({ when: { slot: 'dawn' } }, 'amb_home'), /\.when\.slot: must be one of/],
  ['when.dayTags: not tags', add({ when: { dayTags: [5] } }), /\.when\.dayTags: must be a list of calendar tags/],
  ['when.after: not an object', add({ when: { after: 'party' } }, 'amb_home'), /\.when\.after: must be an object/],
  ['when.after: unknown key', add({ when: { after: { venue: 'home' } } }, 'amb_home'), /\.when\.after\.venue: unknown key/],
  ['when.after: unknown kind', add({ when: { after: { kinds: ['rager'] } } }, 'amb_home'), /\.when\.after\.kinds: must be a list of/],
  ['when.after: hosted not a boolean', add({ when: { after: { hosted: 'yes' } } }, 'amb_home'), /\.when\.after\.hosted: must be true or false/],
  ['when.chance: out of range', add({ when: { chance: 1.5 } }), /\.when\.chance: must be a number 0-1/],

  // roles
  ['roles: not an object', add({ roles: ['a'] }), /\.roles: must be an object of slot name to role/],
  ...['player', 'venue', 'host', 'owner', 'bridge', 'pet', 'memory', 'spot'].map((name) => [
    `role: "${name}" is reserved`, add({ roles: { [name]: {} } }), new RegExp(`\\.roles\\.${name}: "${name}" cannot be a slot name`),
  ]),
  ['role: a name that is not a word', add({ roles: { 'the guy': {} } }), /cannot be a slot name/],
  ['role: not an object', add({ roles: { a: 'present' } }), /\.roles\.a: must be an object/],
  ['role: unknown key', add({ roles: { a: { when: {} } } }), /\.roles\.a\.when: unknown key "when"/],
  ['who: unknown', add({ roles: { a: { who: 'everybody' } } }), /\.roles\.a\.who: must be one of/],
  ['who: unknown group', add({ roles: { a: { who: 'group:rivals' } } }), /\.roles\.a\.who: unknown group "rivals"/],
  ['where: not an object', add({ roles: { a: { where: 'stoner' } } }), /\.roles\.a\.where: must be an object/],
  ['where: unknown key', add({ roles: { a: { where: { height: [0, 10] } } } }), /\.where\.height: unknown key "height"/],
  ['where.tag: outside the vocabulary and nobody has it', add({ roles: { a: { where: { tag: 'wizard' } } } }), /\.where\.tag: unknown tag "wizard"/],
  ['where.notTag: outside the vocabulary', add({ roles: { a: { where: { notTag: 'wizard' } } } }), /\.where\.notTag: unknown tag "wizard"/],
  ['where.tagsAny: empty', add({ roles: { a: { where: { tagsAny: [] } } } }), /\.where\.tagsAny: must be a non-empty list of tags/],
  ['where.tagsAny: one unknown', add({ roles: { a: { where: { tagsAny: ['stoner', 'wizard'] } } } }), /\.where\.tagsAny: unknown tag "wizard"/],
  ['where.trait: unknown trait', add({ roles: { a: { where: { trait: { charm: [50, 100] } } } } }), /\.where\.trait\.charm: must be a trait/],
  ['where.trait: not a range', add({ roles: { a: { where: { trait: { petty: 70 } } } } }), /\.where\.trait\.petty: must be a trait/],
  ['where.drunk: not a range', add({ roles: { a: { where: { drunk: 'very' } } } }), /\.where\.drunk: must be \[lo, hi\]/],
  ['where.energy: not a range', add({ roles: { a: { where: { energy: [50] } } } }), /\.where\.energy: must be \[lo, hi\]/],
  ['where.mood: unknown', add({ roles: { a: { where: { mood: ['jazzed'] } } } }), /\.where\.mood: must be one of/],
  ['where.resident: not a boolean', add({ roles: { a: { where: { resident: 'yes' } } } }), /\.where\.resident: must be true or false/],
  ['where.single: not a boolean', add({ roles: { a: { where: { single: 1 } } } }), /\.where\.single: must be true or false/],
  ['where.protected: not a boolean', add({ roles: { a: { where: { protected: 'no' } } } }), /\.where\.protected: must be true or false/],
  ['where.group: unknown', add({ roles: { a: { where: { group: 'rivals' } } } }), /\.where\.group: unknown group "rivals"/],
  ['where.not: only host, owner or bridge', add({ roles: { a: { where: { not: 'pet' } } } }), /\.where\.not: must be host, owner or bridge/],
  ['where.hasProp: not a key', add({ roles: { a: { where: { hasProp: 7 } } } }), /\.where\.hasProp: must be a prop key/],
  ['rel: not an object', add({ roles: { a: {}, b: { rel: ['a'] } } }), /\.rel\[0\]: must be an object/],
  ['rel: unknown key', add({ roles: { a: {}, b: { rel: [{ with: 'a', vibes: [0, 10] }] } } }), /\.rel\[0\]\.vibes: unknown key/],
  ['rel.with: a later role', add({ roles: { a: { rel: [{ with: 'b', trust: [0, 100] }] }, b: {} } }), /\.rel\[0\]\.with: "b" must be a role written earlier/],
  ['rel.with: missing', add({ roles: { a: {}, b: { rel: [{ trust: [0, 100] }] } } }), /\.rel\[0\]\.with: "undefined" must be a role written earlier/],
  ['rel: not a range', add({ roles: { a: {}, b: { rel: [{ with: 'a', tension: 50 }] } } }), /\.rel\[0\]\.tension: must be \[lo, hi\]/],
  ['rel.status: unknown', add({ roles: { a: {}, b: { rel: [{ with: 'a', status: ['married'] }] } } }), /\.rel\[0\]\.status: must be a list of/],
  ['rel: a flag that is not a boolean', add({ roles: { a: {}, b: { rel: [{ with: 'a', family: 'yes' }] } } }), /\.rel\[0\]\.family: must be true or false/],
  ['pick: not "random" or an object', add({ roles: { a: { pick: 'best' } } }), /\.pick: must be "random" or \{ by, order \}/],
  ['pick.by: unknown stat', add({ roles: { a: { pick: { by: 'height' } } } }), /\.pick\.by: must be trait/],
  ['pick.by: unknown trait', add({ roles: { a: { pick: { by: 'trait.charm' } } } }), /\.pick\.by: must be trait/],
  ['pick.by: a later role', add({ roles: { a: { pick: { by: 'trust:b' } }, b: {} } }), /\.pick\.by: must be trait/],
  ['pick.order: unknown', add({ roles: { a: { pick: { by: 'drunk', order: 'most' } } } }), /\.pick\.order: must be max or min/],
  // The pet works as rel.with and in pick.by, but a pair with the pet keeps trust and nothing else.
  ['rel.with the pet: tension', add({ roles: { a: { rel: [{ with: 'pet', tension: [0, 10] }] } } }), /\.rel\[0\]\.tension: a pair with the pet only has trust/],
  ['rel.with the pet: attraction', add({ roles: { a: { rel: [{ with: 'pet', attraction: [50, 100] }] } } }), /\.rel\[0\]\.attraction: a pair with the pet only has trust/],
  ['rel.with the pet: canRomance', add({ roles: { a: { rel: [{ with: 'pet', canRomance: true }] } } }), /\.rel\[0\]\.canRomance: a pair with the pet only has trust/],
  ['pick.by: tension with the pet', add({ roles: { a: { pick: { by: 'tension:pet', order: 'max' } } } }), /\.pick\.by: must be trait.*only trust:pet with the pet/],
  ['pick.by: attraction to the pet', add({ roles: { a: { pick: { by: 'attraction:pet', order: 'max' } } } }), /\.pick\.by: must be trait/],
  ['recall: not an object', add({ recall: 'embarrassing', narration: ['Remember that {memory}?'] }), /\.recall: must be an object/],
  ['recall: unknown key', add({ recall: { about: 'a' }, narration: ['Remember that {memory}?'] }), /\.recall\.about: unknown key/],
  ['recall: unknown role', add({ recall: { role: 'a' }, narration: ['Remember that {memory}?'] }), /\.recall\.role: unknown role "a"/],
  ['recall: negative age', add({ recall: { minAgeDays: -3 }, narration: ['Remember that {memory}?'] }), /\.recall\.minAgeDays: must be a whole number of days/],
  ['{memory} with no recall', add({ narration: ['Remember that {memory}?'] }), /\.narration\[0\]: \{memory\} needs a "recall" on the beat/],

  // text
  ['text: empty', add({ narration: [''] }), /\.narration\[0\]: must be a non-empty string/],
  ['text: not a string', add({ narration: [42] }), /\.narration\[0\]: must be a non-empty string/],
  ['text: unknown slot', add({ narration: ['{zz} walks in.'] }), /\.narration\[0\]: unknown slot \{zz\}/],
  ['text: unknown slot form', add({ roles: { a: {} }, narration: ['{a.nickname} walks in.'] }), /\.narration\[0\]: \{a\.nickname\}: no "prop" effect anywhere sets "nickname"/],
  ['text: unbalanced brace', add({ roles: { a: {} }, narration: ['{a} walks in}.'] }), /\.narration\[0\]: unbalanced/],
  ...['he', 'she', 'him', 'her', 'his', 'hers', 'himself', 'herself', 'boyfriend', 'girlfriend',
    'boyfriends', 'girlfriends', 'bf', 'gf', 'hes', 'shes', 'wingman', 'wingwoman'].map((word) => [
    `text: "${word}" in narration`, add({ roles: { a: {} }, narration: [`{a} says ${word} is fine.`] }), new RegExp(`\\.narration\\[0\\]: gendered word "${word}"`),
  ]),
  ['text: gendered word, capitalised, in chat', add({ roles: { a: {} }, chat: [{ thread: 'event', from: 'a', text: 'She left already' }] }), /\.chat\[0\]\.text: gendered word "She"/],
  ['text: gendered word in a caption', add({ roles: { a: {} }, feed: [{ from: 'a', kind: 'post', caption: 'me and my girlfriend' }] }), /\.feed\[0\]\.caption: gendered word "girlfriend"/],
  ['text: gendered word in an option label', withPlayer({ choice: choice(option({ label: 'Tell him' }), option({ id: 'no' })) }), /\.options\[yes\]\.label: gendered word "him"/],
  ['text: gendered word in a rumour', fx({ op: 'rumor', text: '{a} dumped her', about: ['a'] }), /\.effects\[0\]\.text: gendered word "her"/],
  // Ground rule 1: a personality is never pinned on a person by name. Roles and slots only.
  ['text: a first name in narration', add({ roles: { a: {} }, narration: ['Remy is high again and {a} is filming it. Typical Remy.'] }), /\.narration\[0\]: names "Remy" outright/],
  ['text: a first name in lowercase chat', add({ roles: { a: {} }, chat: [{ thread: 'event', from: 'a', text: 'remy is such a burnout lol' }] }), /\.chat\[0\]\.text: names "remy" outright/],
  ['text: an id', add({ narration: ['sam_dex is here.'] }), /\.narration\[0\]: names "sam_dex" outright/],
  ['text: a disambiguated label', add({ narration: ['Everybody waits for Sam (home crew).'] }), /\.narration\[0\]: names "Sam" outright|names "Sam \(home crew\)" outright/],
  ['text: the pet by name', add({ narration: ['Biscuit is on the counter again.'] }), /\.narration\[0\]: names "Biscuit" outright/],
  ['text: a name that is an ordinary word, mid-sentence', add({ narration: ['Somebody hands Ivy a drink.'] }), /\.narration\[0\]: names "Ivy" outright/],
  ['text: a name in a caption', add({ roles: { a: {} }, feed: [{ from: 'a', kind: 'post', caption: 'me and dex' }] }), /\.feed\[0\]\.caption: names "dex" outright/],
  ['text: a name in a memory', fx({ op: 'memory', text: '{a} fell in the pool with Milo', who: ['a'] }), /\.effects\[0\]\.text: names "Milo" outright/],
  ['narration names the player role', withPlayer({ narration: ['{p} walks in with {a}.'] }), /\.narration\[0\]: \{p\} names the player: narration says "you"/],
  ['narration names {player}', add({ narration: ['{player} walks in.'] }), /\.narration\[0\]: \{player\} names the player/],
  ['a choice prompt names the player', withPlayer({ choice: { ...choice(), prompt: '{p}, well?' } }), /\.choice\.prompt: \{p\} names the player/],
  ['option narration names the player', withPlayer({ choice: choice(option({ narration: '{p} says yes.' }), option({ id: 'no' })) }), /\.options\[yes\]\.narration: \{p\} names the player/],
  ['a memory names the player', fx({ op: 'memory', text: '{p} fell in the pool', who: ['p'] }), /\.effects\[0\]\.text: \{p\} names the player/],

  // chat
  ['chat: not a list', add({ chat: { thread: 'event' } }), /\.chat: must be an array/],
  ['chat: unknown key', add({ roles: { a: {} }, chat: [{ thread: 'event', from: 'a', text: 'hi', to: 'b' }] }), /\.chat\[0\]\.to: unknown key/],
  ['chat: from an unknown slot', add({ chat: [{ thread: 'event', from: 'a', text: 'hi' }] }), /\.chat\[0\]\.from: unknown slot "a"/],
  ['chat: from the player role', withPlayer({ chat: [{ thread: 'event', from: 'p', text: 'hi' }] }), /\.chat\[0\]\.from: the player never texts on their own/],
  ['chat: from {player}', add({ chat: [{ thread: 'event', from: 'player', text: 'hi' }] }), /\.chat\[0\]\.from: the player never texts on their own/],
  ['chat: from the pet', add({ roles: { d: { who: 'pet' } }, chat: [{ thread: 'event', from: 'd', text: 'woof' }] }), /\.chat\[0\]\.from: the pet cannot text/],
  ['chat: unknown thread', add({ roles: { a: {} }, chat: [{ thread: 'everyone', from: 'a', text: 'hi' }] }), /\.chat\[0\]\.thread: must be house, crew, event or dm:<slot>/],
  ['chat: a DM with the player', withPlayer({ chat: [{ thread: 'dm:p', from: 'a', text: 'hi' }] }), /\.chat\[0\]\.thread: dm:p must name a role other than the player or the pet/],
  ['chat: no text', add({ roles: { a: {} }, chat: [{ thread: 'event', from: 'a' }] }), /\.chat\[0\]\.text: must be a non-empty string/],
  ['replies: empty', add({ roles: { a: {} }, chat: [{ thread: 'dm:a', from: 'a', text: 'well?', replies: [] }] }), /\.replies: must be a non-empty array/],
  ['reply: duplicate id', add({ roles: { a: {} }, chat: [{ thread: 'dm:a', from: 'a', text: 'well?', replies: [option(), option()] }] }), /\.replies\[yes\]\.id: must be an id, unique among the replies/],
  ['reply: unknown tone', add({ roles: { a: {} }, chat: [{ thread: 'dm:a', from: 'a', text: 'well?', replies: [option({ tone: 'smug' })] }] }), /\.replies\[yes\]\.tone: must be one of/],
  ['reply: unknown key', add({ roles: { a: {} }, chat: [{ thread: 'dm:a', from: 'a', text: 'well?', replies: [option({ narration: 'no' })] }] }), /\.replies\[yes\]\.narration: unknown key/],
  ['reply: a broken "then"', add({ roles: { a: {} }, chat: [{ thread: 'dm:a', from: 'a', text: 'well?', replies: [option({ then: [{ thread: 'dm:a', from: 'zz', text: 'ok' }] })] }] }), /\.then\[0\]\.from: unknown slot "zz"/],
  ['reply: a broken effect', add({ roles: { a: {} }, chat: [{ thread: 'dm:a', from: 'a', text: 'well?', replies: [option({ effects: [{ op: 'explode' }] })] }] }), /\.replies\[yes\]\.effects\[0\]\.op: unknown op "explode"/],

  // feed
  ['feed: not a list', add({ feed: 'story' }), /\.feed: must be an array/],
  ['feed: from the player', withPlayer({ feed: [{ from: 'p', kind: 'story', caption: 'us' }] }), /\.feed\[0\]\.from: the player never posts on their own/],
  ['feed: from the pet', add({ roles: { d: { who: 'pet' } }, feed: [{ from: 'd', kind: 'story', caption: 'stick' }] }), /\.feed\[0\]\.from: the pet cannot post/],
  ['feed: unknown kind', add({ roles: { a: {} }, feed: [{ from: 'a', kind: 'reel', caption: 'us' }] }), /\.feed\[0\]\.kind: must be one of/],
  ['feed: no caption', add({ roles: { a: {} }, feed: [{ from: 'a', kind: 'post' }] }), /\.feed\[0\]\.caption: must be a non-empty string/],
  ['feed: "with" an unknown slot', add({ roles: { a: {} }, feed: [{ from: 'a', kind: 'post', caption: 'us', with: ['zz'] }] }), /\.feed\[0\]\.with\[0\]: unknown slot "zz"/],
  ['feed: unknown key', add({ roles: { a: {} }, feed: [{ from: 'a', kind: 'post', caption: 'us', likes: 4 }] }), /\.feed\[0\]\.likes: unknown key/],

  // choice
  ['choice: no player role', add({ roles: { a: {} }, choice: choice() }), /\.choice: a choice needs a role with who: "player"/],
  ['choice: in an ambient beat', (c) => { pack(c, 'amb_home').beats.push({ id: 'amb_new', roles: { p: { who: 'player' } }, narration: ['Your phone buzzes.'], choice: choice() }); }, /\.choice: ambient beats cannot hold a choice/],
  ['choice: in the outro', (c) => { Object.assign(party(c).outro, { roles: { p: { who: 'player' } }, choice: choice() }); }, /\.outro\.choice: the outro cannot hold a choice/],
  ['choice: one option', withPlayer({ choice: choice(option()) }), /\.choice\.options: must have two to four options/],
  ['choice: five options', withPlayer({ choice: choice(...['a', 'b', 'c', 'd', 'e'].map((id) => option({ id }))) }), /\.choice\.options: must have two to four options/],
  ['choice: no prompt', withPlayer({ choice: { options: choice().options } }), /\.choice\.prompt: must be a non-empty string/],
  ['option: duplicate id', withPlayer({ choice: choice(option(), option()) }), /\.options\[yes\]\.id: must be an id, unique among the options/],
  ['option: unknown tone', withPlayer({ choice: choice(option({ tone: 'smug' }), option({ id: 'no' })) }), /\.options\[yes\]\.tone: must be one of/],
  ['option: unknown key', withPlayer({ choice: choice(option({ weight: 2 }), option({ id: 'no' })) }), /\.options\[yes\]\.weight: unknown key/],
  ['option: a broken "when"', withPlayer({ choice: choice(option({ when: { chance: 3 } }), option({ id: 'no' })) }), /\.options\[yes\]\.when\.chance: must be a number 0-1/],

  // effects
  ['effects: not a list', add({ effects: { op: 'end' } }), /\.effects: must be an array/],
  ['effect: no op', fx({ a: 'a', b: 'b', trust: 2 }), /\.effects\[0\]\.op: unknown op "undefined"/],
  ['effect: unknown op', fx({ op: 'teleport', who: 'a' }), /\.effects\[0\]\.op: unknown op "teleport"/],
  ['effect: unknown key', fx({ op: 'pair', a: 'a', b: 'b', trust: 2, respect: 4 }), /\.effects\[0\]\.respect: unknown key/],
  ['pair: nothing to change', fx({ op: 'pair', a: 'a', b: 'b' }), /\.effects\[0\]: needs at least one of trust, tension, attraction, attractionBack/],
  ['pair: the same person twice', fx({ op: 'pair', a: 'a', b: 'a', trust: 2 }), /\.effects\[0\]: "a" and "b" must be different people/],
  ['pair: an unknown slot', fx({ op: 'pair', a: 'a', b: 'zz', trust: 2 }), /\.effects\[0\]\.b: unknown slot "zz"/],
  ['pair: not a number', fx({ op: 'pair', a: 'a', b: 'b', trust: 'lots' }), /\.effects\[0\]\.trust: must be a number/],
  ['pair: attraction to the pet', fx({ op: 'pair', a: 'a', b: 'd', attraction: 5 }), /\.effects\[0\]: nobody is attracted to the pet/],
  ['guard: the player\'s attraction outside a choice', fx({ op: 'pair', a: 'p', b: 'a', attraction: 5 }), /\.effects\[0\]\.attraction: the player's attraction only changes inside a choice option or a reply/],
  ['guard: the player\'s attraction, written the other way round', fx({ op: 'pair', a: 'a', b: 'p', attractionBack: 5 }), /\.effects\[0\]\.attractionBack: the player's attraction only changes/],
  ['guard: the player\'s attraction through {player}', fx({ op: 'pair', a: 'player', b: 'a', attraction: 5 }), /\.effects\[0\]\.attraction: the player's attraction only changes/],
  ['guard: the player\'s status outside a choice', fx({ op: 'status', a: 'p', b: 'a', set: 'talking' }), /\.effects\[0\]: the player's relationship status only changes inside a choice option or a reply/],
  ['guard: the player\'s status, as b', fx({ op: 'status', a: 'a', b: 'p', set: 'exes' }), /\.effects\[0\]: the player's relationship status only changes/],
  ['guard: the pet as a partner', fx({ op: 'status', a: 'a', b: 'd', set: 'dating' }), /\.effects\[0\]: the pet has no relationship status/],
  ['status: cannot be set to crush or beef', fx({ op: 'status', a: 'a', b: 'b', set: 'beef' }), /\.effects\[0\]\.set: must be one of: talking, dating, exes, none/],
  ['char: unknown slot', fx({ op: 'char', who: 'zz', drunk: 5 }), /\.effects\[0\]\.who: unknown slot "zz"/],
  ['char: unknown mood', fx({ op: 'char', who: 'a', mood: 'jazzed' }), /\.effects\[0\]\.mood: must be one of/],
  ['char: unknown trait', fx({ op: 'char', who: 'a', trait: { charm: 2 } }), /\.effects\[0\]\.trait\.charm: must be one of/],
  ['char: trait not an object', fx({ op: 'char', who: 'a', trait: 'petty' }), /\.effects\[0\]\.trait: must be \{ name: delta \}/],
  ['world: nothing to change', fx({ op: 'world' }), /\.effects\[0\]: needs at least one of houseHeat/],
  ['world: not a number', fx({ op: 'world', drama: 'up' }), /\.effects\[0\]\.drama: must be a number/],
  ['memory: no text', fx({ op: 'memory', who: ['a'] }), /\.effects\[0\]\.text: must be a non-empty string/],
  ['memory: an unknown slot', fx({ op: 'memory', text: '{a} sang', who: ['zz'] }), /\.effects\[0\]\.who\[0\]: unknown slot "zz"/],
  ['memory: weight out of range', fx({ op: 'memory', text: '{a} sang', who: ['a'], weight: 5 }), /\.effects\[0\]\.weight: must be 1-3/],
  ['memory: tags not a list', fx({ op: 'memory', text: '{a} sang', who: ['a'], tags: 'karaoke' }), /\.effects\[0\]\.tags: must be an array of strings/],
  ['rumor: about nobody', fx({ op: 'rumor', text: 'something happened', about: [] }), /\.effects\[0\]\.about: must name at least one slot/],
  ['rumor: valence out of range', fx({ op: 'rumor', text: '{a} cried', about: ['a'], valence: -2 }), /\.effects\[0\]\.valence: must be between -1 and 1/],
  ['rumor: juicy out of range', fx({ op: 'rumor', text: '{a} cried', about: ['a'], juicy: 0 }), /\.effects\[0\]\.juicy: must be 1-3/],
  ['rumor: unknown witness', fx({ op: 'rumor', text: '{a} cried', about: ['a'], witnesses: ['zz'] }), /\.effects\[0\]\.witnesses\[0\]: unknown slot "zz"/],
  ['flag: neither set nor clear', fx({ op: 'flag' }), /\.effects\[0\]: needs exactly one of "set" or "clear"/],
  ['flag: both set and clear', fx({ op: 'flag', set: 'x', clear: 'y' }), /\.effects\[0\]: needs exactly one of "set" or "clear"/],
  ['ripple: unknown tag', fx({ op: 'ripple', tag: 'Event.Flood' }), /\.effects\[0\]\.tag: must be one of/],
  ['leave: the player', fx({ op: 'leave', who: 'p' }), /\.effects\[0\]\.who: the player does not leave on their own/],
  ['leave: an unknown slot', fx({ op: 'leave', who: 'zz' }), /\.effects\[0\]\.who: unknown slot "zz"/],
  ['arrive: an unknown slot', fx({ op: 'arrive', who: 'zz' }), /\.effects\[0\]\.who: unknown slot "zz"/],
  ['moment: unknown risk', fx({ op: 'moment', caption: '{a} vs gravity', about: ['a'], risk: 'spicy' }), /\.effects\[0\]\.risk: must be one of/],
  ['moment: no caption', fx({ op: 'moment', about: ['a'], risk: 'hype' }), /\.effects\[0\]\.caption: must be a non-empty string/],
  ['mini: unknown game', fx({ op: 'mini', game: 'flip_cup' }), /\.effects\[0\]\.game: must be one of/],
  ['mini: with an unknown slot', fx({ op: 'mini', game: 'beer_pong', with: ['zz'] }), /\.effects\[0\]\.with\[0\]: unknown slot "zz"/],
  ['queue: unknown beat', fx({ op: 'queue', beat: 'hp_nothing' }), /\.effects\[0\]\.beat: unknown beat "hp_nothing"/],
  ['queue: "in" below one', fx({ op: 'queue', beat: 'hp_loud', in: 0 }), /\.effects\[0\]\.in: must be a whole number of beats, 1 or more/],
  ['offer: unknown scenario', fx({ op: 'offer', scenario: 'moon_trip' }), /\.effects\[0\]\.scenario: unknown scenario "moon_trip"/],
  ['offer: a pack that is not a night out', fx({ op: 'offer', scenario: 'amb_home' }), /\.effects\[0\]\.scenario: unknown scenario "amb_home"/],
  ['offer: days below one', fx({ op: 'offer', scenario: 'diner_run', days: 0 }), /\.effects\[0\]\.days: must be a whole number of days, 1 or more/],
  ['prop: neither value nor oneOf', fx({ op: 'prop', who: 'a', key: 'costume' }), /\.effects\[0\]: needs exactly one of "value" or "oneOf"/],
  ['prop: both value and oneOf', fx({ op: 'prop', who: 'a', key: 'costume', value: 'a ghost', oneOf: ['a pirate'] }), /\.effects\[0\]: needs exactly one of "value" or "oneOf"/],
  ['prop: empty oneOf', fx({ op: 'prop', who: 'a', key: 'costume', oneOf: [] }), /\.effects\[0\]\.oneOf: must be a non-empty list/],
  ['prop: a reserved key', fx({ op: 'prop', who: 'a', key: 'full', value: 'x' }), /\.effects\[0\]\.key: must be a snake_case key other than full, kind/],
  ['prop: a key that is not a word', fx({ op: 'prop', who: 'a', key: 'The Costume', value: 'x' }), /\.effects\[0\]\.key: must be a snake_case key/],
  ['prop: a value with a slot in it', fx({ op: 'prop', who: 'a', key: 'costume', value: '{b}' }), /\.effects\[0\]\.value: unknown slot \{b\}/],
  ['prop: a gendered value', fx({ op: 'prop', who: 'a', key: 'costume', oneOf: ['a ghost', 'his ex'] }), /\.effects\[0\]\.oneOf\[1\]: gendered word "his"/],
  ['prop: an unknown slot', fx({ op: 'prop', who: 'zz', key: 'costume', value: 'a ghost' }), /\.effects\[0\]\.who: unknown slot "zz"/],
  ['guard: the player\'s prop outside a choice', fx({ op: 'prop', who: 'p', key: 'costume', value: 'a ghost' }), /\.effects\[0\]\.who: the player's props are only set inside a choice option or a reply/],
];

// Ground rule 2's word list catches how the words get typed, and a role noun that only fits one gender.
BROKEN.push(
  ['text: "bf" in lowercase chat', add({ roles: { a: {} }, chat: [{ thread: 'event', from: 'a', text: 'my bf is outside' }] }), /\.chat\[0\]\.text: gendered word "bf"/],
  ['text: "shes" without the apostrophe', add({ roles: { a: {} }, chat: [{ thread: 'event', from: 'a', text: 'shes not coming' }] }), /\.chat\[0\]\.text: gendered word "shes"/],
  ['text: "wingman" in narration', add({ roles: { a: {}, b: {} }, narration: ['{a} is {b\'s} wingman tonight.'] }), /\.narration\[0\]: gendered word "wingman"/],
  // Every object in a choice is checked for keys it does not know, the choice itself included.
  ['choice: an unknown key on the choice', withPlayer({ choice: { ...choice(), typo: 1 } }), /\.choice\.typo: unknown key "typo"/],
  ['choice: effects written on the choice instead of an option', withPlayer({ choice: { ...choice(), effects: [{ op: 'world', drama: 2 }] } }), /\.choice\.effects: unknown key "effects"/],
);

test(`the validator rejects each of ${BROKEN.length} broken variants with an error at the right place`, async (t) => {
  for (const [name, edit, pattern] of BROKEN) {
    await t.test(name, () => {
      const result = report(edit);
      assert.equal(result.ok, false, 'must not be ok');
      const lines = shown(result.errors);
      assert.ok(lines.some((line) => pattern.test(line)), `no error matched ${pattern}\n  got:\n  ${lines.join('\n  ')}`);
    });
  }
});

// --- what the player may do inside a choice or a reply ----------------------------------------------

const PICKED = [
  { op: 'pair', a: 'p', b: 'a', attraction: 8 },
  { op: 'pair', a: 'a', b: 'p', attractionBack: 8 },
  { op: 'status', a: 'p', b: 'a', set: 'talking' },
  { op: 'prop', who: 'p', key: 'costume', value: 'a ghost' },
];

test('the player guards lift inside a choice option and inside a reply', () => {
  const inOption = report(withPlayer({ choice: choice(option({ effects: PICKED, narration: 'You go as {p.costume}.' }), option({ id: 'no' })) }));
  assert.deepEqual(inOption, { ok: true, errors: [], warnings: [] });
  const inReply = report(withPlayer({ chat: [{ thread: 'dm:a', from: 'a', text: 'well {player}?', replies: [option({ effects: PICKED })] }] }));
  assert.deepEqual(inReply, { ok: true, errors: [], warnings: [] });
});

test('the pet works as rel.with and as pick.by trust:pet, as the contract says, and the engine casts by it', () => {
  const edit = (c) => party(c).beats.push(
    { id: 'hp_dog_person', roles: { a: { rel: [{ with: 'pet', trust: [0, 100] }] } }, narration: ['{a} lets {pet} have the last of the chips.'] },
    { id: 'hp_dog_pick', roles: { a: { pick: { by: 'trust:pet', order: 'max' } } }, narration: ['{pet} picks {a} to sit on.'] },
  );
  assert.deepEqual(report(edit), { ok: true, errors: [], warnings: [] });
  const cast = fixtureCast();
  const content = fixtureContent();
  edit(content);
  const director = createDirector({ cast, content });
  const state = director.newGame({ playerId: 'remy', seed: 3 });
  director.startScenario(state, 'house_party', { present: ['juno', 'theo', 'dex', 'milo', 'biscuit'] });
  const run = beginRun(director.engine, state);
  const trust = (id) => readPair(run, id, 'biscuit').trust;
  for (const id of ['juno', 'theo', 'dex', 'milo']) touchPair(run, id, 'biscuit').trust = { juno: 95, theo: 10, dex: 12, milo: 11 }[id];
  const beats = Object.fromEntries(content.packs.flatMap((p) => p.beats ?? []).map((b) => [b.id, b]));
  const closeTo = { ...beats.hp_dog_person, roles: { a: { rel: [{ with: 'pet', trust: [90, 100] }] } } };
  assert.deepEqual(castRoles(run, closeTo), { a: 'juno' }, 'only the one the dog trusts that much');
  assert.equal(castRoles(run, { ...closeTo, roles: { a: { rel: [{ with: 'pet', trust: [99, 100] }] } } }), null);
  const picked = new Set();
  for (let i = 0; i < 30; i += 1) picked.add(castRoles(run, beats.hp_dog_pick).a);
  assert.deepEqual([...picked].sort(), ['dex', 'juno', 'milo'], 'the top three by trust with the pet');
  assert.ok(trust('juno') > trust('theo'));
});

test('spoken text may name the player; narration may not', () => {
  const ok = report(withPlayer({
    narration: ['{a} waves at you.'],
    chat: [{ thread: 'event', from: 'a', text: '{player} get over here' }, { thread: 'event', from: 'a', text: "{p's} round" }],
    feed: [{ from: 'a', kind: 'story', caption: 'found {p}' }],
    effects: [{ op: 'rumor', text: '{p} and {a} vanished', about: ['p', 'a'] }, { op: 'moment', caption: '{player} on the table', about: ['p'], risk: 'hype' }],
    choice: choice(option({ label: 'Tell {a} it is {p} time' }), option({ id: 'no' })),
  }));
  assert.deepEqual(ok, { ok: true, errors: [], warnings: [] });
});

test('"_" keys are notes: never checked, never warned about', () => {
  const result = report((c) => {
    c.calendar._notes = 'football dates are placeholders';
    c.reactions._notes = ['write small numbers'];
    c.reactions.events._notes = ['one rule per event type'];
    party(c)._todo = 'more late beats';
    party(c).beats[0]._why = 'the shots beat';
    party(c).beats[0].effects[0]._note = 'energy';
    party(c).beats[0].roles.a.where._note = 'needs a fallback';
    c.lines.feed.comments._notes = 'hype, tease and support are required';
  });
  assert.deepEqual(result, { ok: true, errors: [], warnings: [] });
});

test('names: an ordinary word that is also a name is fine in lowercase or at the start of a sentence; titles are not text', () => {
  const result = report((c) => {
    party(c).beats.push({ id: 'hp_new', roles: { a: {} }, narration: ['Ivy grows up the fence by the lanai. {a} gets poison ivy anyway.'] });
    c.venues[1].name = "Remy's corner pub";
    pack(c, 'pub_night').title = 'Dex night';
  });
  assert.deepEqual(shown(result.errors), []);
});

test('an extra quick comment is offered and posted, and a note is neither', () => {
  const director = createDirector({
    cast: fixtureCast(),
    content: (() => {
      const c = fixtureContent();
      c.lines.feed.comments.roast = { label: '💀', says: ['ok that one hurt', 'rude but fair', 'i walked into that'] };
      c.lines.feed.comments._notes = 'not a quick comment';
      return c;
    })(),
  });
  const state = director.newGame({ playerId: 'remy', seed: 2 });
  assert.deepEqual(director.view(state).feed.quickComments.map((q) => q.id), ['hype', 'tease', 'support', 'roast']);
  assert.equal(director.view(state).feed.quickComments.at(-1).label, '💀');
});

// --- warnings ---------------------------------------------------------------------------------------

const WARNED = [
  ['a documented tag nobody has yet', add({ roles: { a: { where: { tag: 'climber' } } }, narration: ['{a} is on the roof.'] }), /\.where\.tag: nobody in the cast has the tag "climber"/],
  ['a role nobody can ever fill', add({ roles: { a: { who: 'group:dex_crew', where: { resident: true } } }, narration: ['{a} is home.'] }), /\.roles\.a: nobody in the cast can ever fill this role/],
  ['a line table with fewer than three variants', (c) => { c.lines.owner.fine = ['go for it']; }, /^lines\.owner\.fine: has 1 variant: every table needs at least three/],
  ['a gossip line that never says the rumour', (c) => { c.lines.gossip.share[0] = 'you will not believe this'; }, /^lines\.gossip\.share: a line without \{rumor\}/],
  ['no venue of kind house', (c) => { c.venues[0].kind = 'rental'; }, /^venues: no venue of kind "house"/],
  ['a dated special outside the year', (c) => { c.calendar.dates.push({ date: '2027-01-01', tags: ['far_future'] }); }, /^calendar\.dates\[1\]\.date: is outside startDate\.\.endDate/],
  ['an offer tag no day has', (c) => { party(c).offer.tags.push('blue_moon'); }, /\.offer\.tags: no day in the calendar has the tag "blue_moon"/],
  ['a night that is never on the menu', (c) => { c.packs.push(testPack([{ id: 'tn_a', narration: ['A test.'] }], { hosted: false, venue: 'pub' })); }, /^packs\[test_night\]\.offer\.tags: is empty and no "offer" effect names this scenario/],
  ['hosted, but not at a house', (c) => { pack(c, 'pub_night').hosted = true; }, /^packs\[pub_night\]\.hosted: a hosted pack should be at a venue of kind "house"/],
  ['an unknown key on a pack', (c) => { party(c).vibe = 'loud'; }, /^packs\[house_party\]\.vibe: unknown key "vibe"/],
  ['an unknown key on a beat', add({ wieght: 3 }), /beats\[hp_new\]\.wieght: unknown key "wieght"/],
  ['an unknown key on a phase', (c) => { party(c).phases[0].minutes = 20; }, /\.phases\[pregame\]\.minutes: unknown key/],
  ['an unknown key on an offer', (c) => { party(c).offer.blurb = 'x'; }, /\.offer\.blurb: unknown key/],
  ['"you" with no player role', add({ narration: ['Somebody hands you a drink.'] }), /\.narration: says "you" but the beat has no player role/],
  ['when.slot in a night', add({ when: { slot: 'night' } }), /\.when\.slot: "slot" is for ambient beats/],
  ['when.after in a night', add({ when: { after: { kinds: ['party'] } } }), /\.when\.after: "after" is for ambient beats/],
  ['when.dayTags no day has', add({ when: { dayTags: ['blue_moon'] } }), /\.when\.dayTags: no day in the calendar has the tag "blue_moon"/],
  ['a recall nothing uses', add({ recall: { tags: ['embarrassing'] } }), /\.recall: nothing in the beat uses \{memory\}/],
  ['the event thread outside a night', (c) => { pack(c, 'amb_home').beats.push({ id: 'amb_new', roles: { a: {} }, chat: [{ thread: 'event', from: 'a', text: 'hi' }] }); }, /\.chat\[0\]\.thread: there is no event thread outside a night out/],
  ['a DM sent by someone else', add({ roles: { a: {}, b: {} }, chat: [{ thread: 'dm:a', from: 'b', text: 'hi' }] }), /\.chat\[0\]\.thread: a DM with a can only be sent by a/],
  ['a delta beyond its clamp', fx({ op: 'pair', a: 'a', b: 'b', trust: 40 }), /\.effects\[0\]\.trust: is beyond ±15 and will be clamped/],
  ['a world delta beyond its clamp', fx({ op: 'world', drama: -35 }), /\.effects\[0\]\.drama: is beyond ±20/],
  ['a trait delta beyond its clamp', fx({ op: 'char', who: 'a', trait: { petty: 9 } }), /\.effects\[0\]\.trait\.petty: is beyond ±5/],
  ['arrive for someone who is already there', fx({ op: 'arrive', who: 'a' }), /\.effects\[0\]\.who: only a role cast with who: "absent" can arrive/],
  ['a night-only effect between nights', add({ effects: [{ op: 'flag', set: 'x' }] }, 'amb_home'), /\.effects\[0\]: "flag" does nothing outside a night out/],
  ['a prop between nights', add({ roles: { a: {} }, narration: ['{a} naps.'], effects: [{ op: 'prop', who: 'a', key: 'drink', value: 'tea' }] }, 'amb_home'), /\.effects\[0\]: "prop" does nothing outside a night out/],
  ['a prop named between nights', add({ roles: { a: {} }, narration: ['{a} is still holding {a.drink}.'] }, 'amb_home'), /beats\[hp_new\]: names a prop, but props only last for the night/],
  ['a prop filter on a key nothing sets', add({ roles: { a: { where: { hasProp: 'hat' } } }, narration: ['{a} tips it.'] }), /\.where\.hasProp: no "prop" effect anywhere sets "hat"/],
  ['a pet beat with no pet', (c, cast) => { cast.house.petId = null; party(c).beats = party(c).beats.filter((b) => b.id !== 'hp_dog_pizza'); party(c).beats.push({ id: 'hp_new', tags: ['pet'], narration: ['Something furry happens.'] }); }, /\.tags: tagged "pet" but the cast has no pet/],
  ['a reaction delta beyond its bound', (c) => { c.reactions.events.spilled_drink.deltas.trust = -14; }, /spilled_drink\.deltas\.trust: is beyond ±10/],
  ['an option label naming the prop the option sets', withPlayer({ choice: choice(option({ label: 'Go as {p.costume}', effects: [{ op: 'prop', who: 'p', key: 'costume', value: 'a ghost' }] }), option({ id: 'no' })) }), /\.options\[yes\]\.label: \{p\.costume\} is set by this very option/],
  ['a reply label naming the prop the reply sets', withPlayer({ chat: [{ thread: 'dm:a', from: 'a', text: 'what are you wearing', replies: [option({ label: '{p.costume}, obviously', effects: [{ op: 'prop', who: 'p', key: 'costume', value: 'a ghost' }] })] }] }), /\.replies\[yes\]\.label: \{p\.costume\} is set by this very option/],
];

test(`the validator warns, without failing, on each of ${WARNED.length} doubtful variants`, async (t) => {
  for (const [name, edit, pattern] of WARNED) {
    await t.test(name, () => {
      const result = report(edit);
      const lines = shown(result.warnings);
      assert.ok(lines.some((line) => pattern.test(line)), `no warning matched ${pattern}\n  got:\n  ${lines.join('\n  ')}\n  errors:\n  ${shown(result.errors).join('\n  ')}`);
      assert.ok(!shown(result.errors).some((line) => pattern.test(line)), 'a warning, not an error');
    });
  }
});

test('tags: a tag someone has is fine even outside the documented list', () => {
  const result = report((c, cast) => {
    person(cast, 'ivy').tags = ['wizard'];
    add({ roles: { a: { where: { tag: 'wizard' } } }, narration: ['{a} does the card trick.'] })(c);
  });
  assert.deepEqual(result, { ok: true, errors: [], warnings: [] });
});

test('an empty offer.tags is fine for a hosted night, or one some offer effect names', () => {
  assert.equal(report().warnings.length, 0, 'diner_run is offered by the house party outro');
  const hosted = report((c) => { c.packs.push(testPack([{ id: 'tn_a', narration: ['A test.'] }])); });
  assert.deepEqual(hosted, { ok: true, errors: [], warnings: [] });
});
