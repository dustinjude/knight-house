// Real calendar dates, so weekdays come out right. Date.UTC is pure arithmetic: no clock is read.
import { WEEKDAYS } from './constants.mjs';
import { unique } from './util.mjs';

const DAY_MS = 86400000;
const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;
const WEEKDAY_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const WEEKDAY_LONG = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// Days since 1970-01-01, or null when the string is not a real date.
export function epochDay(iso) {
  const m = ISO.exec(String(iso));
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) return null;
  return date.getTime() / DAY_MS;
}

export const isoOf = (epoch) => new Date(epoch * DAY_MS).toISOString().slice(0, 10);

// 0 = Monday. 1970-01-01 was a Thursday.
export const weekdayIndex = (epoch) => (((epoch + 3) % 7) + 7) % 7;

export function compileCalendar(calendar) {
  const tagged = (entry) => ({ tags: entry.tags ?? [], label: entry.label ?? null });
  return {
    start: epochDay(calendar.startDate),
    end: epochDay(calendar.endDate),
    weekly: (calendar.weekly ?? []).map((w) => ({ weekday: WEEKDAYS.indexOf(w.weekday), tags: w.tags ?? [] })),
    dates: (calendar.dates ?? []).map((d) => ({ at: epochDay(d.date), ...tagged(d) })),
    ranges: (calendar.ranges ?? []).map((r) => ({ from: epochDay(r.from), to: epochDay(r.to), ...tagged(r) })),
  };
}

// Everything about one day. A label is what makes a day special; a range without one is just a tag.
export function dayInfo(eng, day) {
  const cached = eng.dayCache.get(day);
  if (cached) return cached;
  const cal = eng.index.calendar;
  const epoch = cal.start + day;
  const weekday = weekdayIndex(epoch);
  const date = new Date(epoch * DAY_MS);
  const dated = [...cal.dates.filter((d) => d.at === epoch), ...cal.ranges.filter((r) => epoch >= r.from && epoch <= r.to)];
  const specials = dated.filter((s) => s.label);
  const weeklyTags = cal.weekly.filter((w) => w.weekday === weekday).flatMap((w) => w.tags);
  const info = {
    dayIndex: day,
    iso: isoOf(epoch),
    weekdayKey: WEEKDAYS[weekday],
    weekday: WEEKDAY_LONG[weekday],
    label: `${WEEKDAY_SHORT[weekday]}, ${MONTH_SHORT[date.getUTCMonth()]} ${date.getUTCDate()}`,
    tags: unique([...weeklyTags, ...dated.flatMap((s) => s.tags), 'any']),
    specials,
    special: specials[0]?.label ?? null,
  };
  eng.dayCache.set(day, info);
  return info;
}

export function dayIndexOf(eng, iso) {
  const epoch = epochDay(iso);
  return epoch === null ? null : epoch - eng.index.calendar.start;
}

// 1500 is 1:00 AM: a night out runs past midnight on the same game day.
export function timeLabel(minutes) {
  const m = ((Math.floor(minutes) % 1440) + 1440) % 1440;
  const hour = Math.floor(m / 60);
  const suffix = hour < 12 ? 'AM' : 'PM';
  return `${hour % 12 || 12}:${String(m % 60).padStart(2, '0')} ${suffix}`;
}

export function slotOf(minutes) {
  if (minutes >= 1260) return 'night';
  if (minutes >= 1080) return 'evening';
  if (minutes >= 840) return 'afternoon';
  return 'morning';
}

// The view model's `date` block.
export function dateInfo(run) {
  const { clock } = run.state;
  const info = dayInfo(run.eng, clock.day);
  return {
    iso: info.iso, weekday: info.weekday, label: info.label,
    minutes: clock.minutes, time: timeLabel(clock.minutes), slot: slotOf(clock.minutes),
    dayIndex: clock.day, tags: info.tags, special: info.special,
  };
}

// What `{date}` renders for a day: "Halloween" when it has a name, else "Friday".
export function dateWord(eng, day) {
  const info = dayInfo(eng, day);
  return info.special ?? info.weekday;
}

export const todayTags = (run) => dayInfo(run.eng, run.state.clock.day).tags;
