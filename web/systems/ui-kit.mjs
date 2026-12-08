// Small shared helpers for the browser UI: an element builder, generated avatars, in-game time
// labels and the colour hash. Every phone app and the shell may import this; the exports below are
// stable (add, never change). Nothing here touches the server, and nothing here takes HTML: text
// always goes into the DOM as text.
//
//   import { h, avatar, avatarStack, colorFor, clockTime, timeAgo, dayLabel, personOf } from './ui-kit.mjs';
//
//   h(tag, props?, ...children)        -> HTMLElement
//       props: { class, text, style: {..} | 'css', attrs: {..}, data: {..}, on: { click: fn }, ...anyProperty }
//       children: nodes, strings/numbers (added as text), arrays, null/false (skipped)
//   text(value)                        -> Text node ('' for null/undefined)
//   hashString(str)                    -> unsigned 32-bit hash (FNV-1a), stable everywhere
//   colorFor(id)                       -> 'hsl(...)' the person's colour, the same in every screen (matches feed-art.mjs)
//   initials(name)                     -> 'KE' style initials (letters only, max 2)
//   avatar(person, { size, ring, title }) -> <span> the first initial on the person's colour; a paw for the pet.
//       person: a view cast entry or anything with { id, displayName?|name?, isPet? }. Inline styles only,
//       so it needs no stylesheet. ring: a CSS colour for a 2px outline (e.g. the panel colour in a stack).
//   avatarStack(people, { size, max, ring }) -> <span> overlapping avatars and a "+N" bubble
//   clockTime(minutes)                 -> '9:40 PM' (minutes past midnight; values past 1440 wrap)
//   timeAgo(t, now)                    -> 'now' | '12m' | '3h' | '2d' | '1w'; t = { day, minutes },
//                                         now = view.date ({ dayIndex, minutes }) or { day, minutes }
//   dayLabel(t, date)                  -> 'Today' | 'Yesterday' | 'Tuesday' | 'Aug 22'; date = view.date
//   stampLabel(t, date)                -> '9:40 PM' today, else 'Tue 9:40 PM' / 'Aug 22, 9:40 PM'
//   plural(n, one, many?)              -> '1 person', '3 people' (many defaults to one + 's')
//   moodEmoji(mood)                    -> an emoji for a director mood ('' when unknown)
//   castMap(view)                      -> Map id -> cast entry (cached per view object)
//   personOf(view, id)                 -> the cast entry, or a stand-in { id, name, displayName } for an unknown id
//   nameOf(view, id, { you })          -> displayName; with you: true the player is 'You'
//   groupLabel(view, group)            -> 'Main crew', "Dustin's crew"
//   addStyle(cssText)                  -> a new <style> in <head>; the caller removes it on destroy
//   reducedMotion()                    -> true when the user asked for less motion

const HTML_NS_PROPS = new Set(['class', 'className', 'text', 'style', 'attrs', 'data', 'on']);

export function text(value) {
  return document.createTextNode(value === null || value === undefined ? '' : String(value));
}

function appendChildren(node, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false || child === true) continue;
    if (Array.isArray(child)) appendChildren(node, child);
    else if (child instanceof Node) node.append(child);
    else node.append(text(child));
  }
}

export function h(tag, props, ...children) {
  const node = document.createElement(tag);
  if (props !== null && props !== undefined && (typeof props !== 'object' || props instanceof Node || Array.isArray(props))) {
    children.unshift(props);
    props = null;
  }
  if (props) {
    const cls = props.class ?? props.className;
    if (cls) node.className = Array.isArray(cls) ? cls.filter(Boolean).join(' ') : cls;
    if (props.text !== undefined && props.text !== null) node.textContent = String(props.text);
    if (typeof props.style === 'string') node.style.cssText = props.style;
    else if (props.style) for (const [k, v] of Object.entries(props.style)) if (v !== null && v !== undefined) {
      if (k.startsWith('--') || k.includes('-')) node.style.setProperty(k, String(v));
      else node.style[k] = v;
    }
    if (props.attrs) for (const [k, v] of Object.entries(props.attrs)) if (v !== null && v !== undefined && v !== false) node.setAttribute(k, v === true ? '' : String(v));
    if (props.data) for (const [k, v] of Object.entries(props.data)) if (v !== null && v !== undefined) node.dataset[k] = String(v);
    if (props.on) for (const [k, fn] of Object.entries(props.on)) if (typeof fn === 'function') node.addEventListener(k, fn);
    for (const [k, v] of Object.entries(props)) if (!HTML_NS_PROPS.has(k) && v !== undefined) node[k] = v;
  }
  appendChildren(node, children);
  return node;
}

export function hashString(str) {
  let x = 0x811c9dc5;
  const s = String(str ?? '');
  for (let i = 0; i < s.length; i++) {
    x ^= s.charCodeAt(i);
    x = Math.imul(x, 0x01000193);
  }
  return x >>> 0;
}

// People's colours. The same formula as personColors() in feed-art.mjs (Chat and Feed use that one),
// so a person has one colour on every screen: hue from an avalanched FNV-1a hash of the id, lightness
// nudged by a second hash so close hues still differ.
function hash32(textValue) {
  let x = hashString(textValue);
  x ^= x >>> 16;
  x = Math.imul(x, 0x85ebca6b);
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35);
  x ^= x >>> 16;
  return x >>> 0;
}

function colorsOf(id) {
  const hue = hash32(`kh-person:${id}`) % 360;
  const shade = (hash32(`kh-shade:${id}`) % 3) - 1;
  const l1 = 52 + shade * 7;
  const l2 = 36 + shade * 5;
  return {
    bg: `linear-gradient(145deg, hsl(${hue} 62% ${l1}%), hsl(${(hue + 28) % 360} 58% ${l2}%))`,
    solid: `hsl(${hue} 58% ${l1 - 6}%)`,
  };
}

export function colorFor(id) {
  return colorsOf(id).solid;
}

export function initials(name) {
  const words = String(name ?? '').replace(/\(.*?\)/g, ' ').match(/[\p{L}\p{N}]+/gu) ?? [];
  if (!words.length) return '?';
  const first = [...words[0]][0] ?? '';
  const second = words.length > 1 ? [...words[words.length - 1]][0] ?? '' : [...words[0]][1] ?? '';
  return (first + second).toUpperCase();
}

const PAW = '\u{1F43E}';

export const PORTRAIT_IDS = new Set([
  'sara', 'kelsey', 'taran', 'izzy', 'mikey', 'lianna',
  'melanie', 'dustin', 'roddy', 'johannes', 'jason', 'chance', 'trevor', 'somaya',
  'lisa', 'julia', 'caroline', 'camille', 'celeste', 'ryan', 'adriana', 'leah', 'grizzly',
  'rachel_main', 'joey', 'amanda', 'alysia', 'brittany', 'jacqueline', 'sean',
  'michelle', 'jose', 'kathleen', 'kevin', 'sharon', 'rachel_dustin', 'timmy', 'gabe',
]);

export function portraitUrl(id) {
  return PORTRAIT_IDS.has(id) ? `/portraits/${id}.jpg` : null;
}

// One initial (as Chat and Feed draw them); the pet is a paw on warm brown, upgraded with DSLR portrait when available.
export function avatar(person, { size = 36, ring = null, title = true } = {}) {
  const p = person ?? {};
  const id = p.id ?? '?';
  const name = p.displayName ?? p.name ?? String(id);
  const letter = ([...String(p.name ?? name).trim()][0] ?? '?').toLocaleUpperCase();
  const inset = 'inset 0 0 0 1px rgba(255,255,255,0.12)';
  const url = portraitUrl(id);
  return h('span', {
    attrs: { role: 'img', 'aria-label': name, title: title ? name : null },
    data: { person: id },
    style: {
      position: 'relative', display: 'inline-grid', placeItems: 'center', flex: '0 0 auto', boxSizing: 'border-box',
      width: `${size}px`, height: `${size}px`, borderRadius: '50%', userSelect: 'none', lineHeight: '1', overflow: 'hidden',
      background: p.isPet ? 'linear-gradient(145deg, #3b2f22, #1f1a14)' : colorsOf(id).bg,
      color: '#fff', fontFamily: 'system-ui, sans-serif', fontWeight: '700', textShadow: '0 1px 2px rgba(0,0,0,0.3)',
      fontSize: `${Math.max(9, Math.round(size * (p.isPet ? 0.5 : 0.44)))}px`,
      boxShadow: ring ? `0 0 0 2px ${ring}, ${inset}` : inset,
    },
  },
  p.isPet ? PAW : letter,
  url ? h('img', {
    class: 'kh-av-img',
    src: url,
    attrs: { alt: '', loading: 'lazy', decoding: 'async', draggable: 'false' },
    on: { error: (e) => e.currentTarget.remove() },
  }) : null);
}

export function avatarStack(people, { size = 24, max = 5, ring = 'var(--kh-panel, #141826)' } = {}) {
  const list = (people ?? []).filter(Boolean);
  const shown = list.slice(0, max);
  const rest = list.length - shown.length;
  const overlap = Math.round(size * 0.3);
  const names = list.map((p) => p.displayName ?? p.name ?? p.id).join(', ');
  const node = h('span', { attrs: { role: 'group', 'aria-label': names, title: names }, style: { display: 'inline-flex', alignItems: 'center', paddingLeft: `${overlap}px` } });
  for (const p of shown) {
    const a = avatar(p, { size, ring, title: false });
    a.style.marginLeft = `${-overlap}px`;
    node.append(a);
  }
  if (rest > 0) {
    node.append(h('span', {
      style: {
        display: 'inline-grid', placeItems: 'center', marginLeft: `${-overlap}px`, minWidth: `${size}px`, height: `${size}px`, padding: '0 5px',
        boxSizing: 'border-box', borderRadius: `${size}px`, background: 'var(--kh-panel-2, #1b2033)', color: 'var(--kh-text, #e9ecf5)',
        fontFamily: 'system-ui, sans-serif', fontSize: `${Math.max(9, Math.round(size * 0.42))}px`, fontWeight: '700', boxShadow: `0 0 0 2px ${ring}`,
      },
    }, `+${rest}`));
  }
  return node;
}

export function clockTime(minutes) {
  const m = ((Math.round(Number(minutes) || 0) % 1440) + 1440) % 1440;
  const h24 = Math.floor(m / 60);
  const mm = String(m % 60).padStart(2, '0');
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${mm} ${h24 < 12 ? 'AM' : 'PM'}`;
}

const dayOf = (t) => Number(t?.day ?? t?.dayIndex ?? 0);
const absMinutes = (t) => dayOf(t) * 1440 + Number(t?.minutes ?? 0);

export function timeAgo(t, now) {
  const diff = absMinutes(now) - absMinutes(t);
  if (!(diff >= 1)) return 'now';
  if (diff < 60) return `${Math.floor(diff)}m`;
  if (diff < 1440) return `${Math.floor(diff / 60)}h`;
  if (diff < 10080) return `${Math.floor(diff / 1440)}d`;
  return `${Math.floor(diff / 10080)}w`;
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// The calendar day a stamp falls on: minutes past 1440 belong to the next morning.
const calendarDay = (t) => dayOf(t) + Math.floor(Number(t?.minutes ?? 0) / 1440);

function dateOfDay(day, date) {
  const base = Date.parse(`${date?.iso ?? '2025-08-18'}T12:00:00Z`);
  return new Date(base + (day - calendarDay({ day: date?.dayIndex ?? 0, minutes: date?.minutes ?? 0 })) * 86400000);
}

export function dayLabel(t, date) {
  const d = calendarDay(t);
  const today = calendarDay({ day: date?.dayIndex ?? 0, minutes: date?.minutes ?? 0 });
  if (d === today) return 'Today';
  if (d === today - 1) return 'Yesterday';
  const when = dateOfDay(d, date);
  if (Number.isNaN(when.getTime())) return '';
  if (d < today && d > today - 7) return WEEKDAYS[when.getUTCDay()];
  return `${MONTHS[when.getUTCMonth()]} ${when.getUTCDate()}`;
}

export function stampLabel(t, date) {
  const time = clockTime(t?.minutes ?? 0);
  const day = dayLabel(t, date);
  if (day === 'Today') return time;
  if (day === 'Yesterday') return `Yesterday ${time}`;
  if (WEEKDAYS.includes(day)) return `${day.slice(0, 3)} ${time}`;
  return day ? `${day}, ${time}` : time;
}

export function plural(n, one, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

const MOOD_EMOJI = {
  chill: '\u{1F60C}', happy: '\u{1F604}', hyped: '\u{1F525}', flirty: '\u{1F60F}', proud: '\u{1F60E}', amused: '\u{1F602}',
  anxious: '\u{1F62C}', annoyed: '\u{1F612}', salty: '\u{1F9C2}', sad: '\u{1F622}', wasted: '\u{1F974}', tired: '\u{1F971}',
};
export function moodEmoji(mood) {
  return MOOD_EMOJI[mood] ?? '';
}

const castCache = new WeakMap();
export function castMap(view) {
  if (!view || typeof view !== 'object') return new Map();
  let map = castCache.get(view);
  if (!map) {
    map = new Map((view.cast ?? []).map((c) => [c.id, c]));
    castCache.set(view, map);
  }
  return map;
}

export function personOf(view, id) {
  const found = castMap(view).get(id);
  if (found) return found;
  const name = String(id ?? 'Someone');
  return { id: String(id ?? '?'), name, displayName: name, group: null, isResident: false, isPet: false, rel: null };
}

export function nameOf(view, id, { you = false } = {}) {
  if (you && view?.player?.id === id) return 'You';
  return personOf(view, id).displayName ?? personOf(view, id).name;
}

export function groupLabel(view, group) {
  const g = String(group ?? '');
  const m = /^(.+)_crew$/.exec(g);
  if (m && m[1] !== 'main') {
    const lead = castMap(view).get(m[1]);
    if (lead) return `${lead.displayName}'s crew`;
  }
  const words = g.replace(/_/g, ' ').trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : 'Everyone';
}

export function addStyle(cssText) {
  const style = document.createElement('style');
  style.textContent = String(cssText ?? '');
  document.head.append(style);
  return style;
}

export function reducedMotion() {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}
