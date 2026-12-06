import test from 'node:test';
import assert from 'node:assert/strict';
import {
  dayInfo, dayIndexOf, dateInfo, dateWord, timeLabel, slotOf, todayTags, epochDay, isoOf, touchPair, baselinePair, readPair, DirectorError,
} from '../director-core.mjs';
import { makeDirector, inRun, ofType, clone } from './fixtures.mjs';

const director = makeDirector();
const { engine } = director;
const fresh = (seed = 4, playerId = 'remy') => director.newGame({ playerId, seed });
const code = (expected) => (error) => error instanceof DirectorError && error.code === expected;
const day = (iso) => dayInfo(engine, dayIndexOf(engine, iso));

// --- dates ------------------------------------------------------------------------------------------

test('a day\'s tags are the union of its weekly, dated and range tags, plus "any"', () => {
  assert.deepEqual(day('2025-08-18').tags, ['welcome_week', 'fall_term', 'any'], 'the first Monday');
  assert.deepEqual(day('2025-08-21').tags, ['bar_night', 'welcome_week', 'fall_term', 'any'], 'a Thursday in welcome week');
  assert.deepEqual(day('2025-10-31').tags, ['house_party_night', 'halloween', 'fall_term', 'any']);
  assert.deepEqual(day('2025-12-10').tags, ['any'], 'a Wednesday after the term');
  assert.deepEqual(day('2026-06-06').tags, ['house_party_night', 'any'], 'past endDate the week still turns');
});

test('dates are real calendar dates, so weekdays and labels come out right', () => {
  assert.deepEqual(
    { ...day('2025-10-31'), tags: null, specials: null },
    { dayIndex: 74, iso: '2025-10-31', weekdayKey: 'fri', weekday: 'Friday', label: 'Fri, Oct 31', tags: null, specials: null, special: 'Halloween' },
  );
  assert.deepEqual([day('2026-01-01').weekday, day('2026-01-01').label], ['Thursday', 'Thu, Jan 1']);
  assert.deepEqual([day('2026-03-01').weekday, day('2026-02-28').weekday], ['Sunday', 'Saturday'], 'February 2026 has 28 days');
  assert.equal(day('2025-08-18').special, 'Welcome Week', 'a labelled range is special');
  assert.equal(day('2025-09-01').special, null, 'a range without a label is only a tag');
  assert.equal(dayIndexOf(engine, '2025-08-18'), 0);
  assert.equal(dayIndexOf(engine, '2025-08-17'), -1);
});

test('epochDay and isoOf: only real dates', () => {
  assert.equal(epochDay('1970-01-01'), 0);
  assert.equal(isoOf(epochDay('2026-02-28') + 1), '2026-03-01');
  assert.equal(isoOf(epochDay('2028-02-28') + 1), '2028-02-29', 'a leap year');
  for (const bad of ['2025-02-30', '2025-13-01', 'tomorrow', '2025-8-1', '', null, undefined, 20250818]) assert.equal(epochDay(bad), null, String(bad));
});

test('timeLabel and slotOf: a 12-hour clock that runs past midnight', () => {
  const labels = [[0, '12:00 AM'], [600, '10:00 AM'], [720, '12:00 PM'], [780, '1:00 PM'], [1260, '9:00 PM'], [1439, '11:59 PM'], [1440, '12:00 AM'], [1500, '1:00 AM'], [1625, '3:05 AM']];
  for (const [minutes, label] of labels) assert.equal(timeLabel(minutes), label);
  assert.deepEqual([600, 839, 840, 1079, 1080, 1259, 1260, 1500].map(slotOf), ['morning', 'morning', 'afternoon', 'afternoon', 'evening', 'evening', 'night', 'night']);
});

test('dateInfo is the view model\'s date block; dateWord is what {date} says', () => {
  const state = fresh();
  director.jumpTo(state, '2025-10-31');
  director.passTime(state);
  const info = inRun(director, state, (run) => dateInfo(run)).result;
  assert.deepEqual(info, {
    iso: '2025-10-31', weekday: 'Friday', label: 'Fri, Oct 31', minutes: 840, time: '2:00 PM', slot: 'afternoon',
    dayIndex: 74, tags: ['house_party_night', 'halloween', 'fall_term', 'any'], special: 'Halloween',
  });
  assert.deepEqual(inRun(director, state, (run) => todayTags(run)).result, info.tags);
  assert.equal(dateWord(engine, 74), 'Halloween');
  assert.equal(dateWord(engine, 75), 'Saturday');
});

// --- passTime ---------------------------------------------------------------------------------------

test('passTime: morning, afternoon, evening, night, then the next morning', () => {
  const state = fresh();
  const seen = [];
  for (let i = 0; i < 9; i++) {
    director.passTime(state);
    seen.push([state.clock.day, state.clock.minutes]);
  }
  assert.deepEqual(seen, [[0, 840], [0, 1080], [0, 1260], [1, 600], [1, 840], [1, 1080], [1, 1260], [2, 600], [2, 840]]);
});

test('passTime: plays up to three different ambient beats, and only one while few are rested', () => {
  // The fixtures have a handful of ambient beats, under the low-water mark: a slot draws one of them.
  for (let seed = 1; seed <= 30; seed++) {
    const state = fresh(seed);
    const before = state.log.length;
    director.passTime(state);
    const beats = state.log.slice(before).filter((entry) => entry.kind === 'beat');
    assert.equal(beats.length, 1, `got ${beats.length}`);
    assert.equal(Object.keys(state.cooldowns).length, beats.length, 'each rests at least until tomorrow');
  }
  // With plenty rested, the count runs from one to three.
  const filler = Array.from({ length: 24 }, (_, i) => ({ id: `amb_filler_${i}`, narration: [`Quiet hour number ${i}.`] }));
  const busy = makeDirector({ packs: [{ id: 'amb_filler', kind: 'ambient', beats: filler }] });
  const counts = new Set();
  for (let seed = 1; seed <= 30; seed++) {
    const state = busy.newGame({ playerId: 'remy', seed });
    const before = state.log.length;
    busy.passTime(state);
    const beats = state.log.slice(before).filter((entry) => entry.kind === 'beat');
    assert.ok(beats.length >= 1 && beats.length <= 3, `got ${beats.length}`);
    counts.add(beats.length);
  }
  assert.deepEqual([...counts].sort(), [1, 2, 3], 'the count varies');
});

test('passTime: an ambient beat plays at most once a day, and only in its slots', () => {
  const state = fresh(9);
  const perDay = {};
  for (let i = 0; i < 40; i++) {
    const out = director.passTime(state);
    for (const chat of ofType(out, 'chat')) {
      const which = /left the pan/i.test(chat.message.text) ? 'dishes' : /doing tonight/i.test(chat.message.text) ? 'plans' : null;
      if (!which) continue;
      const key = `${which}:${state.clock.day}`;
      perDay[key] = (perDay[key] ?? 0) + 1;
      if (which === 'dishes') assert.ok(['morning', 'afternoon'].includes(slotOf(state.clock.minutes)));
    }
    for (const text of ofType(out, 'narration')) if (/around the block/.test(text.text)) assert.equal(slotOf(state.clock.minutes), 'evening');
  }
  assert.ok(Object.keys(perDay).length > 5);
  assert.ok(Object.values(perDay).every((n) => n === 1));
});

test('passTime: the wrap to morning runs the daily drift, and a world output closes the call', () => {
  const state = fresh();
  Object.assign(state.world, { houseHeat: 50, drama: 40 });
  for (let i = 0; i < 3; i++) director.passTime(state);
  assert.equal(state.world.houseHeat, 50, 'nothing cools during the day');
  Object.assign(state.chars.theo, { drunk: 70, energy: 20, mood: 'hyped' });
  const out = director.passTime(state);
  assert.equal(state.world.houseHeat, 42);
  assert.ok(state.world.drama <= 35, 'drama cooled 5 (rumours aside)');
  assert.deepEqual([state.chars.theo.drunk, state.chars.theo.energy, state.chars.theo.mood], [0, 80, 'tired']);
  assert.equal(ofType(out, 'world').length, 1);
  assert.equal(out.at(-1).type, 'world');
  assert.equal(out.at(-1).deltas.houseHeat, -8);
  assert.deepEqual(state.log.find((entry) => entry.kind === 'day'), { day: 1, minutes: 600, kind: 'day', text: 'Tue, Aug 19' });
});

test('passTime: the slot hook runs once a slot (where pending RSVPs arrive)', () => {
  const hooked = makeDirector();
  const calls = [];
  hooked.engine.hooks.slot = (run) => calls.push([run.state.clock.day, run.state.clock.minutes]);
  const state = hooked.newGame({ playerId: 'remy', seed: 1 });
  hooked.passTime(state);
  hooked.nextDay(state);
  assert.deepEqual(calls, [[0, 840], [0, 1080], [0, 1260], [1, 600]]);
});

// --- nextDay ----------------------------------------------------------------------------------------

test('nextDay: passTime until the next morning', () => {
  const state = fresh();
  const twin = clone(state);
  const out = director.nextDay(state);
  assert.deepEqual(state.clock, { day: 1, minutes: 600 });
  const slots = [director.passTime(twin), director.passTime(twin), director.passTime(twin), director.passTime(twin)];
  assert.deepEqual(twin, state, 'exactly four slots from a morning');
  assert.deepEqual(out.filter((o) => o.type !== 'world'), slots.flat().filter((o) => o.type !== 'world'));
  assert.ok(ofType(out, 'world').length <= 1);
  director.passTime(state);
  director.passTime(state);
  director.nextDay(state);
  assert.deepEqual(state.clock, { day: 2, minutes: 600 }, 'from the evening it is two slots');
});

// --- jumpTo -----------------------------------------------------------------------------------------

test('jumpTo: that morning, with the daily drift for every day skipped and nothing else', () => {
  const state = fresh();
  Object.assign(state.world, { houseHeat: 50, drama: 40, mess: 30 });
  state.chars.juno.traits.chill = 30;
  inRun(director, state, (run) => { touchPair(run, 'theo', 'ivy').tension = 50; });
  director.passTime(state);
  const rng = state.rng;
  const threads = JSON.stringify(state.threads);
  const out = director.jumpTo(state, '2025-08-21');
  assert.deepEqual(state.clock, { day: 3, minutes: 600 });
  assert.equal(state.rng, rng, 'no draw');
  assert.deepEqual(out.map((o) => o.type), ['world'], 'no beats, no chat');
  assert.equal(state.world.houseHeat, 50 - 3 * 8);
  assert.ok(state.world.drama <= 40 - 3 * 5);
  assert.ok(state.world.mess <= 30 - 3 * 5, 'someone uptight lives here');
  const pair = inRun(director, state, (run) => ({ now: readPair(run, 'theo', 'ivy').tension, base: baselinePair(run.eng, state.seed, 'theo', 'ivy').tension })).result;
  assert.equal(pair.now, Math.max(pair.base, 50 - 9), 'three days of tension -3');
  assert.equal(JSON.stringify(state.threads), threads, 'nobody texted');
});

test('jumpTo: today is allowed (back to this morning), the past and nonsense are not', () => {
  const state = fresh();
  director.jumpTo(state, '2025-09-10');
  director.passTime(state);
  const world = { ...state.world };
  assert.deepEqual(director.jumpTo(state, '2025-09-10'), []);
  assert.deepEqual(state.clock, { day: 23, minutes: 600 });
  assert.deepEqual(state.world, world, 'no day passed, no drift');
  assert.throws(() => director.jumpTo(state, '2025-09-09'), code('bad_date'));
  assert.throws(() => director.jumpTo(state, 'next friday'), code('bad_date'));
  assert.throws(() => director.jumpTo(state, '2025-02-30'), code('bad_date'));
  assert.deepEqual(state.clock, { day: 23, minutes: 600 });
});

test('jumpTo: a long jump lets cooldowns run out and keeps the save plain', () => {
  const state = fresh();
  director.passTime(state);
  assert.ok(Object.keys(state.cooldowns).length > 0);
  director.jumpTo(state, '2026-01-15');
  assert.deepEqual(state.cooldowns, {});
  assert.deepEqual(clone(state), state);
  assert.equal(inRun(director, state, (run) => dateInfo(run)).result.label, 'Thu, Jan 15');
});

test('a week of days: drift pulls trust one step a day back toward where it started', () => {
  const state = fresh();
  const base = inRun(director, state, (run) => baselinePair(run.eng, state.seed, 'theo', 'ivy').trust).result;
  inRun(director, state, (run) => { touchPair(run, 'theo', 'ivy').trust = base + 10; });
  director.jumpTo(state, '2025-08-22');
  assert.equal(inRun(director, state, (run) => readPair(run, 'theo', 'ivy').trust).result, base + 6);
  director.jumpTo(state, '2025-09-22');
  assert.equal(inRun(director, state, (run) => readPair(run, 'theo', 'ivy').trust).result, base);
});
