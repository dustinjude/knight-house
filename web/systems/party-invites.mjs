// The Invites app on the phone: plan a party at the house, then watch it come together.
//
// Three screens, picked from the view:
//   Plan    (no party yet, or the owner said no and you are trying again): a four-step editor over one
//           draft plan: Night (which party, which day), Guests (the cast by group, with search,
//           select-all and suggestions that explain themselves), Setup (openness, extras, supplies, the
//           neighbors) and Forecast. Every change asks the server for a forecast (client.party.preview,
//           debounced; only the newest answer is ever shown). The dock under the steps shows the
//           headcount, vibe, drama risk and heat risk as they move. Send is the last step's one button.
//   Status  (a plan is out): the owner's answer with its text, RSVPs filling in with each person's own
//           line from the plan chat, counts, the live forecast, the plan chat, cancel (confirmed) and,
//           on the day, Start the party. A refused plan can be changed and asked again, or dropped.
//   Live    (the planned party is running): who came; the night panel has the rest.
//
// badge(view): RSVPs that came in since the app was last open, remembered per player in localStorage.
// ctx.params: { tab: 'night' | 'guests' | 'setup' | 'forecast' } opens the plan on that step.
//
// The view model does not say who owns the house or who bridges the two groups, so the app learns
// them from what the server does say (the owner's DM answer, the forecast's notes, a plan sent with no
// approval) and remembers them. Until then it falls back on neutral words.

import { h, avatar, avatarStack, groupLabel, personOf, castMap, plural, addStyle, reducedMotion, clockTime } from './ui-kit.mjs';

const OPENNESS = [
  { id: 'invite_only', icon: '\u{1F512}', label: 'Invite only', hint: 'Just the list. The quiet option.' },
  { id: 'plus_ones', icon: '\u{2795}', label: 'Plus-ones', hint: 'Guests can bring someone. A few extra faces.' },
  { id: 'posted', icon: '\u{1F4E3}', label: 'Posted', hint: 'Up on the feed. Expect strangers and noise.' },
];
const EXTRAS = [
  { id: 'beer_pong', icon: '\u{1F3D3}', label: 'Beer pong', where: 'in the garage', hint: 'More vibe, a game to play' },
  { id: 'dj', icon: '\u{1F3A7}', label: 'DJ', where: 'on the aux', hint: 'Big vibe, big noise' },
  { id: 'pool', icon: '\u{1F3CA}', label: 'Pool', where: 'deck open', hint: 'Vibe up, mess up' },
  { id: 'firepit', icon: '\u{1F525}', label: 'Firepit', where: 'out back', hint: 'Warm, a little smoky' },
  { id: 'movie_room', icon: '\u{1F3AC}', label: 'Movie room', where: 'for a breather', hint: 'Takes the edge off drama' },
];
const SUPPLIES = [
  { id: 'byob', icon: '\u{1F37A}', label: 'BYOB', hint: 'Everyone brings their own. Messier.' },
  { id: 'chip_in', icon: '\u{1F4B8}', label: 'Chip in', hint: 'Everyone throws in. A few will grumble.' },
  { id: 'host_covers', icon: '\u{1F381}', label: 'On you', hint: 'You cover it. Free drinks pull people in.' },
];
const STEPS = [
  { id: 'night', label: 'Night' },
  { id: 'guests', label: 'Guests' },
  { id: 'setup', label: 'Setup' },
  { id: 'forecast', label: 'Forecast' },
];
const ANSWER = {
  yes: { word: 'Going', tone: 'good', guess: 'Likely' },
  maybe: { word: 'Maybe', tone: 'warn', guess: 'Maybe' },
  no: { word: "Can't", tone: 'bad', guess: 'Unlikely' },
};
const REASON = {
  partner: 'Coming for their partner',
  family: 'Family is going',
  friend: 'A close friend is going',
  special: 'Not missing this one',
  beef: 'Beef with someone on the list',
  exes: 'An ex is on the list',
  otherGroup: "Their crew isn't going",
  busy: 'Busy that night',
};
const CONFLICT_ICON = { beef: '\u{1F94A}', exes: '\u{1F494}', cross_group: '\u{1F9CA}', namesakes: '\u{1F3F7}\u{FE0F}' };
const OPEN_FLAGS = ['invite_only', 'plus_ones', 'posted'];
const DATE_STRIP_DAYS = 21;
const PREVIEW_DEBOUNCE_MS = 220;
const VIEW_PREVIEW_DEBOUNCE_MS = 450;
const STORE = { seen: 'kh-invites-seen:', draft: 'kh-invites-draft:', roles: 'kh-invites-roles' };

// ---- what the app remembers ---------------------------------------------------------------------

const memory = { open: 0, roles: null, drafts: new Map(), probed: new Set() };

function storeGet(key) {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null');
  } catch {
    return null;
  }
}

function storeSet(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* private mode: remembered for this page only */
  }
}

function roles() {
  if (!memory.roles) {
    const saved = storeGet(STORE.roles);
    memory.roles = { ownerId: typeof saved?.ownerId === 'string' ? saved.ownerId : null, bridgeId: typeof saved?.bridgeId === 'string' ? saved.bridgeId : null };
  }
  return memory.roles;
}

function setRole(key, id) {
  const r = roles();
  if (!id || r[key] === id) return false;
  r[key] = id;
  storeSet(STORE.roles, r);
  return true;
}

const partyKey = (party) => `${party.id}|${party.plan?.date}|${party.plan?.scenarioId}`;

function seenRsvps(view) {
  const saved = storeGet(`${STORE.seen}${view?.player?.id ?? 'nobody'}`);
  if (!view?.party || !saved || saved.key !== partyKey(view.party) || !Array.isArray(saved.ids)) return new Set();
  return new Set(saved.ids);
}

function markSeen(view) {
  if (!view?.party) return;
  const key = `${STORE.seen}${view.player?.id ?? 'nobody'}`;
  const ids = view.party.rsvps.map((r) => r.id);
  const saved = storeGet(key);
  if (saved?.key === partyKey(view.party) && Array.isArray(saved.ids) && saved.ids.length === ids.length && ids.every((id) => saved.ids.includes(id))) return;
  storeSet(key, { key: partyKey(view.party), ids });
}

// ---- small helpers ------------------------------------------------------------------------------

const DAY_MS = 86400000;
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const isoTime = (iso) => Date.parse(`${iso}T12:00:00Z`);
const validIso = (iso) => typeof iso === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(iso) && Number.isFinite(isoTime(iso));
const addDays = (iso, n) => new Date(isoTime(iso) + n * DAY_MS).toISOString().slice(0, 10);
const daysBetween = (from, to) => Math.round((isoTime(to) - isoTime(from)) / DAY_MS);
const weekdayOf = (iso) => WEEKDAYS[new Date(isoTime(iso)).getUTCDay()];
const monthDay = (iso) => {
  const d = new Date(isoTime(iso));
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
};

function whenWords(iso, today) {
  if (!validIso(iso) || !validIso(today)) return '';
  const n = daysBetween(today, iso);
  if (n === 0) return 'Tonight';
  if (n === 1) return 'Tomorrow';
  if (n > 1 && n < 7) return weekdayOf(iso);
  if (n < 0) return `${weekdayOf(iso).slice(0, 3)}, ${monthDay(iso)}`;
  return `${weekdayOf(iso).slice(0, 3)}, ${monthDay(iso)}`;
}

function countdown(iso, today) {
  const n = daysBetween(today, iso);
  if (n === 0) return 'Tonight';
  if (n === 1) return 'Tomorrow';
  if (n > 1) return `In ${n} days`;
  return 'Gone by';
}

const cap = (s) => {
  const t = String(s ?? '');
  return t.charAt(0).toUpperCase() + t.slice(1);
};

const clamp100 = (n) => Math.max(0, Math.min(100, Math.round(Number(n) || 0)));

function cssEscape(s) {
  return typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(s) : String(s).replace(/["\\]/g, '\\$&');
}

// Restores focus to the element with the same data-key after a re-render inside `container`.
function keepFocus(container, render) {
  const active = document.activeElement;
  const key = active && container.contains(active) ? active.dataset?.key : null;
  render();
  if (key && !container.contains(active)) container.querySelector(`[data-key="${cssEscape(key)}"]`)?.focus({ preventScroll: true });
}

// replaceChildren() without the nulls (it would write "null" as text).
function fill(el, ...kids) {
  el.replaceChildren(...kids.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false && k !== ''));
}

// ---- reading the view ---------------------------------------------------------------------------

const guestsOf = (view) => (view?.cast ?? []).filter((c) => !c.isPlayer && !c.isPet);
const petOf = (view) => (view?.cast ?? []).find((c) => c.isPet) ?? null;
const nameOf = (view, id) => personOf(view, id).displayName ?? personOf(view, id).name;

// The group the residents belong to: the house's own crew.
function homeGroupOf(view) {
  const counts = new Map();
  for (const c of view?.cast ?? []) if (c.isResident && !c.isPet) counts.set(c.group, (counts.get(c.group) ?? 0) + 1);
  let best = view?.cast?.find((c) => c.isPlayer)?.group ?? null;
  let most = 0;
  for (const [g, n] of counts) if (n > most) [best, most] = [g, n];
  return best;
}

// The person who brings the other crew: learned from the forecast's notes, else the person a crew is
// named after ("dustin_crew"), when they are in another group.
function bridgeOf(view) {
  const map = castMap(view);
  const known = roles().bridgeId;
  if (known && map.has(known)) return known;
  for (const g of new Set((view?.cast ?? []).map((c) => c.group))) {
    const m = /^(.+)_crew$/.exec(String(g ?? ''));
    if (!m) continue;
    const lead = map.get(m[1]);
    if (lead && lead.group !== g) return lead.id;
  }
  return null;
}

function ownerOf(view) {
  const id = roles().ownerId;
  return id && castMap(view).has(id) ? id : null;
}

// A first name in an engine sentence back to an id (the resident wins a tie, which is the owner's case).
function idFromName(view, name, prefer = () => false) {
  const matches = (view?.cast ?? []).filter((c) => c.name === name || c.displayName === name);
  if (matches.length <= 1) return matches[0]?.id ?? null;
  return (matches.find(prefer) ?? matches[0]).id;
}

function learnFromForecast(view, forecast) {
  for (const note of forecast?.notes ?? []) {
    const owner = /^(.+?) (?:is going to say no|will allow it)\b/.exec(note);
    if (owner) setRole('ownerId', idFromName(view, owner[1], (c) => c.isResident));
    const bridge = /^Without (.+?) the other crew\b/.exec(note);
    if (bridge) setRole('bridgeId', idFromName(view, bridge[1], (c) => c.group === homeGroupOf(view)));
  }
}

function learnFromParty(view) {
  const p = view?.party;
  if (!p) return;
  if (p.approval?.text) {
    for (const t of view.threads ?? []) {
      if (t.kind !== 'dm') continue;
      const m = (t.messages ?? []).find((msg) => msg.from !== view.player.id && msg.text === p.approval.text);
      if (m) {
        setRole('ownerId', m.from);
        return;
      }
    }
  } else if (p.approval === null && p.status === 'planned') {
    setRole('ownerId', view.player.id); // nobody was asked: the player owns the house
  }
}

// Couples the player knows about, by person.
function couplesBy(view) {
  const by = new Map();
  for (const c of view?.couples ?? []) {
    for (const [x, y] of [[c.a, c.b], [c.b, c.a]]) {
      if (!by.has(x)) by.set(x, []);
      by.get(x).push({ other: y, status: c.status });
    }
  }
  return by;
}

function standing(rel) {
  if (!rel) return { word: 'New face', tone: 'dim', trust: 0 };
  const t = rel.trust ?? 0;
  if (rel.status === 'beef') return { word: 'Beef with you', tone: 'bad', trust: t };
  if (rel.status === 'exes') return { word: 'Your ex', tone: 'warn', trust: t };
  if (rel.status === 'dating') return { word: 'Your partner', tone: 'pink', trust: t };
  if (rel.status === 'talking') return { word: 'Talking', tone: 'pink', trust: t };
  if ((rel.tension ?? 0) >= 45) return { word: 'Tense', tone: 'bad', trust: t };
  const word = t >= 80 ? 'Ride or die' : t >= 68 ? 'Close' : t >= 55 ? 'Good friends' : t >= 42 ? 'Friendly' : t >= 30 ? 'Distant' : 'Cold';
  const tone = t >= 68 ? 'good' : t >= 42 ? 'dim' : 'warn';
  return { word: rel.status === 'crush' ? `${word} \u00b7 a spark` : word, tone, trust: t };
}

// ---- the stylesheet -----------------------------------------------------------------------------

const STYLES = `
.kh-invites { --ki-bg: var(--kh-bg, #0b0d14); --ki-panel: var(--kh-panel, #141826); --ki-panel-2: var(--kh-panel-2, #1b2033); --ki-line: var(--kh-line, #262d45);
  --ki-text: var(--kh-text, #e9ecf5); --ki-dim: var(--kh-dim, #8b93ab); --ki-accent: var(--kh-amber, #ffb347); --ki-teal: var(--kh-teal, #2de2e6);
  --ki-pink: var(--kh-pink, #ff3d9a); --ki-good: var(--kh-good, #5be38b); --ki-bad: var(--kh-bad, #ff5d5d); --ki-warn: var(--kh-amber, #ffb347);
  position: absolute; inset: 0; display: flex; flex-direction: column; overflow: hidden; background: var(--ki-bg); color: var(--ki-text); container-type: inline-size;
  font-family: system-ui, sans-serif; font-size: 14px; line-height: 1.4; -webkit-tap-highlight-color: transparent; }
.kh-invites * { box-sizing: border-box; }
.kh-invites button { font: inherit; color: inherit; cursor: pointer; }
.kh-invites button:disabled { cursor: default; }
.kh-invites :focus-visible { outline: 2px solid var(--ki-teal); outline-offset: 2px; }
.kh-invites [hidden] { display: none !important; }
.kh-invites .ki-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }

.kh-invites .ki-head { flex: 0 0 auto; padding: 8px 16px 10px; display: grid; gap: 8px; border-bottom: 1px solid var(--ki-line); background: linear-gradient(180deg, rgba(255, 179, 71, 0.05), transparent 70%); }
.kh-invites .ki-title-row { display: flex; align-items: center; gap: 10px; min-height: 40px; }
.kh-invites .ki-title { margin: 0; flex: 1 1 auto; min-width: 0; font-size: 24px; font-weight: 800; letter-spacing: -0.01em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kh-invites .ki-sub { color: var(--ki-dim); font-size: 12.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; margin-top: -6px; }
.kh-invites .ki-back { display: inline-flex; align-items: center; gap: 2px; min-height: 40px; padding: 0 10px 0 4px; margin-left: -6px; border: 0; border-radius: 10px; background: transparent; color: var(--ki-accent); font-weight: 650; font-size: 15px; flex: 0 0 auto; }
.kh-invites .ki-back:hover { background: rgba(255, 179, 71, 0.08); }
.kh-invites .ki-steps { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); padding: 3px; border-radius: 12px; background: var(--ki-panel); border: 1px solid var(--ki-line); }
.kh-invites .ki-step { min-height: 38px; min-width: 0; border: 0; border-radius: 9px; background: transparent; font-weight: 650; font-size: 13px; color: var(--ki-dim); display: inline-flex; align-items: center; justify-content: center; gap: 5px; padding: 0 4px; white-space: nowrap; }
.kh-invites .ki-step[aria-selected="true"] { background: var(--ki-panel-2); color: var(--ki-text); box-shadow: 0 1px 0 rgba(255,255,255,0.05), 0 4px 12px rgba(0,0,0,0.3); }
.kh-invites .ki-step-n { min-width: 18px; height: 18px; padding: 0 5px; border-radius: 9px; background: rgba(255, 179, 71, 0.16); color: var(--ki-accent); font-size: 11px; font-weight: 800; display: inline-grid; place-items: center; font-variant-numeric: tabular-nums; }

.kh-invites .ki-body { position: relative; flex: 1 1 auto; min-height: 0; }
.kh-invites .ki-scroll { position: absolute; inset: 0; overflow-y: auto; overflow-x: hidden; overscroll-behavior: contain; padding: 4px 0 20px; }
.kh-invites .ki-scroll[hidden] { display: none; }
.kh-invites .ki-section { padding: 16px 16px 6px; font-size: 11.5px; font-weight: 750; letter-spacing: 0.12em; text-transform: uppercase; color: var(--ki-dim); display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.kh-invites .ki-section > span:first-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kh-invites .ki-card { margin: 8px 14px; padding: 14px; border-radius: 16px; background: var(--ki-panel); border: 1px solid var(--ki-line); display: grid; gap: 10px; min-width: 0; }
.kh-invites .ki-quiet { color: var(--ki-dim); font-size: 13px; overflow-wrap: anywhere; }
.kh-invites .ki-empty { margin: 18px 16px; padding: 18px; border-radius: 16px; border: 1px dashed var(--ki-line); color: var(--ki-dim); text-align: center; overflow-wrap: anywhere; }
.kh-invites .ki-chip { display: inline-flex; align-items: center; gap: 4px; padding: 2px 8px; border-radius: 999px; font-size: 11.5px; font-weight: 700; border: 1px solid currentColor; white-space: nowrap; line-height: 1.35; }
.kh-invites .ki-tone-good { color: var(--ki-good); } .kh-invites .ki-tone-warn { color: var(--ki-warn); } .kh-invites .ki-tone-bad { color: var(--ki-bad); }
.kh-invites .ki-tone-dim { color: var(--ki-dim); } .kh-invites .ki-tone-pink { color: #ff7dbd; } .kh-invites .ki-tone-teal { color: var(--ki-teal); }
.kh-invites .ki-chip-fill { color: #1a1206; background: var(--ki-accent); border-color: transparent; }

.kh-invites .ki-notice { margin: 10px 14px 2px; padding: 10px 12px; border-radius: 14px; display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: 10px; align-items: start;
  background: rgba(255, 179, 71, 0.08); border: 1px solid rgba(255, 179, 71, 0.28); font-size: 13px; overflow-wrap: anywhere; animation: kh-invites-pop 0.25s ease-out; }
.kh-invites .ki-notice-x { width: 40px; height: 40px; margin: -9px -9px -9px 0; border: 0; border-radius: 10px; background: transparent; color: var(--ki-dim); font-size: 18px; }
.kh-invites .ki-error { margin: 0; padding: 9px 12px; border-radius: 12px; background: rgba(255, 93, 93, 0.1); border: 1px solid rgba(255, 93, 93, 0.35); color: #ffb3b3; font-size: 13px; overflow-wrap: anywhere; }

/* Night */
.kh-invites .ki-kinds { display: grid; gap: 10px; padding: 4px 14px 0; }
.kh-invites .ki-kind { position: relative; display: grid; grid-template-columns: 52px minmax(0, 1fr) auto; gap: 12px; align-items: center; width: 100%; min-height: 76px; padding: 12px 14px; border-radius: 18px; text-align: left;
  border: 1px solid var(--ki-line); background: linear-gradient(120deg, color-mix(in srgb, var(--ki-a, #ff3d9a) 22%, transparent), color-mix(in srgb, var(--ki-b, #2de2e6) 12%, transparent)), var(--ki-panel); overflow: hidden; }
.kh-invites .ki-kind[aria-checked="true"] { border-color: var(--ki-accent); box-shadow: 0 0 0 1px var(--ki-accent), 0 8px 26px rgba(255, 179, 71, 0.14); }
.kh-invites .ki-kind-emoji { width: 52px; height: 52px; border-radius: 15px; display: grid; place-items: center; font-size: 28px; background: rgba(0,0,0,0.28); box-shadow: inset 0 0 0 1px rgba(255,255,255,0.08); }
.kh-invites .ki-kind-title { font-weight: 750; font-size: 16px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kh-invites .ki-kind-sub { color: var(--ki-dim); font-size: 12.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kh-invites .ki-radio { width: 24px; height: 24px; border-radius: 50%; border: 2px solid var(--ki-line); display: grid; place-items: center; flex: 0 0 auto; }
.kh-invites [aria-checked="true"] > .ki-radio { border-color: var(--ki-accent); }
.kh-invites [aria-checked="true"] > .ki-radio::after { content: ''; width: 12px; height: 12px; border-radius: 50%; background: var(--ki-accent); box-shadow: 0 0 10px rgba(255, 179, 71, 0.6); }
.kh-invites .ki-days { display: flex; gap: 8px; overflow-x: auto; padding: 4px 16px 10px; scrollbar-width: none; scroll-padding: 0 16px; }
.kh-invites .ki-days::-webkit-scrollbar { display: none; }
.kh-invites .ki-day { flex: 0 0 auto; width: 62px; min-height: 84px; padding: 8px 4px 7px; border-radius: 16px; border: 1px solid var(--ki-line); background: var(--ki-panel); display: grid; justify-items: center; align-content: start; gap: 1px; position: relative; }
.kh-invites .ki-day-wd { font-size: 11px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; color: var(--ki-dim); }
.kh-invites .ki-day-n { font-size: 22px; font-weight: 800; font-variant-numeric: tabular-nums; line-height: 1.15; }
.kh-invites .ki-day-m { font-size: 10.5px; color: var(--ki-dim); }
.kh-invites .ki-day-star { color: var(--ki-accent); }
.kh-invites .ki-day-special { border-color: rgba(255, 179, 71, 0.45); background: linear-gradient(180deg, rgba(255, 179, 71, 0.12), var(--ki-panel) 70%); }
.kh-invites .ki-day[aria-checked="true"] { border-color: var(--ki-accent); background: var(--ki-accent); color: #1a1206; box-shadow: 0 6px 22px rgba(255, 179, 71, 0.28); }
.kh-invites .ki-day[aria-checked="true"] .ki-day-wd, .kh-invites .ki-day[aria-checked="true"] .ki-day-m, .kh-invites .ki-day[aria-checked="true"] .ki-day-star { color: #3b2608; }
.kh-invites .ki-picked { margin: 0 14px; padding: 12px 14px; border-radius: 16px; background: var(--ki-panel); border: 1px solid var(--ki-line); display: grid; gap: 4px; }
.kh-invites .ki-picked-when { font-size: 17px; font-weight: 750; overflow-wrap: anywhere; }
.kh-invites .ki-later { display: flex; align-items: center; gap: 10px; margin: 8px 14px 0; color: var(--ki-dim); font-size: 13px; }
.kh-invites .ki-date-input { flex: 1 1 auto; min-width: 0; min-height: 40px; padding: 0 10px; border-radius: 12px; border: 1px solid var(--ki-line); background: var(--ki-panel); color: var(--ki-text); font: inherit; color-scheme: dark; }
.kh-invites .ki-date-input:focus { outline: none; border-color: var(--ki-accent); }
.kh-invites .ki-coming { display: grid; gap: 6px; padding: 2px 14px; }
.kh-invites .ki-coming-row { display: grid; grid-template-columns: 30px minmax(0, 1fr) auto; gap: 10px; align-items: center; width: 100%; min-height: 48px; padding: 6px 12px; border-radius: 14px; border: 1px solid var(--ki-line); background: var(--ki-panel); text-align: left; }
.kh-invites .ki-coming-row[aria-checked="true"] { border-color: var(--ki-accent); }
.kh-invites .ki-coming-row b { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kh-invites .ki-coming-row small { color: var(--ki-dim); font-size: 12px; }
.kh-invites .ki-star { color: var(--ki-accent); font-size: 18px; text-align: center; }

/* Guests */
.kh-invites .ki-search-wrap { padding: 10px 16px 2px; }
.kh-invites .ki-search { width: 100%; min-height: 40px; padding: 8px 12px 8px 34px; border-radius: 12px; border: 1px solid var(--ki-line); background: var(--ki-panel) no-repeat 11px 50% / 15px 15px; color: var(--ki-text); font: inherit;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%238b93ab' stroke-width='2.4' stroke-linecap='round'%3E%3Ccircle cx='11' cy='11' r='7'/%3E%3Cpath d='M20 20l-4-4'/%3E%3C/svg%3E"); }
.kh-invites .ki-search:focus { outline: none; border-color: var(--ki-accent); }
.kh-invites .ki-search::-webkit-search-cancel-button { filter: invert(0.6); }
.kh-invites .ki-tips { display: flex; gap: 10px; overflow-x: auto; padding: 10px 16px 4px; scrollbar-width: none; }
.kh-invites .ki-tips::-webkit-scrollbar { display: none; }
.kh-invites .ki-tip { flex: 0 0 auto; width: 232px; display: grid; grid-template-rows: auto 1fr auto; gap: 8px; padding: 12px; border-radius: 16px; background: var(--ki-panel); border: 1px solid var(--ki-line); animation: kh-invites-pop 0.25s ease-out; }
.kh-invites .ki-tip-bad { border-color: rgba(255, 93, 93, 0.35); }
.kh-invites .ki-tip-good { border-color: rgba(91, 227, 139, 0.3); }
.kh-invites .ki-tip-text { font-size: 13px; line-height: 1.38; overflow-wrap: anywhere; }
.kh-invites .ki-tip-faces { display: flex; align-items: center; gap: 8px; min-height: 30px; }
.kh-invites .ki-tip-kind { font-size: 10.5px; font-weight: 800; letter-spacing: 0.1em; text-transform: uppercase; color: var(--ki-dim); }
.kh-invites .ki-mini-btn { justify-self: start; min-height: 40px; padding: 0 14px; border-radius: 12px; border: 1px solid var(--ki-line); background: var(--ki-panel-2); font-weight: 700; font-size: 13px; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kh-invites .ki-mini-btn:hover { border-color: #3a4366; }
.kh-invites .ki-mini-btn-accent { color: var(--ki-accent); border-color: rgba(255, 179, 71, 0.4); background: rgba(255, 179, 71, 0.08); }
.kh-invites .ki-group-all { min-height: 40px; padding: 0 12px; border-radius: 999px; border: 1px solid var(--ki-line); background: transparent; font-size: 12px; font-weight: 700; letter-spacing: 0; text-transform: none; color: var(--ki-accent); flex: 0 0 auto; }
.kh-invites .ki-group-all:hover { background: rgba(255, 179, 71, 0.08); }
.kh-invites .ki-guest { display: grid; grid-template-columns: 26px auto minmax(0, 1fr) auto; gap: 10px; align-items: center; width: 100%; min-height: 62px; padding: 8px 16px; border: 0; background: transparent; text-align: left; }
.kh-invites .ki-guest:hover { background: rgba(255,255,255,0.03); }
.kh-invites .ki-guest + .ki-guest { box-shadow: inset 0 1px 0 rgba(38, 45, 69, 0.6); }
.kh-invites .ki-check { width: 24px; height: 24px; border-radius: 8px; border: 2px solid var(--ki-line); display: grid; place-items: center; transition: background 0.15s, border-color 0.15s; }
.kh-invites .ki-guest[aria-checked="true"] .ki-check { background: var(--ki-accent); border-color: var(--ki-accent); box-shadow: 0 0 12px rgba(255, 179, 71, 0.35); }
.kh-invites .ki-guest[aria-checked="true"] .ki-check::after { content: ''; width: 11px; height: 6px; border-left: 2.5px solid #1a1206; border-bottom: 2.5px solid #1a1206; transform: translateY(-1px) rotate(-45deg); }
.kh-invites .ki-guest-main { min-width: 0; display: grid; gap: 2px; }
.kh-invites .ki-guest-name { font-weight: 700; font-size: 15px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kh-invites .ki-guest-sub { display: flex; align-items: center; gap: 6px; min-width: 0; font-size: 12px; color: var(--ki-dim); }
.kh-invites .ki-guest-sub > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kh-invites .ki-trust { flex: 0 0 auto; width: 34px; height: 4px; border-radius: 2px; background: rgba(255,255,255,0.08); overflow: hidden; }
.kh-invites .ki-trust i { display: block; height: 100%; border-radius: 2px; background: var(--ki-teal); }
.kh-invites .ki-hint { font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kh-invites .ki-guess { justify-self: end; }
.kh-invites .ki-pet { display: grid; grid-template-columns: 26px auto minmax(0, 1fr); gap: 10px; align-items: center; padding: 8px 16px; min-height: 58px; color: var(--ki-dim); font-size: 12.5px; box-shadow: inset 0 1px 0 rgba(38, 45, 69, 0.6); }
.kh-invites .ki-pet b { display: block; color: var(--ki-text); font-size: 15px; }

/* Setup */
.kh-invites .ki-options { display: grid; gap: 8px; padding: 2px 14px; }
.kh-invites .ki-option { display: grid; grid-template-columns: 40px minmax(0, 1fr) auto; gap: 12px; align-items: center; width: 100%; min-height: 62px; padding: 10px 14px; border-radius: 16px; border: 1px solid var(--ki-line); background: var(--ki-panel); text-align: left; }
.kh-invites .ki-option[aria-checked="true"] { border-color: var(--ki-accent); background: linear-gradient(120deg, rgba(255, 179, 71, 0.1), var(--ki-panel) 70%); }
.kh-invites .ki-option-icon { width: 40px; height: 40px; border-radius: 12px; display: grid; place-items: center; font-size: 20px; background: var(--ki-panel-2); }
.kh-invites .ki-option b { display: block; font-size: 15px; }
.kh-invites .ki-option small { display: block; color: var(--ki-dim); font-size: 12.5px; overflow-wrap: anywhere; }
.kh-invites .ki-extras { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; padding: 2px 14px; }
.kh-invites .ki-extra { position: relative; display: grid; gap: 2px; align-content: start; min-height: 92px; padding: 12px; border-radius: 16px; border: 1px solid var(--ki-line); background: var(--ki-panel); text-align: left; overflow: hidden; }
.kh-invites .ki-extra:last-child:nth-child(odd) { grid-column: 1 / -1; min-height: 64px; }
.kh-invites .ki-extra[aria-pressed="true"] { border-color: var(--ki-accent); background: linear-gradient(150deg, rgba(255, 179, 71, 0.16), var(--ki-panel) 75%); }
.kh-invites .ki-extra-icon { font-size: 22px; line-height: 1.2; }
.kh-invites .ki-extra b { font-size: 14px; }
.kh-invites .ki-extra small { color: var(--ki-dim); font-size: 11.5px; line-height: 1.3; }
.kh-invites .ki-extra-tick { position: absolute; top: 10px; right: 10px; width: 22px; height: 22px; border-radius: 50%; border: 2px solid var(--ki-line); }
.kh-invites .ki-extra[aria-pressed="true"] .ki-extra-tick { border-color: var(--ki-accent); background: var(--ki-accent); box-shadow: 0 0 10px rgba(255, 179, 71, 0.5); }
.kh-invites .ki-extra[aria-pressed="true"] .ki-extra-tick::after { content: ''; position: absolute; left: 5px; top: 5px; width: 8px; height: 4px; border-left: 2.5px solid #1a1206; border-bottom: 2.5px solid #1a1206; transform: rotate(-45deg); }
.kh-invites .ki-seg { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; margin: 2px 14px 0; }
.kh-invites .ki-seg-btn { display: grid; justify-items: center; gap: 2px; min-height: 64px; padding: 8px 4px; border-radius: 14px; border: 1px solid var(--ki-line); background: var(--ki-panel); font-weight: 700; font-size: 13px; }
.kh-invites .ki-seg-btn span { font-size: 20px; }
.kh-invites .ki-seg-btn[aria-checked="true"] { border-color: var(--ki-accent); color: var(--ki-accent); background: rgba(255, 179, 71, 0.08); }
.kh-invites .ki-seg-hint { margin: 8px 16px 0; color: var(--ki-dim); font-size: 12.5px; }
.kh-invites .ki-switch-row { display: grid; grid-template-columns: 40px minmax(0, 1fr) auto; gap: 12px; align-items: center; width: calc(100% - 28px); margin: 2px 14px; min-height: 64px; padding: 10px 14px; border-radius: 16px; border: 1px solid var(--ki-line); background: var(--ki-panel); text-align: left; }
.kh-invites .ki-switch { width: 48px; height: 28px; border-radius: 14px; background: var(--ki-line); position: relative; transition: background 0.2s; }
.kh-invites .ki-switch::after { content: ''; position: absolute; left: 3px; top: 3px; width: 22px; height: 22px; border-radius: 50%; background: #fff; box-shadow: 0 2px 6px rgba(0,0,0,0.35); transition: transform 0.2s; }
.kh-invites .ki-switch-row[aria-checked="true"] .ki-switch { background: var(--ki-good); }
.kh-invites .ki-switch-row[aria-checked="true"] .ki-switch::after { transform: translateX(20px); }
.kh-invites .ki-switch-row b { display: block; font-size: 15px; }
.kh-invites .ki-switch-row small { display: block; color: var(--ki-dim); font-size: 12.5px; }

/* Meters and the forecast */
.kh-invites .ki-meters { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px; }
.kh-invites .ki-meter { min-width: 0; display: grid; gap: 4px; }
.kh-invites .ki-meter-top { display: flex; align-items: baseline; gap: 4px; min-width: 0; font-size: 11.5px; color: var(--ki-dim); font-weight: 650; }
.kh-invites .ki-meter-top > span:first-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kh-invites .ki-meter-num { margin-left: auto; color: var(--ki-text); font-weight: 800; font-size: 13px; font-variant-numeric: tabular-nums; }
.kh-invites .ki-track { height: 6px; border-radius: 3px; background: rgba(255,255,255,0.08); overflow: hidden; }
.kh-invites .ki-fill { display: block; height: 100%; width: 0; border-radius: 3px; transition: width 0.55s cubic-bezier(0.22, 1, 0.36, 1), background-color 0.4s; background: var(--ki-dim); }
.kh-invites .ki-fill[data-level="lo"] { background: #5d6788; }
.kh-invites .ki-meter[data-kind="vibe"] .ki-fill[data-level="mid"] { background: var(--ki-teal); }
.kh-invites .ki-meter[data-kind="vibe"] .ki-fill[data-level="hi"] { background: var(--ki-good); box-shadow: 0 0 10px rgba(91, 227, 139, 0.55); }
.kh-invites .ki-meter[data-kind="risk"] .ki-fill[data-level="mid"] { background: var(--ki-warn); }
.kh-invites .ki-meter[data-kind="risk"] .ki-fill[data-level="hi"] { background: var(--ki-bad); box-shadow: 0 0 10px rgba(255, 93, 93, 0.55); }
.kh-invites .ki-delta { font-size: 10.5px; font-weight: 800; font-variant-numeric: tabular-nums; opacity: 0; transition: opacity 0.2s; }
.kh-invites .ki-delta-on { opacity: 1; animation: kh-invites-delta 1.8s ease-out forwards; }
.kh-invites .ki-delta-good { color: var(--ki-good); } .kh-invites .ki-delta-bad { color: var(--ki-bad); }
.kh-invites .ki-big .ki-meter-top { font-size: 13px; }
.kh-invites .ki-big .ki-meter-num { font-size: 18px; }
.kh-invites .ki-big .ki-track { height: 10px; border-radius: 5px; }
.kh-invites .ki-big { grid-template-columns: 1fr; gap: 14px; }
.kh-invites .ki-meter-say { font-size: 12px; color: var(--ki-dim); overflow-wrap: anywhere; }

.kh-invites .ki-dock { flex: 0 0 auto; padding: 10px 14px 18px; border-top: 1px solid var(--ki-line); background: linear-gradient(180deg, var(--ki-panel), var(--ki-bg)); display: grid; gap: 10px; box-shadow: 0 -10px 30px rgba(0,0,0,0.35); }
.kh-invites .ki-dock-row { display: flex; align-items: center; gap: 10px; min-width: 0; }
.kh-invites .ki-count { display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1 1 auto; border: 0; background: transparent; padding: 0; text-align: left; min-height: 44px; }
.kh-invites .ki-count-n { font-size: 26px; font-weight: 850; font-variant-numeric: tabular-nums; letter-spacing: -0.02em; line-height: 1; }
.kh-invites .ki-count-label { display: grid; font-size: 11.5px; color: var(--ki-dim); line-height: 1.25; min-width: 0; white-space: nowrap; }
.kh-invites .ki-count-label > span { overflow: hidden; text-overflow: ellipsis; }
.kh-invites .ki-count-label b { color: var(--ki-text); font-size: 12.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.kh-invites .ki-busy .ki-count-n { animation: kh-invites-breathe 0.9s ease-in-out infinite; }
.kh-invites .ki-cta { flex: 0 0 auto; min-height: 44px; padding: 0 18px; border-radius: 14px; border: 0; font-weight: 750; font-size: 14.5px; color: #1a1206; background: linear-gradient(180deg, #ffc56e, #f59f2a); box-shadow: 0 6px 20px rgba(255, 179, 71, 0.25); white-space: nowrap; }
.kh-invites .ki-cta:hover:not(:disabled) { filter: brightness(1.06); }
.kh-invites .ki-cta:disabled { background: var(--ki-panel-2); color: var(--ki-dim); box-shadow: none; }
.kh-invites .ki-cta-wide { width: 100%; min-height: 50px; font-size: 15.5px; }
.kh-invites .ki-cta-risky { background: linear-gradient(180deg, #ff8a8a, #e04848); color: #210606; box-shadow: 0 6px 20px rgba(255, 93, 93, 0.25); }
.kh-invites .ki-strip { padding: 8px 12px; border-radius: 12px; font-size: 12.5px; font-weight: 600; overflow-wrap: anywhere; display: flex; gap: 8px; align-items: center; }
.kh-invites .ki-strip-bad { background: rgba(255, 93, 93, 0.1); color: #ffb3b3; border: 1px solid rgba(255, 93, 93, 0.3); }
.kh-invites .ki-strip-warn { background: rgba(255, 179, 71, 0.08); color: #ffd59a; border: 1px solid rgba(255, 179, 71, 0.3); }
.kh-invites .ki-hero { margin: 10px 14px 6px; padding: 16px; border-radius: 20px; display: grid; gap: 12px; border: 1px solid var(--ki-line);
  background: radial-gradient(120% 90% at 0% 0%, rgba(255, 179, 71, 0.16), transparent 60%), var(--ki-panel); }
.kh-invites .ki-hero-top { display: flex; align-items: flex-end; gap: 12px; }
.kh-invites .ki-hero-n { font-size: 52px; font-weight: 850; line-height: 0.9; letter-spacing: -0.03em; font-variant-numeric: tabular-nums; }
.kh-invites .ki-hero-label { display: grid; gap: 2px; padding-bottom: 3px; min-width: 0; }
.kh-invites .ki-hero-label b { font-size: 15px; }
.kh-invites .ki-hero-label span { color: var(--ki-dim); font-size: 12.5px; }
.kh-invites .ki-split { display: flex; height: 10px; border-radius: 5px; overflow: hidden; background: rgba(255,255,255,0.06); gap: 2px; }
.kh-invites .ki-split i { display: block; height: 100%; transition: flex-grow 0.5s cubic-bezier(0.22, 1, 0.36, 1); flex: 0 0 auto; min-width: 0; }
.kh-invites .ki-split .ki-s-yes { background: var(--ki-good); } .kh-invites .ki-split .ki-s-maybe { background: var(--ki-warn); }
.kh-invites .ki-split .ki-s-no { background: var(--ki-bad); opacity: 0.75; } .kh-invites .ki-split .ki-s-walk { background: var(--ki-teal); opacity: 0.8; }
.kh-invites .ki-legend { display: flex; flex-wrap: wrap; gap: 6px 12px; font-size: 12px; color: var(--ki-dim); }
.kh-invites .ki-legend span { display: inline-flex; align-items: center; gap: 5px; }
.kh-invites .ki-legend i { width: 8px; height: 8px; border-radius: 50%; display: inline-block; }
.kh-invites .ki-owner { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 12px; align-items: start; }
.kh-invites .ki-owner-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.kh-invites .ki-owner-head b { font-size: 15px; }
.kh-invites .ki-owner-say { margin-top: 3px; color: var(--ki-dim); font-size: 13px; overflow-wrap: anywhere; }
.kh-invites .ki-bubble { margin-top: 6px; padding: 9px 13px; border-radius: 4px 18px 18px 18px; background: var(--ki-panel-2); border: 1px solid var(--ki-line); font-size: 14px; overflow-wrap: anywhere; max-width: 100%; justify-self: start; }
.kh-invites .ki-house-icon { width: 40px; height: 40px; border-radius: 50%; display: grid; place-items: center; background: var(--ki-panel-2); font-size: 20px; }
.kh-invites .ki-list { display: grid; gap: 8px; }
.kh-invites .ki-item { display: grid; grid-template-columns: 24px minmax(0, 1fr); gap: 8px; align-items: start; font-size: 13.5px; overflow-wrap: anywhere; }
.kh-invites .ki-item > span:first-child { text-align: center; }
.kh-invites .ki-who-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-weight: 750; font-size: 13.5px; }
.kh-invites .ki-person { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 10px; align-items: center; min-height: 44px; }
.kh-invites .ki-person b { display: block; font-size: 14px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kh-invites .ki-person small { display: block; font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kh-invites .ki-summary { display: flex; flex-wrap: wrap; gap: 6px; }
.kh-invites .ki-summary .ki-chip { color: var(--ki-text); border-color: var(--ki-line); background: var(--ki-panel-2); font-weight: 650; }
.kh-invites .ki-link { border: 0; background: transparent; color: var(--ki-accent); font-weight: 700; font-size: 12.5px; min-height: 40px; padding: 0 4px; }

/* Status */
.kh-invites .ki-party { margin: 10px 14px 6px; padding: 16px; border-radius: 22px; position: relative; overflow: hidden; display: grid; gap: 10px; border: 1px solid rgba(255,255,255,0.08);
  background: linear-gradient(135deg, color-mix(in srgb, var(--ki-a, #ff3d9a) 34%, #141826), color-mix(in srgb, var(--ki-b, #2de2e6) 20%, #141826)); box-shadow: 0 12px 34px rgba(0,0,0,0.35); }
.kh-invites .ki-party::before { content: ''; position: absolute; inset: 0; background: radial-gradient(circle at 93% 14%, rgba(255,255,255,0.14) 0 5%, transparent 6%), radial-gradient(circle at 84% 92%, rgba(255,255,255,0.07) 0 8%, transparent 9%), radial-gradient(circle at 99% 60%, rgba(255,255,255,0.06) 0 4%, transparent 5%); pointer-events: none; }
.kh-invites .ki-party-refused { filter: saturate(0.25); }
.kh-invites .ki-party-top { position: relative; display: flex; align-items: center; gap: 12px; }
.kh-invites .ki-party-emoji { width: 54px; height: 54px; border-radius: 16px; display: grid; place-items: center; font-size: 30px; background: rgba(0,0,0,0.3); flex: 0 0 auto; }
.kh-invites .ki-party-title { font-size: 20px; font-weight: 800; overflow-wrap: anywhere; line-height: 1.2; }
.kh-invites .ki-party-when { color: rgba(233, 236, 245, 0.82); font-size: 13px; }
.kh-invites .ki-party-chips { position: relative; display: flex; flex-wrap: wrap; gap: 6px; }
.kh-invites .ki-party-chips .ki-chip { color: #fff; border-color: rgba(255,255,255,0.22); background: rgba(0,0,0,0.22); font-weight: 650; }
.kh-invites .ki-party-chips .ki-chip-fill { color: #1a1206; background: var(--ki-accent); border-color: transparent; }
.kh-invites .ki-counts { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 6px; }
.kh-invites .ki-tile { display: grid; justify-items: center; gap: 0; padding: 8px 2px; border-radius: 14px; background: var(--ki-panel-2); min-width: 0; }
.kh-invites .ki-tile b { font-size: 22px; font-weight: 850; font-variant-numeric: tabular-nums; line-height: 1.15; }
.kh-invites .ki-tile span { font-size: 11px; color: var(--ki-dim); font-weight: 650; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%; }
.kh-invites .ki-progress { height: 6px; border-radius: 3px; background: rgba(255,255,255,0.08); overflow: hidden; }
.kh-invites .ki-progress i { display: block; height: 100%; border-radius: 3px; background: var(--ki-accent); transition: width 0.5s cubic-bezier(0.22, 1, 0.36, 1); }
.kh-invites .ki-rsvp { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: 10px; align-items: start; padding: 10px 16px; min-height: 60px; position: relative; }
.kh-invites .ki-rsvp + .ki-rsvp { box-shadow: inset 0 1px 0 rgba(38, 45, 69, 0.6); }
.kh-invites .ki-rsvp-main { min-width: 0; display: grid; gap: 3px; }
.kh-invites .ki-rsvp-name { font-weight: 700; font-size: 15px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; display: flex; align-items: center; gap: 6px; }
.kh-invites .ki-rsvp-name > span:first-child { overflow: hidden; text-overflow: ellipsis; }
.kh-invites .ki-rsvp-line { justify-self: start; max-width: 100%; padding: 6px 11px; border-radius: 4px 16px 16px 16px; background: var(--ki-panel-2); font-size: 13.5px; overflow-wrap: anywhere; }
.kh-invites .ki-rsvp-why { font-size: 12px; color: var(--ki-dim); overflow-wrap: anywhere; }
.kh-invites .ki-rsvp-new { background: linear-gradient(90deg, rgba(255, 179, 71, 0.09), transparent 70%); }
.kh-invites .ki-new-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--ki-accent); box-shadow: 0 0 8px rgba(255, 179, 71, 0.8); flex: 0 0 auto; }
.kh-invites .ki-rsvp-in { animation: kh-invites-in 0.35s ease-out; }
.kh-invites .ki-rsvp-wait { opacity: 0.7; }
.kh-invites .ki-dots { display: inline-flex; gap: 3px; padding: 7px 10px; border-radius: 999px; background: var(--ki-panel-2); }
.kh-invites .ki-dots i { width: 5px; height: 5px; border-radius: 50%; background: var(--ki-dim); animation: kh-invites-dot 1.2s ease-in-out infinite; }
.kh-invites .ki-dots i:nth-child(2) { animation-delay: 0.15s; } .kh-invites .ki-dots i:nth-child(3) { animation-delay: 0.3s; }
.kh-invites .ki-actions { flex: 0 0 auto; display: grid; gap: 8px; padding: 10px 14px 18px; border-top: 1px solid var(--ki-line); background: linear-gradient(180deg, var(--ki-panel), var(--ki-bg)); }
.kh-invites .ki-actions-row { display: flex; gap: 8px; }
.kh-invites .ki-btn { flex: 1 1 0; min-width: 0; min-height: 46px; padding: 0 12px; border-radius: 14px; border: 1px solid var(--ki-line); background: var(--ki-panel-2); font-weight: 700; font-size: 14px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.kh-invites .ki-btn:hover:not(:disabled) { border-color: #3a4366; background: #20263c; }
.kh-invites .ki-btn-danger { color: #ff9c9c; }
.kh-invites .ki-btn-solid { border-color: transparent; background: linear-gradient(180deg, #ff7a7a, #e04848); color: #210606; }
.kh-invites .ki-btn-solid:hover:not(:disabled) { background: linear-gradient(180deg, #ff8a8a, #e85454); }
.kh-invites .ki-chat-link { display: grid; grid-template-columns: 40px minmax(0, 1fr) auto; gap: 12px; align-items: center; width: calc(100% - 28px); margin: 8px 14px; min-height: 62px; padding: 10px 14px; border-radius: 16px; border: 1px solid var(--ki-line); background: var(--ki-panel); text-align: left; }
.kh-invites .ki-chat-link:hover { border-color: #3a4366; }
.kh-invites .ki-chat-link b { display: block; font-size: 14.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kh-invites .ki-chat-link small { display: block; color: var(--ki-dim); font-size: 12.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kh-invites .ki-unread { min-width: 22px; height: 22px; padding: 0 7px; border-radius: 11px; background: var(--ki-pink); color: #fff; font-size: 11.5px; font-weight: 800; display: grid; place-items: center; }
.kh-invites .ki-chev { color: var(--ki-dim); font-size: 20px; }
.kh-invites details.ki-card > summary { list-style: none; cursor: pointer; display: flex; justify-content: space-between; align-items: center; gap: 10px; min-height: 28px; font-weight: 750; }
.kh-invites details.ki-card > summary::-webkit-details-marker { display: none; }
.kh-invites details.ki-card > summary::after { content: '\\203A'; color: var(--ki-dim); font-size: 20px; transition: transform 0.2s; }
.kh-invites details.ki-card[open] > summary::after { transform: rotate(90deg); }

/* The confirmation sheet */
.kh-invites .ki-sheet-back { position: absolute; inset: 0; z-index: 5; background: rgba(5, 6, 10, 0.6); display: flex; align-items: flex-end; animation: kh-invites-fade 0.2s ease-out; }
.kh-invites .ki-sheet { width: 100%; padding: 18px 16px 18px; border-radius: 22px 22px 0 0; background: var(--ki-panel); border-top: 1px solid var(--ki-line); display: grid; gap: 12px; box-shadow: 0 -20px 50px rgba(0,0,0,0.5); animation: kh-invites-up 0.25s cubic-bezier(0.22, 1, 0.36, 1); }
.kh-invites .ki-sheet h2 { margin: 0; font-size: 19px; }
.kh-invites .ki-sheet p { margin: 0; color: var(--ki-dim); overflow-wrap: anywhere; }

/* Live */
.kh-invites .ki-live-pulse { display: inline-block; width: 9px; height: 9px; border-radius: 50%; background: var(--ki-good); box-shadow: 0 0 10px var(--ki-good); animation: kh-invites-breathe 1.4s ease-in-out infinite; }

@container (max-width: 372px) {
  .kh-invites .ki-faces { display: none; }
  .kh-invites .ki-cta { padding: 0 14px; }
  .kh-invites .ki-step { font-size: 12.5px; gap: 3px; }
}
@keyframes kh-invites-pop { from { opacity: 0; transform: translateY(4px) scale(0.98); } to { opacity: 1; transform: none; } }
@keyframes kh-invites-in { from { opacity: 0; transform: translateY(-6px); } to { opacity: 1; transform: none; } }
@keyframes kh-invites-fade { from { opacity: 0; } to { opacity: 1; } }
@keyframes kh-invites-up { from { transform: translateY(40px); opacity: 0.5; } to { transform: none; opacity: 1; } }
@keyframes kh-invites-dot { 0%, 60%, 100% { opacity: 0.3; transform: none; } 30% { opacity: 1; transform: translateY(-2px); } }
@keyframes kh-invites-breathe { 0%, 100% { opacity: 1; } 50% { opacity: 0.45; } }
@keyframes kh-invites-delta { 0% { opacity: 0; transform: translateY(3px); } 12% { opacity: 1; transform: none; } 75% { opacity: 1; } 100% { opacity: 0; } }
@media (prefers-reduced-motion: reduce) {
  .kh-invites *, .kh-invites *::before, .kh-invites *::after { animation: none !important; transition: none !important; }
  .kh-invites .ki-delta-on { opacity: 1; }
}
`;

// ---- a meter that moves -------------------------------------------------------------------------

function meter(label, kind, { big = false } = {}) {
  const num = h('b', { class: 'ki-meter-num' }, '0');
  const delta = h('span', { class: 'ki-delta', attrs: { 'aria-hidden': 'true' } });
  const fill = h('i', { class: 'ki-fill', data: { level: 'lo' } });
  const say = big ? h('div', { class: 'ki-meter-say' }) : null;
  const el = h('div', {
    class: 'ki-meter', data: { kind: kind === 'vibe' ? 'vibe' : 'risk' },
    attrs: { role: 'meter', 'aria-label': label, 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': '0' },
  }, h('div', { class: 'ki-meter-top' }, h('span', null, label), delta, num), h('div', { class: 'ki-track' }, fill), say);
  let value = null;
  let timer = null;
  return {
    el,
    get value() { return value; },
    set(next, words, quiet = false) {
      const v = clamp100(next);
      if (say && words !== undefined) say.textContent = words;
      if (v === value) return;
      const before = value;
      value = v;
      num.textContent = String(v);
      fill.style.width = `${v}%`;
      fill.dataset.level = kind === 'vibe' ? (v >= 60 ? 'hi' : v >= 35 ? 'mid' : 'lo') : (v >= 60 ? 'hi' : v >= 30 ? 'mid' : 'lo');
      el.setAttribute('aria-valuenow', String(v));
      if (before === null || quiet) return;
      const d = v - before;
      const good = kind === 'vibe' ? d > 0 : d < 0;
      delta.textContent = `${d > 0 ? '+' : '\u2212'}${Math.abs(d)}`;
      delta.className = `ki-delta ${good ? 'ki-delta-good' : 'ki-delta-bad'}`;
      void delta.offsetWidth;
      delta.classList.add('ki-delta-on');
      clearTimeout(timer);
      timer = setTimeout(() => delta.classList.remove('ki-delta-on'), 1800);
    },
    clear() { clearTimeout(timer); },
  };
}

function vibeWords(v) {
  if (v >= 75) return 'People will talk about this one for weeks.';
  if (v >= 55) return 'A proper night. Good energy.';
  if (v >= 38) return 'Fine. A bit of a hang.';
  return 'Lukewarm. Somebody bring a speaker.';
}
function dramaWords(v, conflicts = 0) {
  if (v >= 60) return 'Someone is going to cry in the bathroom.';
  if (v >= 30) return 'A little spicy. Keep an eye on the kitchen.';
  if (conflicts === 1) return 'Mostly calm. One thing to watch, below.';
  if (conflicts > 1) return `Mostly calm. ${conflicts} things to watch, below.`;
  return 'Calm crowd. No obvious landmines.';
}
function heatWords(v, isOwner = false) {
  if (v >= 60) return isOwner ? 'The neighbors will definitely notice.' : 'The neighbors will notice. So will the owner.';
  if (v >= 30) return 'Noticeable from the street.';
  return 'Keeps the house out of trouble.';
}

// ---- the app ------------------------------------------------------------------------------------

export const app = {
  id: 'invites',
  title: 'Invites',
  icon: '\u{1F389}',

  badge(view) {
    if (memory.open > 0 || !view?.party) return 0;
    const seen = seenRsvps(view);
    return (view.party.rsvps ?? []).filter((r) => !seen.has(r.id)).length;
  },

  mount(root, ctx) {
    const client = ctx.client;
    const style = addStyle(STYLES);
    const getView = () => ctx.getView?.() ?? client?.view ?? null;
    let view = getView();
    let destroyed = false;
    memory.open += 1;

    const ui = {
      step: STEPS.some((s) => s.id === ctx.params?.tab) ? ctx.params.tab : 'night',
      query: '',
      replanning: false,      // editing a refused plan instead of looking at it
      planNext: false,        // the live screen was left for the editor
      notice: null,           // { text } shown on the plan screen
      forecast: null,         // the newest preview answer for the draft
      forecastFor: '',        // the plan it answered
      previewError: null,
      previewBusy: false,
      sendError: null,
      sending: false,
      statusError: null,
      acting: false,
      confirm: false,
      scenarios: null,        // [{ id, title, venue }] hosted nights we know of
      seenAtOpen: view ? seenRsvps(view) : new Set(),
      shownRsvps: null,       // RSVP ids already drawn, so new ones ease in
    };
    let previewSeq = 0;
    let previewTimer = null;
    let viewKey = '';
    let lastParty = view?.party ?? null;
    const sig = {};

    const shell = h('div', { class: 'kh-invites' });
    root.append(shell);

    // ---- the draft ---------------------------------------------------------------------------

    function defaultDraft(v) {
      const today = v.date.iso;
      const tonightHosted = (v.tonight ?? []).find((o) => o.hosted);
      let date = today;
      if (!tonightHosted) {
        const wd = new Date(isoTime(today)).getUTCDay(); // Friday is the usual party night
        date = wd === 5 || wd === 6 ? today : addDays(today, (5 - wd + 7) % 7);
      }
      return {
        scenarioId: tonightHosted?.scenarioId ?? hostedList()[0]?.id ?? null,
        date,
        invited: guestsOf(v).filter((c) => c.isResident).map((c) => c.id),
        openness: 'invite_only',
        extras: [],
        supplies: 'byob',
        neighborsWarned: false,
      };
    }

    function cleanDraft(d, v) {
      const ids = new Set(guestsOf(v).map((c) => c.id));
      const out = {
        scenarioId: typeof d?.scenarioId === 'string' ? d.scenarioId : null,
        date: validIso(d?.date) && daysBetween(v.date.iso, d.date) >= 0 ? d.date : null,
        invited: Array.isArray(d?.invited) ? [...new Set(d.invited.filter((id) => ids.has(id)))] : [],
        openness: OPENNESS.some((o) => o.id === d?.openness) ? d.openness : 'invite_only',
        extras: Array.isArray(d?.extras) ? EXTRAS.map((e) => e.id).filter((id) => d.extras.includes(id)) : [],
        supplies: SUPPLIES.some((s) => s.id === d?.supplies) ? d.supplies : 'byob',
        neighborsWarned: d?.neighborsWarned === true,
      };
      return out;
    }

    function loadDraft(v) {
      const key = v.player.id;
      const saved = memory.drafts.get(key) ?? storeGet(`${STORE.draft}${key}`);
      const base = defaultDraft(v);
      if (!saved) return base;
      const d = cleanDraft(saved, v);
      if (!d.date) {
        ui.notice = { text: `The day you had picked has gone by. The plan moved to ${whenWords(base.date, v.date.iso).toLowerCase()}.` };
        d.date = base.date;
      }
      if (!d.scenarioId) d.scenarioId = base.scenarioId;
      return d;
    }

    let draft = null;
    draft = view ? loadDraft(view) : null;

    function saveDraft() {
      if (!view || !draft) return;
      memory.drafts.set(view.player.id, draft);
      storeSet(`${STORE.draft}${view.player.id}`, draft);
    }

    function planOf(d) {
      return {
        scenarioId: d.scenarioId, date: d.date, invited: [...d.invited], openness: d.openness,
        extras: [...d.extras], supplies: d.supplies, neighborsWarned: d.neighborsWarned,
      };
    }

    function changeDraft(fn) {
      fn(draft);
      saveDraft();
      ui.sendError = null;
      schedulePreview();
      renderPlan();
    }

    // ---- hosted nights -----------------------------------------------------------------------

    function hostedList() {
      const list = new Map();
      for (const s of ui.scenarios ?? []) list.set(s.id, s);
      for (const o of view?.tonight ?? []) if (o.hosted && !list.has(o.scenarioId)) list.set(o.scenarioId, { id: o.scenarioId, title: o.title, venue: o.venue ?? null });
      const planned = view?.party?.plan?.scenarioId;
      if (planned && !list.has(planned)) list.set(planned, { id: planned, title: cap(planned.replace(/_/g, ' ')), venue: null });
      if (draft?.scenarioId && !list.has(draft.scenarioId)) list.set(draft.scenarioId, { id: draft.scenarioId, title: cap(draft.scenarioId.replace(/_/g, ' ')), venue: null });
      return [...list.values()];
    }

    const scenarioOf = (id) => hostedList().find((s) => s.id === id) ?? { id, title: cap(String(id ?? 'party').replace(/_/g, ' ')), venue: null };

    async function loadScenarios() {
      if (typeof client?.scenarios !== 'function') return;
      try {
        const answer = await client.scenarios();
        if (destroyed) return;
        ui.scenarios = (answer?.scenarios ?? []).filter((s) => s.hosted).map((s) => ({ id: s.id, title: s.title ?? s.id, venue: s.venue ?? null }));
        if (draft && !draft.scenarioId && ui.scenarios[0]) {
          draft.scenarioId = ui.scenarios[0].id;
          saveDraft();
          schedulePreview(true);
        }
      } catch {
        ui.scenarios = ui.scenarios ?? [];
      }
      if (destroyed) return;
      sig.night = null;
      sig.status = null;
      sig.live = null;
      sig.forecast = null;
      render();
    }

    // ---- previews ----------------------------------------------------------------------------

    function schedulePreview(immediate = false, delay = PREVIEW_DEBOUNCE_MS) {
      if (!draft || !draft.scenarioId || !client?.party?.preview) return;
      clearTimeout(previewTimer);
      const seq = ++previewSeq;
      ui.previewBusy = true;
      renderBusy();
      previewTimer = setTimeout(async () => {
        const plan = planOf(draft);
        const forKey = JSON.stringify(plan);
        try {
          const answer = await client.party.preview(plan);
          if (destroyed || seq !== previewSeq) return; // a newer edit is on its way: drop this answer
          ui.forecast = answer?.forecast ?? null;
          ui.forecastFor = forKey;
          ui.previewError = null;
          if (view) learnFromForecast(view, ui.forecast);
        } catch (error) {
          if (destroyed || seq !== previewSeq) return;
          ui.previewError = error;
          if (error?.code === 'bad_date' && view && draft.date && daysBetween(view.date.iso, draft.date) < 0) {
            draft.date = view.date.iso;
            saveDraft();
            ui.notice = { text: 'That day has gone by. The plan moved to tonight.' };
            schedulePreview(true);
          }
        }
        ui.previewBusy = false;
        renderPlan();
      }, immediate ? 0 : delay);
    }

    // The owner is not named in the view: one quiet preview of the loudest possible plan tells whether
    // someone has to say yes (and who), when the house is in a state to say anything but "fine".
    async function probeOwner() {
      if (!view || ownerOf(view) || memory.probed.has(view.player.id) || !draft?.scenarioId) return;
      memory.probed.add(view.player.id);
      try {
        const answer = await client.party.preview({ scenarioId: draft.scenarioId, date: view.date.iso, invited: guestsOf(view).map((c) => c.id), openness: 'posted', neighborsWarned: false });
        if (destroyed || !view) return;
        learnFromForecast(view, answer?.forecast);
        if (ownerOf(view)) render();
      } catch {
        /* nothing learned */
      }
    }

    // ---- what screen ---------------------------------------------------------------------------

    function screen() {
      if (!view) return 'none';
      const sc = view.scenario;
      if (sc?.hosted && (sc.flags ?? []).some((f) => OPEN_FLAGS.includes(f)) && !ui.planNext) return 'live';
      if (view.party && !(view.party.status === 'refused' && ui.replanning)) return 'status';
      return 'plan';
    }

    let current = null;

    function render() {
      if (destroyed) return;
      const which = screen();
      if (which !== current) {
        current = which;
        for (const k of Object.keys(sig)) sig[k] = null;
        keepFocus(shell, () => fill(shell, ));
        if (which === 'none') {
          fill(shell, h('div', { class: 'ki-empty' }, 'No game yet. Start one and the house is yours to wreck.'));
          return;
        }
        if (which === 'plan') buildPlan();
        else if (which === 'status') buildStatus();
        else buildLive();
      }
      if (which === 'plan') renderPlan();
      else if (which === 'status') renderStatus();
      else if (which === 'live') renderLive();
      renderSheet();
    }

    // ==== the plan ================================================================================

    const plan = {};

    function buildPlan() {
      if (!draft && view) draft = loadDraft(view);
      plan.title = h('h1', { class: 'ki-title' }, 'Plan a party');
      plan.backBtn = h('button', { class: 'ki-back', type: 'button', data: { key: 'replan-back' }, attrs: { 'aria-label': 'Back to the plan' }, on: { click: () => leaveEditor() } }, '\u2039');
      plan.sub = h('div', { class: 'ki-sub' });
      plan.steps = h('div', { class: 'ki-steps', attrs: { role: 'tablist', 'aria-label': 'Steps' } });
      plan.stepBtns = {};
      for (const s of STEPS) {
        const n = h('span', { class: 'ki-step-n', hidden: true });
        plan.stepBtns[s.id] = { btn: h('button', { class: 'ki-step', type: 'button', data: { key: `step:${s.id}` }, attrs: { role: 'tab' }, on: { click: () => goStep(s.id) } }, h('span', null, s.label), n), n };
        plan.steps.append(plan.stepBtns[s.id].btn);
      }
      plan.steps.addEventListener('keydown', (e) => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        const i = STEPS.findIndex((s) => s.id === ui.step);
        const next = STEPS[(i + (e.key === 'ArrowRight' ? 1 : STEPS.length - 1)) % STEPS.length];
        e.preventDefault();
        goStep(next.id);
      });
      plan.titleRow = h('div', { class: 'ki-title-row' }, plan.title);
      const head = h('div', { class: 'ki-head' }, plan.titleRow, plan.sub, plan.steps);
      plan.panes = {};
      for (const s of STEPS) plan.panes[s.id] = h('div', { class: 'ki-scroll', hidden: true, attrs: { role: 'tabpanel', 'aria-label': s.label } });
      plan.notice = h('div');
      const body = h('div', { class: 'ki-body' }, ...STEPS.map((s) => plan.panes[s.id]));

      // Guests: the parts that must survive a re-render (the search box and its half-typed text).
      plan.search = h('input', {
        class: 'ki-search', type: 'search', placeholder: 'Search the cast', autocomplete: 'off', spellcheck: false,
        attrs: { 'aria-label': 'Search people to invite' },
        on: { input: () => { ui.query = plan.search.value; renderGuests(); } },
      });
      plan.search.value = ui.query;
      plan.tips = h('div', { class: 'ki-tips', attrs: { role: 'list', 'aria-label': 'Suggestions' } });
      plan.groups = h('div');
      plan.panes.guests.append(h('div', { class: 'ki-search-wrap' }, plan.search), plan.tips, plan.groups);

      // The forecast step's persistent meters.
      plan.big = {
        vibe: meter('Vibe', 'vibe', { big: true }),
        drama: meter('Drama risk', 'risk', { big: true }),
        heat: meter('Heat risk', 'risk', { big: true }),
      };
      plan.bigBox = h('div', { class: 'ki-meters ki-big' }, plan.big.vibe.el, plan.big.drama.el, plan.big.heat.el);
      plan.heroN = h('span', { class: 'ki-hero-n' }, '0');
      plan.heroLabel = h('div', { class: 'ki-hero-label' });
      plan.split = h('div', { class: 'ki-split', attrs: { 'aria-hidden': 'true' } },
        h('i', { class: 'ki-s-yes' }), h('i', { class: 'ki-s-maybe' }), h('i', { class: 'ki-s-walk' }), h('i', { class: 'ki-s-no' }));
      plan.legend = h('div', { class: 'ki-legend' });
      plan.hero = h('div', { class: 'ki-hero' }, h('div', { class: 'ki-hero-top' }, plan.heroN, plan.heroLabel), plan.split, plan.legend);
      plan.fcRest = h('div');
      plan.panes.forecast.append(plan.hero, h('div', { class: 'ki-card' }, plan.bigBox), plan.fcRest);

      // The dock.
      plan.dockMeters = { vibe: meter('Vibe', 'vibe'), drama: meter('Drama', 'risk'), heat: meter('Heat', 'risk') };
      plan.countN = h('span', { class: 'ki-count-n' }, '0');
      plan.countDelta = h('span', { class: 'ki-delta', attrs: { 'aria-hidden': 'true' } });
      plan.countLabel = h('span', { class: 'ki-count-label' });
      plan.faces = h('span', { class: 'ki-faces' });
      plan.count = h('button', {
        class: 'ki-count', type: 'button', data: { key: 'dock-count' }, attrs: { 'aria-label': 'Open the forecast' },
        on: { click: () => goStep('forecast') },
      }, plan.countN, plan.countDelta, plan.countLabel, plan.faces);
      plan.cta = h('button', { class: 'ki-cta', type: 'button', data: { key: 'cta' }, on: { click: () => onCta() } });
      plan.strip = h('div');
      plan.dockTop = h('div', { class: 'ki-dock-row' }, plan.count, plan.cta);
      plan.dockMeterRow = h('div', { class: 'ki-meters' }, plan.dockMeters.vibe.el, plan.dockMeters.drama.el, plan.dockMeters.heat.el);
      plan.dock = h('div', { class: 'ki-dock', attrs: { 'aria-label': 'Forecast so far' } }, plan.strip, plan.dockTop, plan.dockMeterRow);

      shell.append(head, plan.notice, body, plan.dock);
      plan.lastExpected = null;
      if (!ui.forecast) schedulePreview(true);
      probeOwner();
    }

    function goStep(id) {
      if (ui.step === id) return;
      ui.step = id;
      renderPlan();
      plan.stepBtns[id]?.btn.focus({ preventScroll: true });
    }

    function leaveEditor() {
      ui.replanning = false;
      ui.planNext = false;
      render();
    }

    function onCta() {
      const i = STEPS.findIndex((s) => s.id === ui.step);
      if (ui.step !== 'forecast') {
        ui.step = STEPS[i + 1].id;
        renderPlan();
        plan.panes[ui.step].scrollTop = 0;
        return;
      }
      send();
    }

    async function send() {
      if (ui.sending || !draft) return;
      ui.sending = true;
      ui.sendError = null;
      renderDock();
      try {
        await client.party.send(planOf(draft));
        if (destroyed) return;
        ui.replanning = false;
        ui.planNext = false;
        ui.notice = null;
        ui.step = 'night';
        ui.seenAtOpen = new Set();
      } catch (error) {
        if (destroyed) return;
        ui.sendError = error?.message ? cap(error.message) : 'The server would not take that plan.';
      } finally {
        if (!destroyed) {
          ui.sending = false;
          view = getView() ?? view;
          render();
        }
      }
    }

    function forecastFresh() {
      return ui.forecast && ui.forecastFor === JSON.stringify(planOf(draft));
    }

    function renderPlan() {
      if (current !== 'plan' || !draft) return;
      const s = scenarioOf(draft.scenarioId);
      const today = view.date.iso;
      const refused = view.party?.status === 'refused' && ui.replanning;
      plan.title.textContent = refused ? 'Try again' : 'Plan a party';
      if (refused || ui.planNext) {
        if (!plan.titleRow.contains(plan.backBtn)) plan.titleRow.prepend(plan.backBtn);
      } else plan.backBtn.remove();
      plan.sub.textContent = `${s.title} \u00b7 ${whenWords(draft.date, today)}${draft.date !== today && daysBetween(today, draft.date) < 7 ? '' : ''} \u00b7 ${plural(draft.invited.length, 'invite')}`;
      for (const st of STEPS) {
        const on = st.id === ui.step;
        plan.stepBtns[st.id].btn.setAttribute('aria-selected', String(on));
        plan.stepBtns[st.id].btn.tabIndex = on ? 0 : -1;
        plan.panes[st.id].hidden = !on;
      }
      const n = plan.stepBtns.guests.n;
      n.hidden = !draft.invited.length;
      n.textContent = String(draft.invited.length);
      renderNotice();
      if (ui.step === 'night') renderNight();
      if (ui.step === 'guests') renderGuests();
      if (ui.step === 'setup') renderSetup();
      if (ui.step === 'forecast') renderForecastPane();
      renderDock();
    }

    function renderNotice() {
      const text = ui.notice?.text ?? null;
      if (sig.notice === text) return;
      sig.notice = text;
      fill(plan.notice, text ? h('div', { class: 'ki-notice', attrs: { role: 'status' } },
        h('span', { attrs: { 'aria-hidden': 'true' } }, '\u{1F4C5}'),
        h('span', null, text),
        h('button', { class: 'ki-notice-x', type: 'button', data: { key: 'notice-x' }, attrs: { 'aria-label': 'Dismiss' }, on: { click: () => { ui.notice = null; renderNotice(); } } }, '\u00d7')) : '');
    }

    // ---- Night ---------------------------------------------------------------------------------

    function specialsByDate() {
      const map = new Map();
      for (const c of view.calendar ?? []) if (validIso(c.iso) && !map.has(c.iso)) map.set(c.iso, c);
      if (view.date.special && !map.has(view.date.iso)) map.set(view.date.iso, { iso: view.date.iso, label: view.date.special, scenarioIds: [] });
      return map;
    }

    function renderNight() {
      const pane = plan.panes.night;
      const key = JSON.stringify([draft.scenarioId, draft.date, view.date.iso, hostedList().map((s) => s.id), view.calendar?.map((c) => c.iso + c.label), ui.scenarios === null]);
      if (sig.night === key) return;
      const firstPaint = sig.night === null;
      sig.night = key;
      const today = view.date.iso;
      const specials = specialsByDate();
      const hosted = hostedList();
      const strip = h('div', { class: 'ki-days', attrs: { role: 'radiogroup', 'aria-label': 'Day' } });
      for (let i = 0; i < DATE_STRIP_DAYS; i++) {
        const iso = addDays(today, i);
        const sp = specials.get(iso);
        const on = iso === draft.date;
        strip.append(h('button', {
          class: ['ki-day', sp ? 'ki-day-special' : ''], type: 'button', data: { key: `day:${iso}` },
          attrs: { role: 'radio', 'aria-checked': String(on), 'aria-label': `${weekdayOf(iso)}, ${monthDay(iso)}${sp ? `, ${sp.label}` : ''}${i === 0 ? ', today' : ''}` },
          on: { click: () => changeDraft((d) => { d.date = iso; }) },
        },
        h('span', { class: 'ki-day-wd' }, i === 0 ? 'Today' : weekdayOf(iso).slice(0, 3)),
        h('span', { class: 'ki-day-n' }, String(new Date(isoTime(iso)).getUTCDate())),
        h('span', { class: 'ki-day-m' }, MONTHS[new Date(isoTime(iso)).getUTCMonth()], sp ? h('span', { class: 'ki-day-star', attrs: { 'aria-hidden': 'true' } }, ' \u2605') : null)));
      }
      const picked = specials.get(draft.date);
      const inDays = daysBetween(today, draft.date);
      const pickedCard = h('div', { class: 'ki-picked', attrs: { 'aria-live': 'polite' } },
        h('div', { class: 'ki-picked-when' }, `${weekdayOf(draft.date)}, ${monthDay(draft.date)}`),
        h('div', { class: 'ki-quiet' }, [
          inDays === 0 ? 'Tonight. Short notice, but people love short notice.' : inDays === 1 ? 'Tomorrow night.' : `In ${inDays} days. Plenty of time for the group chat to spiral.`,
        ]),
        picked ? h('div', null, h('span', { class: 'ki-chip ki-chip-fill' }, `\u2605 ${picked.label}`), ' ', h('span', { class: 'ki-quiet' }, 'A named day: people make the effort.')) : null);
      const dateInput = h('input', {
        class: 'ki-date-input', type: 'date', min: today, value: draft.date, data: { key: 'date-input' },
        attrs: { 'aria-label': 'Pick a later date' },
        on: { change: (e) => { const v = e.target.value; if (validIso(v) && daysBetween(today, v) >= 0) changeDraft((d) => { d.date = v; }); } },
      });
      const upcoming = (view.calendar ?? []).filter((c) => validIso(c.iso) && daysBetween(today, c.iso) >= 0);
      const kinds = hosted.length
        ? h('div', { class: 'ki-kinds', attrs: { role: 'radiogroup', 'aria-label': 'Kind of party' } }, ...hosted.map((sc) => {
          const pal = sc.venue?.palette ?? [];
          return h('button', {
            class: 'ki-kind', type: 'button', data: { key: `kind:${sc.id}` },
            style: { '--ki-a': pal[0] ?? null, '--ki-b': pal[1] ?? pal[0] ?? null },
            attrs: { role: 'radio', 'aria-checked': String(sc.id === draft.scenarioId) },
            on: { click: () => changeDraft((d) => { d.scenarioId = sc.id; }) },
          },
          h('span', { class: 'ki-kind-emoji', attrs: { 'aria-hidden': 'true' } }, sc.venue?.emoji ?? '\u{1F3E0}'),
          h('span', { style: { minWidth: '0' } }, h('div', { class: 'ki-kind-title' }, sc.title), h('div', { class: 'ki-kind-sub' }, `At ${sc.venue?.name ?? 'the house'}`)),
          h('span', { class: 'ki-radio', attrs: { 'aria-hidden': 'true' } }));
        }))
        : h('div', { class: 'ki-empty' }, ui.scenarios === null ? 'Checking what the house can throw\u2026' : 'Nothing to throw yet: the house has no party nights on the books.');
      const tonightHosted = (view.tonight ?? []).filter((o) => o.hosted);
      keepFocus(pane, () => fill(pane, 
        h('div', { class: 'ki-section' }, h('span', null, 'What kind of night')),
        kinds,
        tonightHosted.length && draft.date !== today ? h('div', { class: 'ki-seg-hint' }, `People are already asking about a ${tonightHosted[0].title.toLowerCase()} tonight.`) : null,
        h('div', { class: 'ki-section' }, h('span', null, 'When')),
        strip,
        pickedCard,
        h('label', { class: 'ki-later' }, h('span', null, 'Later'), dateInput),
        upcoming.length ? h('div', { class: 'ki-section' }, h('span', null, 'Coming up')) : null,
        upcoming.length ? h('div', { class: 'ki-coming', attrs: { role: 'radiogroup', 'aria-label': 'Named days' } }, ...upcoming.map((c) => {
          const n = daysBetween(today, c.iso);
          const hostedHere = (c.scenarioIds ?? []).some((id) => hosted.some((sc) => sc.id === id));
          return h('button', {
            class: 'ki-coming-row', type: 'button', data: { key: `special:${c.iso}:${c.label}` },
            attrs: { role: 'radio', 'aria-checked': String(c.iso === draft.date) },
            on: { click: () => { changeDraft((d) => { d.date = c.iso; }); scrollDayIntoView(); } },
          },
          h('span', { class: 'ki-star', attrs: { 'aria-hidden': 'true' } }, '\u2605'),
          h('span', { style: { minWidth: '0' } }, h('b', null, c.label), h('small', null, `${weekdayOf(c.iso).slice(0, 3)}, ${monthDay(c.iso)} \u00b7 ${n === 0 ? 'today' : n === 1 ? 'tomorrow' : `in ${n} days`}`)),
          hostedHere ? h('span', { class: 'ki-chip ki-tone-pink' }, 'Party night') : h('span'));
        })) : null));
      if (firstPaint) requestAnimationFrame(scrollDayIntoView);
    }

    function scrollDayIntoView() {
      const strip = plan.panes?.night?.querySelector('.ki-days');
      const on = strip?.querySelector('[aria-checked="true"]');
      if (strip && on) strip.scrollLeft = Math.max(0, on.offsetLeft - strip.clientWidth / 2 + on.offsetWidth / 2);
    }

    // ---- Guests --------------------------------------------------------------------------------

    function context() {
      const fc = ui.forecast;
      const invited = new Set(draft.invited);
      const answers = new Map();
      if (fc && forecastFresh()) for (const a of ['yes', 'maybe', 'no']) for (const id of fc[a] ?? []) answers.set(id, a);
      else if (fc) for (const a of ['yes', 'maybe', 'no']) for (const id of fc[a] ?? []) if (invited.has(id)) answers.set(id, a);
      return {
        fc, invited, answers, couples: couplesBy(view), bridge: bridgeOf(view), owner: ownerOf(view),
        home: homeGroupOf(view), player: view.player.id,
      };
    }

    // One short sentence on why this person would (not) come, or what inviting them would do.
    function hintFor(c, cx) {
      const name = (id) => (id === cx.player ? 'you' : nameOf(view, id));
      const on = cx.invited.has(c.id);
      const mine = cx.couples.get(c.id) ?? [];
      const rel = c.rel;
      if (rel?.status === 'beef') return { text: 'Has beef with you. Do not expect a yes.', tone: 'bad' };
      const beef = mine.find((x) => x.status === 'beef' && x.other !== cx.player && cx.invited.has(x.other));
      if (beef) return { text: `Has beef with ${name(beef.other)}${on ? '' : ', who is on the list'}`, tone: 'bad' };
      for (const k of cx.fc?.conflicts ?? []) {
        if (k.a !== c.id && k.b !== c.id) continue;
        const other = k.a === c.id ? k.b : k.a;
        if (!cx.invited.has(other) && other !== cx.player) continue;
        if (k.kind === 'beef' && other !== cx.player) return { text: `Has beef with ${name(other)}`, tone: 'bad' };
        if (k.kind === 'exes') return { text: other === cx.player ? 'Your ex. Awkward.' : `${cap(name(other))} is an ex`, tone: 'warn' };
        if (k.kind === 'cross_group') return { text: `Does not get along with ${name(other)}`, tone: 'warn' };
      }
      const ex = mine.find((x) => x.status === 'exes' && x.other !== cx.player && cx.invited.has(x.other));
      if (ex) return { text: `${nameOf(view, ex.other)} is an ex${on ? '' : ' and is on the list'}`, tone: 'warn' };
      const namesake = guestsOf(view).find((o) => o.id !== c.id && o.name === c.name && cx.invited.has(o.id));
      if (namesake) return { text: on ? `The other ${c.name} is coming too` : `The other ${c.name} is already invited`, tone: 'dim' };
      if (c.group !== cx.home && cx.bridge && cx.bridge !== cx.player && cx.bridge !== c.id) {
        const bridgeName = nameOf(view, cx.bridge);
        if (!cx.invited.has(cx.bridge)) return { text: `Comes if ${bridgeName} comes`, tone: 'warn' };
        if (cx.answers.get(cx.bridge) === 'no') return { text: `${bridgeName} is out, so probably not`, tone: 'warn' };
        return { text: `${bridgeName} is in, so maybe`, tone: 'good' };
      }
      if (c.id === cx.bridge && cx.bridge !== cx.player) {
        const theirs = guestsOf(view).filter((o) => o.group !== cx.home && cx.invited.has(o.id)).length;
        if (theirs) return { text: on ? `Brings the other crew (${theirs} invited)` : `The other crew comes if they come`, tone: on ? 'good' : 'warn' };
      }
      const pair = mine.find((x) => (x.status === 'dating' || x.status === 'talking') && x.other !== cx.player);
      if (pair && cx.invited.has(pair.other)) return { text: `Comes as a pair with ${nameOf(view, pair.other)}`, tone: 'good' };
      if (pair && on) return { text: `Usually comes with ${nameOf(view, pair.other)}`, tone: 'dim' };
      if (rel?.status === 'dating') return { text: 'Obviously coming', tone: 'pink' };
      if (rel?.status === 'exes') return { text: 'Your ex. Could go either way.', tone: 'warn' };
      if (!on && (rel?.trust ?? 0) >= 75) return { text: 'You two are close. Easy yes.', tone: 'good' };
      return null;
    }

    function tipsFor(cx) {
      const tips = [];
      const people = guestsOf(view);
      const name = (id) => nameOf(view, id);
      const trustOf = (id) => personOf(view, id).rel?.trust ?? 0;
      if (!cx.invited.size) {
        const house = people.filter((c) => c.isResident);
        if (house.length) tips.push({ key: 'house', tone: 'good', kind: 'Start here', ids: house.map((c) => c.id), text: `The house: ${plural(house.length, 'person', 'people')} who live here anyway.`, label: 'Add them', add: house.map((c) => c.id) });
      }
      for (const k of cx.fc?.conflicts ?? []) {
        if (tips.length >= 5) break;
        if (k.kind !== 'beef' && k.kind !== 'exes') continue;
        if (!cx.invited.has(k.a) && k.a !== cx.player) continue;
        if (!cx.invited.has(k.b) && k.b !== cx.player) continue;
        if (k.a === cx.player || k.b === cx.player) {
          const other = k.a === cx.player ? k.b : k.a;
          tips.push({ key: `you:${other}`, tone: 'bad', kind: 'Heads up', ids: [other], text: k.kind === 'beef' ? `${name(other)} has beef with you and will probably skip it.` : `${name(other)} is your ex. Bold move.`, label: `Drop ${name(other)}`, remove: [other] });
        } else {
          const drop = trustOf(k.a) <= trustOf(k.b) ? k.a : k.b;
          tips.push({ key: `conflict:${k.a}:${k.b}`, tone: 'bad', kind: k.kind === 'beef' ? 'Beef' : 'Exes', ids: [k.a, k.b], text: `${cap(k.text)}. One of them stays home, or it gets loud.`, label: `Drop ${name(drop)}`, remove: [drop] });
        }
      }
      const theirs = people.filter((c) => c.group !== cx.home && cx.invited.has(c.id));
      if (theirs.length && cx.bridge && cx.bridge !== cx.player && !cx.invited.has(cx.bridge)) {
        tips.push({ key: 'bridge', tone: 'warn', kind: 'The other crew', ids: [cx.bridge, ...theirs.slice(0, 2).map((c) => c.id)], text: `${groupLabel(view, theirs[0].group)} comes if ${name(cx.bridge)} comes.`, label: `Add ${name(cx.bridge)}`, add: [cx.bridge] });
      }
      for (const c of people) {
        if (tips.length >= 6) break;
        if (!cx.invited.has(c.id)) continue;
        const pair = (cx.couples.get(c.id) ?? []).find((x) => (x.status === 'dating' || x.status === 'talking') && x.other !== cx.player && !cx.invited.has(x.other) && people.some((p) => p.id === x.other));
        if (pair) tips.push({ key: `pair:${pair.other}`, tone: 'good', kind: 'A pair', ids: [c.id, pair.other], text: `${name(c.id)} is coming. ${name(pair.other)} usually tags along.`, label: `Add ${name(pair.other)}`, add: [pair.other] });
      }
      const nos = (cx.fc?.no ?? []).filter((id) => cx.invited.has(id) && forecastFresh());
      if (nos.length && tips.length < 6) {
        tips.push({ key: 'nos', tone: 'warn', kind: 'Long shots', ids: nos.slice(0, 3), text: nos.length === 1 ? `${name(nos[0])} probably will not come. Fewer names, calmer owner.` : `${plural(nos.length, 'person', 'people')} on the list probably will not come.`, label: nos.length === 1 ? `Drop ${name(nos[0])}` : 'Drop them', remove: nos });
      }
      if (cx.invited.size > 18 && cx.owner !== cx.player && tips.length < 6) {
        tips.push({ key: 'big', tone: 'warn', kind: 'Big list', ids: cx.owner ? [cx.owner] : [], text: `More than 18 names makes ${cx.owner ? name(cx.owner) : 'the owner'} nervous.` });
      }
      const close = people.filter((c) => !cx.invited.has(c.id) && (c.rel?.trust ?? 0) >= 75 && c.rel?.status !== 'beef').sort((a, b) => b.rel.trust - a.rel.trust).slice(0, 2);
      for (const c of close) if (tips.length < 6) tips.push({ key: `close:${c.id}`, tone: 'good', kind: 'Easy yes', ids: [c.id], text: `${name(c.id)} would come in a heartbeat.`, label: `Add ${name(c.id)}`, add: [c.id] });
      if (cx.invited.size === people.length) tips.unshift({ key: 'all', tone: 'warn', kind: 'Everyone', ids: [], text: 'That is literally everyone you know. Respect.' });
      return tips.slice(0, 6);
    }

    function setInvited(ids, on) {
      changeDraft((d) => {
        const set = new Set(d.invited);
        for (const id of ids) if (on) set.add(id); else set.delete(id);
        d.invited = guestsOf(view).map((c) => c.id).filter((id) => set.has(id));
      });
    }

    function guestGroups(cx) {
      const people = guestsOf(view);
      const out = [];
      const house = people.filter((c) => c.isResident);
      const crew = people.filter((c) => !c.isResident && c.group === cx.home);
      if (house.length) out.push({ id: 'house', title: 'The house', people: house, pet: petOf(view) });
      if (crew.length) out.push({ id: 'crew', title: 'The crew', people: crew });
      for (const g of [...new Set(people.filter((c) => !c.isResident && c.group !== cx.home).map((c) => c.group))]) {
        out.push({ id: `g:${g}`, title: groupLabel(view, g), people: people.filter((c) => !c.isResident && c.group === g) });
      }
      for (const g of out) g.people.sort((a, b) => (b.rel?.trust ?? 0) - (a.rel?.trust ?? 0) || a.displayName.localeCompare(b.displayName));
      return out;
    }

    function guessChip(answer) {
      if (!answer) return h('span', { class: 'ki-chip ki-tone-dim ki-guess', attrs: { title: 'Working it out' } }, '\u2026');
      const a = ANSWER[answer];
      return h('span', { class: `ki-chip ki-tone-${a.tone} ki-guess` }, a.guess);
    }

    function guestRow(c, cx) {
      const on = cx.invited.has(c.id);
      const st = standing(c.rel);
      const hint = hintFor(c, cx);
      const answer = on ? cx.answers.get(c.id) : null;
      return h('button', {
        class: 'ki-guest', type: 'button', data: { key: `guest:${c.id}` },
        attrs: { role: 'checkbox', 'aria-checked': String(on), 'aria-label': `${c.displayName}. ${st.word}${hint ? `. ${hint.text}` : ''}${answer ? `. ${ANSWER[answer].guess}` : ''}` },
        on: { click: () => setInvited([c.id], !on) },
      },
      h('span', { class: 'ki-check', attrs: { 'aria-hidden': 'true' } }),
      avatar(c, { size: 40, title: false }),
      h('span', { class: 'ki-guest-main' },
        h('span', { class: 'ki-guest-name' }, c.displayName),
        h('span', { class: 'ki-guest-sub' },
          h('span', { class: 'ki-trust', attrs: { 'aria-hidden': 'true' } }, h('i', { style: { width: `${clamp100(st.trust)}%` } })),
          h('span', { class: `ki-tone-${st.tone}` }, st.word)),
        hint ? h('span', { class: `ki-hint ki-tone-${hint.tone}` }, hint.text) : null),
      on ? guessChip(answer) : h('span'));
    }

    function renderGuests() {
      if (current !== 'plan' || ui.step !== 'guests') return;
      const cx = context();
      const q = ui.query.trim().toLowerCase();
      const key = JSON.stringify([draft.invited, q, cx.fc?.yes, cx.fc?.maybe, cx.fc?.no, cx.fc?.conflicts?.map((k) => k.a + k.b + k.kind), forecastFresh(),
        guestsOf(view).map((c) => `${c.id}:${c.rel?.trust}:${c.rel?.status}:${c.rel?.tension >= 45}`), view.couples?.map((c) => c.a + c.b + c.status), cx.bridge, cx.owner]);
      if (sig.guests === key) return;
      sig.guests = key;
      const tips = q ? [] : tipsFor(cx);
      keepFocus(plan.tips, () => fill(plan.tips, ...tips.map((t) => h('div', { class: ['ki-tip', `ki-tip-${t.tone}`], attrs: { role: 'listitem' } },
        h('div', { class: 'ki-tip-faces' }, t.ids.length ? avatarStack(t.ids.map((id) => personOf(view, id)), { size: 28, max: 3 }) : h('span', { attrs: { 'aria-hidden': 'true' } }, '\u{1F389}'), h('span', { class: 'ki-tip-kind' }, t.kind)),
        h('div', { class: 'ki-tip-text' }, t.text),
        t.label ? h('button', {
          class: ['ki-mini-btn', t.add ? 'ki-mini-btn-accent' : ''], type: 'button', data: { key: `tip:${t.key}` },
          on: { click: () => setInvited(t.add ?? t.remove, Boolean(t.add)) },
        }, t.label) : h('span')))));
      plan.tips.hidden = !tips.length;
      const groups = guestGroups(cx);
      const match = (c) => !q || `${c.displayName} ${c.name}`.toLowerCase().includes(q);
      const nodes = [];
      for (const g of groups) {
        const shown = g.people.filter(match);
        if (!shown.length) continue;
        const picked = g.people.filter((c) => cx.invited.has(c.id)).length;
        const all = picked === g.people.length;
        nodes.push(h('div', { class: 'ki-section' },
          h('span', null, `${g.title} \u00b7 ${picked}/${g.people.length}`),
          h('button', {
            class: 'ki-group-all', type: 'button', data: { key: `all:${g.id}` },
            attrs: { 'aria-label': all ? `Clear ${g.title}` : `Invite all of ${g.title}` },
            on: { click: () => setInvited(g.people.map((c) => c.id), !all) },
          }, all ? 'Clear' : 'Invite all')));
        for (const c of shown) nodes.push(guestRow(c, cx));
        if (g.pet && match(g.pet)) {
          nodes.push(h('div', { class: 'ki-pet' }, h('span', { attrs: { 'aria-hidden': 'true' } }, '\u{1F43E}'), avatar(g.pet, { size: 40, title: false }),
            h('span', null, h('b', null, g.pet.displayName), 'Lives here. Coming whether you invite them or not.')));
        }
      }
      if (!nodes.length) nodes.push(h('div', { class: 'ki-empty' }, `Nobody called \u201c${ui.query.trim()}\u201d. Invite them in real life first.`));
      if (!q && !cx.invited.size) nodes.unshift(h('div', { class: 'ki-empty' }, 'The list is empty. A party of one is just a Tuesday.'));
      keepFocus(plan.groups, () => fill(plan.groups, ...nodes));
    }

    // ---- Setup ---------------------------------------------------------------------------------

    function renderSetup() {
      const pane = plan.panes.setup;
      const key = JSON.stringify([draft.openness, draft.extras, draft.supplies, draft.neighborsWarned]);
      if (sig.setup === key) return;
      sig.setup = key;
      const supply = SUPPLIES.find((s) => s.id === draft.supplies);
      keepFocus(pane, () => fill(pane, 
        h('div', { class: 'ki-section' }, h('span', null, 'Who gets in')),
        h('div', { class: 'ki-options', attrs: { role: 'radiogroup', 'aria-label': 'Who gets in' } }, ...OPENNESS.map((o) => h('button', {
          class: 'ki-option', type: 'button', data: { key: `open:${o.id}` },
          attrs: { role: 'radio', 'aria-checked': String(draft.openness === o.id) },
          on: { click: () => changeDraft((d) => { d.openness = o.id; }) },
        }, h('span', { class: 'ki-option-icon', attrs: { 'aria-hidden': 'true' } }, o.icon), h('span', { style: { minWidth: '0' } }, h('b', null, o.label), h('small', null, o.hint)), h('span', { class: 'ki-radio', attrs: { 'aria-hidden': 'true' } })))),
        h('div', { class: 'ki-section' }, h('span', null, 'Extras'), h('span', null, draft.extras.length ? `${draft.extras.length} on` : 'none')),
        h('div', { class: 'ki-extras' }, ...EXTRAS.map((e) => {
          const on = draft.extras.includes(e.id);
          return h('button', {
            class: 'ki-extra', type: 'button', data: { key: `extra:${e.id}` },
            attrs: { 'aria-pressed': String(on), 'aria-label': `${e.label} ${e.where}. ${e.hint}` },
            on: { click: () => changeDraft((d) => { d.extras = on ? d.extras.filter((x) => x !== e.id) : EXTRAS.map((x) => x.id).filter((x) => x === e.id || d.extras.includes(x)); }) },
          }, h('span', { class: 'ki-extra-icon', attrs: { 'aria-hidden': 'true' } }, e.icon), h('b', null, `${e.label} `, h('span', { class: 'ki-tone-dim', style: { fontWeight: '500' } }, e.where)), h('small', null, e.hint), h('span', { class: 'ki-extra-tick', attrs: { 'aria-hidden': 'true' } }));
        })),
        h('div', { class: 'ki-section' }, h('span', null, 'Drinks')),
        h('div', { class: 'ki-seg', attrs: { role: 'radiogroup', 'aria-label': 'Drinks' } }, ...SUPPLIES.map((s) => h('button', {
          class: 'ki-seg-btn', type: 'button', data: { key: `supply:${s.id}` },
          attrs: { role: 'radio', 'aria-checked': String(draft.supplies === s.id) },
          on: { click: () => changeDraft((d) => { d.supplies = s.id; }) },
        }, h('span', { attrs: { 'aria-hidden': 'true' } }, s.icon), s.label))),
        h('div', { class: 'ki-seg-hint' }, supply?.hint ?? ''),
        h('div', { class: 'ki-section' }, h('span', null, 'Next door')),
        h('button', {
          class: 'ki-switch-row', type: 'button', data: { key: 'neighbors' },
          attrs: { role: 'switch', 'aria-checked': String(draft.neighborsWarned) },
          on: { click: () => changeDraft((d) => { d.neighborsWarned = !d.neighborsWarned; }) },
        }, h('span', { class: 'ki-option-icon', attrs: { 'aria-hidden': 'true' } }, '\u{1F3E1}'),
        h('span', { style: { minWidth: '0' } }, h('b', null, 'Warn the neighbors'), h('small', null, draft.neighborsWarned ? 'Done. A knock and a promise buy some patience.' : 'A heads-up takes the edge off the heat.')),
        h('span', { class: 'ki-switch', attrs: { 'aria-hidden': 'true' } }))));
    }

    // ---- the forecast ----------------------------------------------------------------------------

    function ownerBlock(mood, approval = null) {
      const owner = ownerOf(view);
      const isPlayer = owner === view.player.id;
      if (isPlayer) {
        return h('div', { class: 'ki-owner' }, h('span', { class: 'ki-house-icon', attrs: { 'aria-hidden': 'true' } }, '\u{1F3E0}'),
          h('div', null, h('div', { class: 'ki-owner-head' }, h('b', null, 'Your house'), h('span', { class: 'ki-chip ki-tone-good' }, 'Your call')),
            h('div', { class: 'ki-owner-say' }, 'Nobody to ask. Whatever happens, it happens at your place.')));
      }
      const who = owner ? nameOf(view, owner) : 'The owner';
      const moods = {
        fine: { chip: 'Fine with it', tone: 'good', say: owner ? `${who} is good with it. The house is calm enough.` : 'The house is calm enough. Whoever owns it will be fine with this.' },
        wary: { chip: 'Wary', tone: 'warn', say: `${who} will say yes on one condition: one warning from next door and it is over.` },
        no: { chip: 'Will say no', tone: 'bad', say: `${who} is going to say no. The house needs to cool off first.` },
      };
      const m = moods[mood] ?? moods.fine;
      return h('div', { class: 'ki-owner' },
        owner ? avatar(personOf(view, owner), { size: 40 }) : h('span', { class: 'ki-house-icon', attrs: { 'aria-hidden': 'true' } }, '\u{1F3E0}'),
        h('div', { style: { minWidth: '0', display: 'grid' } },
          h('div', { class: 'ki-owner-head' }, h('b', null, owner ? `${who}\u2019s call` : 'The owner\u2019s call'), h('span', { class: `ki-chip ki-tone-${m.tone}` }, approval ? { fine: 'Said yes', wary: 'Yes, but\u2026', no: 'Said no' }[approval.answer] ?? m.chip : m.chip)),
          approval?.text ? h('div', { class: 'ki-bubble' }, approval.text) : h('div', { class: 'ki-owner-say' }, m.say)));
    }

    function whoList(title, ids, tone, cx, answers = null) {
      if (!ids.length) return null;
      return h('div', { class: 'ki-list' },
        h('div', { class: 'ki-who-head' }, h('span', { class: `ki-tone-${tone}` }, title), h('span', { class: 'ki-tone-dim' }, String(ids.length))),
        ...ids.map((id) => {
          const c = personOf(view, id);
          const hint = answers?.get(id) ?? hintFor(c, cx);
          return h('div', { class: 'ki-person' }, avatar(c, { size: 34 }), h('span', { style: { minWidth: '0' } }, h('b', null, c.displayName), hint ? h('small', { class: `ki-tone-${hint.tone ?? 'dim'}` }, hint.text) : null));
        }));
    }

    function conflictsCard(fc) {
      const list = fc?.conflicts ?? [];
      return h('div', { class: 'ki-card' },
        h('div', { class: 'ki-who-head' }, h('span', null, 'Trouble on the list'), h('span', { class: list.length ? 'ki-tone-bad' : 'ki-tone-good' }, list.length ? String(list.length) : 'none')),
        list.length ? h('div', { class: 'ki-list' }, ...list.map((k) => h('div', { class: 'ki-item' }, h('span', { attrs: { 'aria-hidden': 'true' } }, CONFLICT_ICON[k.kind] ?? '\u26A0\u{FE0F}'), h('span', null, `${cap(k.text)}.`))))
          : h('div', { class: 'ki-quiet' }, 'No beef on this list. Enjoy it while it lasts.'));
    }

    function notesCard(fc) {
      const notes = fc?.notes ?? [];
      if (!notes.length) return null;
      return h('div', { class: 'ki-card' },
        h('div', { class: 'ki-who-head' }, h('span', null, 'Worth knowing')),
        h('div', { class: 'ki-list' }, ...notes.map((n) => h('div', { class: 'ki-item' }, h('span', { attrs: { 'aria-hidden': 'true' } }, '\u2022'), h('span', null, n)))));
    }

    function setHero(fc, invitedCount) {
      const yes = fc?.yes?.length ?? 0;
      const maybe = fc?.maybe?.length ?? 0;
      const no = fc?.no?.length ?? 0;
      const expected = fc?.expected ?? 0;
      const walk = Math.max(0, expected - yes - Math.round(maybe / 2));
      plan.heroN.textContent = `~${expected}`;
      fill(plan.heroLabel, h('b', null, expected === 1 ? 'guest expected' : 'guests expected'), h('span', null, `${plural(invitedCount, 'invite')} out of ${guestsOf(view).length} people you know`));
      const parts = [yes, maybe, walk, no];
      const total = parts.reduce((a, b) => a + b, 0);
      [...plan.split.children].forEach((el, i) => { el.style.flexGrow = String(parts[i]); el.style.flexBasis = '0'; el.style.display = parts[i] ? '' : 'none'; });
      plan.split.style.opacity = total ? '1' : '0.4';
      const legend = [
        ['var(--ki-good)', `${yes} likely`], ['var(--ki-warn)', `${maybe} maybe`],
        walk ? ['var(--ki-teal)', `+${walk} walk-in${walk === 1 ? '' : 's'}`] : null, ['var(--ki-bad)', `${no} unlikely`],
      ].filter(Boolean);
      fill(plan.legend, ...legend.map(([color, label]) => h('span', null, h('i', { style: { background: color } }), label)));
    }

    function renderForecastPane() {
      const fc = ui.forecast;
      const cx = context();
      const key = JSON.stringify([fc, draft, forecastFresh(), ownerOf(view), bridgeOf(view)]);
      if (sig.forecast === key) return;
      sig.forecast = key;
      setHero(fc, draft.invited.length);
      if (fc) {
        const quiet = !plan.bigSeen;
        plan.big.vibe.set(fc.vibe, vibeWords(fc.vibe), quiet);
        plan.big.drama.set(fc.dramaRisk, dramaWords(fc.dramaRisk, fc.conflicts?.length ?? 0), quiet);
        plan.big.heat.set(fc.heatRisk, heatWords(fc.heatRisk), quiet);
        plan.bigSeen = true;
      }
      const s = scenarioOf(draft.scenarioId);
      const extras = draft.extras.map((id) => EXTRAS.find((e) => e.id === id)).filter(Boolean);
      const open = OPENNESS.find((o) => o.id === draft.openness);
      const supply = SUPPLIES.find((x) => x.id === draft.supplies);
      const who = fc ? h('div', { class: 'ki-card' },
        h('div', { class: 'ki-who-head' }, h('span', null, 'Who is likely')),
        whoList('Likely', (fc.yes ?? []).filter((id) => cx.invited.has(id)), 'good', cx),
        whoList('Maybe', (fc.maybe ?? []).filter((id) => cx.invited.has(id)), 'warn', cx),
        whoList('Unlikely', (fc.no ?? []).filter((id) => cx.invited.has(id)), 'bad', cx),
        !draft.invited.length ? h('div', { class: 'ki-quiet' }, draft.openness === 'posted' ? 'Nobody invited, but it is posted. Strangers it is.' : 'Nobody is on the list yet. Go to Guests and pick some people.') : null) : null;
      keepFocus(plan.fcRest, () => fill(plan.fcRest, 
        h('div', { class: 'ki-card' }, ownerBlock(fc?.ownerMood ?? 'fine')),
        conflictsCard(fc),
        notesCard(fc),
        who,
        h('div', { class: 'ki-card' },
          h('div', { class: 'ki-who-head' }, h('span', null, 'The plan'), h('button', { class: 'ki-link', type: 'button', data: { key: 'edit-setup' }, on: { click: () => goStep('setup') } }, 'Change')),
          h('div', { class: 'ki-summary' },
            h('span', { class: 'ki-chip' }, `${s.venue?.emoji ?? '\u{1F3E0}'} ${s.title}`),
            h('span', { class: 'ki-chip' }, `${weekdayOf(draft.date).slice(0, 3)}, ${monthDay(draft.date)}`),
            h('span', { class: 'ki-chip' }, `${open.icon} ${open.label}`),
            ...extras.map((e) => h('span', { class: 'ki-chip' }, `${e.icon} ${e.label}`)),
            h('span', { class: 'ki-chip' }, `${supply.icon} ${supply.label}`),
            h('span', { class: 'ki-chip' }, draft.neighborsWarned ? '\u{1F3E1} Neighbors warned' : '\u{1F3E1} Neighbors not warned')))));
    }

    function renderBusy() {
      if (current !== 'plan' || !plan.dock) return;
      plan.dock.classList.toggle('ki-busy', ui.previewBusy);
    }

    function renderDock() {
      if (current !== 'plan') return;
      renderBusy();
      const fc = ui.forecast;
      const onForecast = ui.step === 'forecast';
      plan.dockTop.hidden = false;
      plan.count.hidden = onForecast;
      plan.dockMeterRow.hidden = onForecast;
      plan.cta.classList.toggle('ki-cta-wide', onForecast);
      const expected = fc?.expected ?? 0;
      plan.countN.textContent = `~${expected}`;
      if (plan.lastExpected !== null && plan.lastExpected !== expected && fc) {
        const d = expected - plan.lastExpected;
        plan.countDelta.textContent = `${d > 0 ? '+' : '\u2212'}${Math.abs(d)}`;
        plan.countDelta.className = `ki-delta ${d > 0 ? 'ki-delta-good' : 'ki-delta-bad'}`;
        void plan.countDelta.offsetWidth;
        plan.countDelta.classList.add('ki-delta-on');
      }
      if (fc) plan.lastExpected = expected;
      const likely = (fc?.yes ?? []).filter((id) => draft.invited.includes(id));
      fill(plan.countLabel, h('b', null, 'expected'), h('span', null, `${likely.length} likely \u00b7 ${fc?.maybe?.length ?? 0} maybe`));
      const facesKey = likely.slice(0, 4).join(',');
      if (plan.faces.dataset.ids !== facesKey) {
        plan.faces.dataset.ids = facesKey;
        fill(plan.faces, likely.length ? avatarStack(likely.map((id) => personOf(view, id)), { size: 24, max: 3 }) : '');
      }
      const quiet = !plan.dockSeen;
      if (fc) {
        plan.dockMeters.vibe.set(fc.vibe, undefined, quiet);
        plan.dockMeters.drama.set(fc.dramaRisk, undefined, quiet);
        plan.dockMeters.heat.set(fc.heatRisk, undefined, quiet);
        plan.dockSeen = true;
      }

      // The one strip of bad news worth seeing everywhere.
      const owner = ownerOf(view);
      const who = owner && owner !== view.player.id ? nameOf(view, owner) : 'The owner';
      let strip = null;
      if (ui.sendError) strip = h('div', { class: 'ki-strip ki-strip-bad', attrs: { role: 'alert' } }, h('span', { attrs: { 'aria-hidden': 'true' } }, '\u26D4'), ui.sendError);
      else if (ui.previewError) strip = h('div', { class: 'ki-strip ki-strip-bad', attrs: { role: 'alert' } }, h('span', { attrs: { 'aria-hidden': 'true' } }, '\u26A0\u{FE0F}'), ui.previewError.code === 'network' ? 'Lost the server. The forecast will catch up.' : cap(ui.previewError.message ?? 'The forecast failed.'));
      else if (fc?.ownerMood === 'no' && owner !== view.player.id) strip = h('div', { class: 'ki-strip ki-strip-bad' }, h('span', { attrs: { 'aria-hidden': 'true' } }, '\u{1F6AB}'), `${who} is going to say no right now.`);
      else if (fc?.ownerMood === 'wary' && owner !== view.player.id) strip = h('div', { class: 'ki-strip ki-strip-warn' }, h('span', { attrs: { 'aria-hidden': 'true' } }, '\u{1F62C}'), `${who} is wary: one warning from next door ends it.`);
      const stripKey = strip ? strip.textContent : '';
      if (plan.strip.dataset.text !== stripKey) {
        plan.strip.dataset.text = stripKey;
        fill(plan.strip, strip ?? '');
      }

      const i = STEPS.findIndex((s) => s.id === ui.step);
      if (!onForecast) {
        plan.cta.disabled = false;
        plan.cta.textContent = `${STEPS[i + 1].label} \u203A`;
        plan.cta.classList.remove('ki-cta-risky');
        plan.cta.setAttribute('aria-label', `Next: ${STEPS[i + 1].label}`);
        return;
      }
      const n = draft.invited.length;
      const empty = !n && draft.openness !== 'posted';
      const risky = fc?.ownerMood === 'no' && owner !== view.player.id;
      plan.cta.disabled = ui.sending || empty || !draft.scenarioId;
      plan.cta.classList.toggle('ki-cta-risky', risky && !plan.cta.disabled);
      plan.cta.textContent = ui.sending ? 'Sending\u2026' : empty ? 'Invite someone first' : !draft.scenarioId ? 'Pick a kind of night' : risky ? `Ask ${who === 'The owner' ? 'anyway' : `${who} anyway`}` : n ? `Send ${plural(n, 'invite')}` : 'Post it';
      plan.cta.removeAttribute('aria-label');
    }

    // ==== the status of a sent plan ===============================================================

    const st = {};

    function buildStatus() {
      st.scroll = h('div', { class: 'ki-scroll', style: { position: 'relative', flex: '1 1 auto', minHeight: '0', inset: 'auto' } });
      st.backBtn = h('button', { class: 'ki-back', type: 'button', data: { key: 'status-back' }, hidden: true, attrs: { 'aria-label': 'Back to the party that is on now' }, on: { click: () => leaveEditor() } }, '\u2039');
      st.head = h('div', { class: 'ki-head' }, h('div', { class: 'ki-title-row' }, st.backBtn, h('h1', { class: 'ki-title' }, 'Your party')));
      st.actions = h('div', { class: 'ki-actions' });
      st.top = h('div');
      st.list = h('div');
      st.rest = h('div');
      st.scroll.append(st.top, st.list, st.rest);
      shell.append(st.head, st.scroll, st.actions);
      ui.shownRsvps = null;
    }

    function threadOf(p) {
      return (view.threads ?? []).find((t) => t.id === `plan:${p.id}`) ?? null;
    }

    // Each person's own answer, from the plan chat.
    function linesBy(thread) {
      const map = new Map();
      for (const m of thread?.messages ?? []) if (!m.system && m.from && m.from !== view.player.id && !map.has(m.from)) map.set(m.from, m);
      return map;
    }

    function renderStatus() {
      const p = view.party;
      if (!p) return;
      st.backBtn.hidden = !ui.planNext;
      const thread = threadOf(p);
      const key = JSON.stringify([p, thread?.messages?.length, thread?.unread, view.date.iso, Boolean(view.scenario), ui.statusError, ui.acting, ownerOf(view)]);
      if (sig.status === key) return;
      sig.status = key;
      learnFromParty(view);
      const refused = p.status === 'refused';
      const today = view.date.iso;
      const s = scenarioOf(p.plan.scenarioId);
      const pal = s.venue?.palette ?? [];
      const invited = p.plan.invited ?? [];
      const answered = new Map(p.rsvps.map((r) => [r.id, r]));
      const counts = { yes: 0, maybe: 0, no: 0 };
      for (const r of p.rsvps) if (counts[r.answer] !== undefined) counts[r.answer] += 1;
      const waiting = invited.filter((id) => !answered.has(id));
      const open = OPENNESS.find((o) => o.id === p.plan.openness);
      const extras = (p.plan.extras ?? []).map((id) => EXTRAS.find((e) => e.id === id)).filter(Boolean);
      const isDay = p.plan.date === today;

      const hero = h('div', { class: ['ki-party', refused ? 'ki-party-refused' : ''], style: { '--ki-a': pal[0] ?? null, '--ki-b': pal[1] ?? pal[0] ?? null } },
        h('div', { class: 'ki-party-top' },
          h('span', { class: 'ki-party-emoji', attrs: { 'aria-hidden': 'true' } }, refused ? '\u{1F6AB}' : s.venue?.emoji ?? '\u{1F389}'),
          h('div', { style: { minWidth: '0' } },
            h('div', { class: 'ki-party-title' }, s.title),
            h('div', { class: 'ki-party-when' }, `${weekdayOf(p.plan.date)}, ${monthDay(p.plan.date)} \u00b7 at ${s.venue?.name ?? 'the house'}`))),
        h('div', { class: 'ki-party-chips' },
          refused ? h('span', { class: 'ki-chip' }, 'Not happening') : h('span', { class: 'ki-chip ki-chip-fill' }, countdown(p.plan.date, today)),
          h('span', { class: 'ki-chip' }, `${open?.icon ?? ''} ${open?.label ?? ''}`),
          ...extras.map((e) => h('span', { class: 'ki-chip' }, `${e.icon} ${e.label}`))));

      const ownerCard = h('div', { class: 'ki-card' }, ownerBlock(p.approval?.answer ?? 'fine', p.approval));
      const top = [hero, ownerCard];
      if (refused) {
        const why = (p.forecast?.notes ?? []).find((n) => /say no|cool off/.test(n));
        top.push(h('div', { class: 'ki-card' },
          h('div', { class: 'ki-who-head' }, h('span', null, 'No invites went out')),
          h('div', { class: 'ki-quiet' }, why ?? 'Nobody heard about it, which is a mercy.'),
          h('div', { class: 'ki-quiet' }, 'Let the house cool off, warn the neighbors, keep the list small, then ask again.')));
      } else {
        top.push(h('div', { class: 'ki-card' },
          h('div', { class: 'ki-counts' },
            h('div', { class: 'ki-tile' }, h('b', { class: 'ki-tone-good' }, String(counts.yes)), h('span', null, 'Going')),
            h('div', { class: 'ki-tile' }, h('b', { class: 'ki-tone-warn' }, String(counts.maybe)), h('span', null, 'Maybe')),
            h('div', { class: 'ki-tile' }, h('b', { class: 'ki-tone-bad' }, String(counts.no)), h('span', null, "Can't")),
            h('div', { class: 'ki-tile' }, h('b', null, String(waiting.length)), h('span', null, 'Waiting'))),
          h('div', { class: 'ki-progress', attrs: { role: 'progressbar', 'aria-label': 'Answers in', 'aria-valuemin': '0', 'aria-valuemax': String(invited.length), 'aria-valuenow': String(p.rsvps.length) } },
            h('i', { style: { width: `${invited.length ? Math.round((p.rsvps.length / invited.length) * 100) : 0}%` } })),
          h('div', { class: 'ki-quiet' }, !invited.length ? 'Nobody was invited. It is up on the feed for whoever shows.'
            : waiting.length ? `${p.rsvps.length} of ${invited.length} answered. ~${p.forecast?.expected ?? 0} expected so far.`
              : `Everyone has answered. ~${p.forecast?.expected ?? 0} expected.`)));
        if (thread) {
          const last = (thread.messages ?? []).filter((m) => !m.system).at(-1);
          top.push(h('button', {
            class: 'ki-chat-link', type: 'button', data: { key: 'open-chat' },
            attrs: { 'aria-label': `Open the plan chat, ${thread.name}${thread.unread ? `, ${thread.unread} unread` : ''}` },
            on: { click: () => ctx.openApp?.('chat', { threadId: thread.id }) },
          }, h('span', { class: 'ki-house-icon', attrs: { 'aria-hidden': 'true' } }, '\u{1F4AC}'),
          h('span', { style: { minWidth: '0' } }, h('b', null, thread.name), h('small', null, last ? `${nameOf(view, last.from)}: ${last.text}` : 'The plan chat')),
          thread.unread ? h('span', { class: 'ki-unread' }, thread.unread > 99 ? '99+' : String(thread.unread)) : h('span', { class: 'ki-chev', attrs: { 'aria-hidden': 'true' } }, '\u203A')));
        }
      }
      keepFocus(st.top, () => fill(st.top, ...top));

      // The RSVPs: answers in the order they came, then everyone still thinking about it.
      if (!refused) {
        const lines = linesBy(thread);
        const firstPaint = ui.shownRsvps === null;
        const shown = ui.shownRsvps ?? new Set();
        const rows = [];
        const ordered = [...p.rsvps].reverse();
        for (const r of ordered) {
          const c = personOf(view, r.id);
          const a = ANSWER[r.answer] ?? ANSWER.maybe;
          const isNew = !ui.seenAtOpen.has(r.id);
          const animate = !firstPaint && !shown.has(r.id) && !reducedMotion();
          const line = lines.get(r.id);
          const why = r.reason === 'special' ? `Not missing ${whenWords(p.plan.date, today) === 'Tonight' ? 'tonight' : 'it'}` : REASON[r.reason] ?? null;
          rows.push(h('div', { class: ['ki-rsvp', isNew ? 'ki-rsvp-new' : '', animate ? 'ki-rsvp-in' : ''] },
            avatar(c, { size: 40 }),
            h('div', { class: 'ki-rsvp-main' },
              h('div', { class: 'ki-rsvp-name' }, h('span', null, c.displayName), isNew ? h('span', { class: 'ki-new-dot', attrs: { title: 'New', 'aria-label': 'new' } }) : null),
              line ? h('div', { class: 'ki-rsvp-line' }, line.text) : null,
              h('div', { class: 'ki-rsvp-why' }, [why, line?.t ? clockTime(line.t.minutes) : null].filter(Boolean).join(' \u00b7 '))),
            h('span', { class: `ki-chip ki-tone-${a.tone}` }, a.word)));
          shown.add(r.id);
        }
        const fcAnswers = new Map();
        for (const k of ['yes', 'maybe', 'no']) for (const id of p.forecast?.[k] ?? []) fcAnswers.set(id, k);
        for (const id of waiting) {
          const c = personOf(view, id);
          const guess = fcAnswers.get(id);
          rows.push(h('div', { class: 'ki-rsvp ki-rsvp-wait' },
            avatar(c, { size: 40 }),
            h('div', { class: 'ki-rsvp-main' },
              h('div', { class: 'ki-rsvp-name' }, h('span', null, c.displayName)),
              h('div', { class: 'ki-rsvp-why' }, guess ? `Has not answered. Probably ${{ yes: 'a yes', maybe: 'a maybe', no: 'a no' }[guess]}.` : 'Has not answered yet.')),
            h('span', { class: 'ki-dots', attrs: { 'aria-label': 'thinking' } }, h('i'), h('i'), h('i'))));
        }
        ui.shownRsvps = shown;
        fill(st.list, 
          h('div', { class: 'ki-section' }, h('span', null, 'Answers'), h('span', null, `${p.rsvps.length}/${invited.length}`)),
          ...(rows.length ? rows : [h('div', { class: 'ki-empty' }, 'Invites are out. Phones are buzzing. Give it a bit.')]),
          !p.rsvps.length && invited.length ? h('div', { class: 'ki-quiet', style: { padding: '0 16px' } }, 'Answers come in as the day goes on.') : null);
      } else {
        fill(st.list, );
      }

      // The live forecast, folded away.
      const fc = p.forecast;
      if (fc && !refused) {
        const wasOpen = st.rest.querySelector('details')?.open ?? false;
        const mini = { vibe: meter('Vibe', 'vibe'), drama: meter('Drama', 'risk'), heat: meter('Heat', 'risk') };
        mini.vibe.set(fc.vibe); mini.drama.set(fc.dramaRisk); mini.heat.set(fc.heatRisk);
        const details = h('details', { class: 'ki-card', open: wasOpen },
          h('summary', { data: { key: 'fc-summary' } }, h('span', null, `Forecast \u00b7 ~${fc.expected} expected`)),
          h('div', { class: 'ki-meters' }, mini.vibe.el, mini.drama.el, mini.heat.el),
          (fc.conflicts ?? []).length ? h('div', { class: 'ki-list' }, ...fc.conflicts.map((k) => h('div', { class: 'ki-item' }, h('span', { attrs: { 'aria-hidden': 'true' } }, CONFLICT_ICON[k.kind] ?? '\u26A0\u{FE0F}'), h('span', null, `${cap(k.text)}.`)))) : h('div', { class: 'ki-quiet' }, 'No beef on this list.'),
          (fc.notes ?? []).length ? h('div', { class: 'ki-list' }, ...fc.notes.map((n) => h('div', { class: 'ki-item' }, h('span', { attrs: { 'aria-hidden': 'true' } }, '\u2022'), h('span', null, n)))) : null);
        keepFocus(st.rest, () => fill(st.rest, details));
      } else {
        fill(st.rest, );
      }

      // What you can do.
      const acts = [];
      if (ui.statusError) acts.push(h('div', { class: 'ki-error', attrs: { role: 'alert' } }, ui.statusError));
      if (refused) {
        acts.push(h('button', { class: 'ki-cta ki-cta-wide', type: 'button', data: { key: 'replan' }, on: { click: () => replan() } }, 'Change the plan and ask again'));
        acts.push(h('div', { class: 'ki-actions-row' }, h('button', { class: 'ki-btn ki-btn-danger', type: 'button', data: { key: 'drop' }, disabled: ui.acting, on: { click: () => act('cancel') } }, 'Drop it')));
      } else {
        if (isDay) {
          const blocked = Boolean(view.scenario);
          acts.push(h('button', {
            class: 'ki-cta ki-cta-wide', type: 'button', data: { key: 'start' }, disabled: blocked || ui.acting,
            on: { click: () => act('start') },
          }, ui.acting === 'start' ? 'Starting\u2026' : blocked ? 'Finish tonight\u2019s night out first' : 'Start the party \u{1F389}'));
        } else {
          acts.push(h('div', { class: 'ki-quiet', style: { textAlign: 'center' } }, `Start the party here on ${weekdayOf(p.plan.date)}${daysBetween(today, p.plan.date) >= 7 ? `, ${monthDay(p.plan.date)}` : ''}.`));
        }
        acts.push(h('div', { class: 'ki-actions-row' },
          thread ? h('button', { class: 'ki-btn', type: 'button', data: { key: 'chat' }, on: { click: () => ctx.openApp?.('chat', { threadId: thread.id }) } }, '\u{1F4AC} Plan chat') : null,
          h('button', { class: 'ki-btn ki-btn-danger', type: 'button', data: { key: 'cancel' }, disabled: Boolean(ui.acting), on: { click: () => { ui.confirm = true; renderSheet(); } } }, 'Call it off')));
      }
      keepFocus(st.actions, () => fill(st.actions, ...acts));
    }

    function replan() {
      const p = view.party;
      if (!p) return;
      draft = cleanDraft(p.plan, view);
      if (!draft.date) draft.date = defaultDraft(view).date;
      if (!draft.scenarioId) draft.scenarioId = defaultDraft(view).scenarioId;
      saveDraft();
      ui.replanning = true;
      ui.step = 'setup';
      ui.forecast = null;
      ui.notice = null;
      render();
      schedulePreview(true);
    }

    async function act(what) {
      if (ui.acting) return;
      ui.acting = what;
      ui.statusError = null;
      ui.confirm = false;
      renderSheet();
      sig.status = null;
      renderStatus();
      try {
        if (what === 'start') await client.party.start();
        else await client.party.cancel();
        if (destroyed) return;
        if (what === 'cancel') ui.notice = null;
      } catch (error) {
        if (destroyed) return;
        ui.statusError = cap(error?.message ?? 'That did not work.');
      } finally {
        if (!destroyed) {
          ui.acting = false;
          view = getView() ?? view;
          sig.status = null;
          render();
        }
      }
    }

    // ---- the confirmation sheet ----------------------------------------------------------------

    let sheetEl = null;
    function renderSheet() {
      const want = ui.confirm && current === 'status' && view?.party;
      if (!want) {
        if (sheetEl) {
          sheetEl.remove();
          sheetEl = null;
          shell.querySelector('[data-key="cancel"]')?.focus({ preventScroll: true });
        }
        return;
      }
      if (sheetEl) return;
      const p = view.party;
      const yes = p.rsvps.filter((r) => r.answer === 'yes').length;
      const keep = h('button', { class: 'ki-btn', type: 'button', data: { key: 'keep' }, on: { click: () => { ui.confirm = false; renderSheet(); } } }, 'Keep it');
      sheetEl = h('div', {
        class: 'ki-sheet-back', on: {
          click: (e) => { if (e.target === sheetEl) { ui.confirm = false; renderSheet(); } },
          keydown: (e) => { if (e.key === 'Escape') { e.stopPropagation(); ui.confirm = false; renderSheet(); } },
        },
      }, h('div', { class: 'ki-sheet', attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Call off the party?' } },
        h('h2', null, 'Call it off?'),
        h('p', null, yes ? `${plural(yes, 'person', 'people')} already said yes. They will be a little annoyed with you.` : 'Nobody has said yes yet, so nobody will hold it against you.'),
        h('div', { class: 'ki-actions-row' }, keep, h('button', { class: 'ki-btn ki-btn-solid', type: 'button', data: { key: 'confirm-cancel' }, on: { click: () => act('cancel') } }, 'Call it off'))));
      shell.append(sheetEl);
      keep.focus({ preventScroll: true });
    }

    // ==== the party is on =========================================================================

    const live = {};
    function buildLive() {
      live.scroll = h('div', { class: 'ki-scroll', style: { position: 'relative', flex: '1 1 auto', minHeight: '0', inset: 'auto' } });
      live.actions = h('div', { class: 'ki-actions' });
      shell.append(h('div', { class: 'ki-head' }, h('div', { class: 'ki-title-row' }, h('h1', { class: 'ki-title' }, 'It\u2019s on'))), live.scroll, live.actions);
    }

    function renderLive() {
      const sc = view.scenario;
      if (!sc) return;
      const event = (view.threads ?? []).find((t) => t.kind === 'event');
      const next = view.party ? { status: view.party.status, date: view.party.plan?.date } : null;
      const key = JSON.stringify([sc.id, sc.phase, sc.beat, sc.beatsTotal, sc.present, sc.minis, sc.flags, view.date?.time, event?.id, next]);
      if (sig.live === key) return;
      sig.live = key;
      const present = (sc.present ?? []).filter((id) => id !== view.player.id).map((id) => personOf(view, id));
      const pal = sc.venue?.palette ?? [];
      const flags = sc.flags ?? [];
      const open = OPENNESS.find((o) => flags.includes(o.id));
      fill(live.scroll, 
        h('div', { class: 'ki-party', style: { '--ki-a': pal[0] ?? null, '--ki-b': pal[1] ?? pal[0] ?? null } },
          h('div', { class: 'ki-party-top' },
            h('span', { class: 'ki-party-emoji', attrs: { 'aria-hidden': 'true' } }, sc.venue?.emoji ?? '\u{1F389}'),
            h('div', { style: { minWidth: '0' } }, h('div', { class: 'ki-party-title' }, sc.title),
              h('div', { class: 'ki-party-when' }, h('span', { class: 'ki-live-pulse', attrs: { 'aria-hidden': 'true' } }), ` ${sc.phase?.label ?? 'Happening'} \u00b7 ${view.date.time}`))),
          h('div', { class: 'ki-party-chips' },
            h('span', { class: 'ki-chip ki-chip-fill' }, `${plural(present.length, 'person', 'people')} here`),
            open ? h('span', { class: 'ki-chip' }, `${open.icon} ${open.label}`) : null,
            ...EXTRAS.filter((e) => flags.includes(`extra_${e.id}`)).map((e) => h('span', { class: 'ki-chip' }, `${e.icon} ${e.label}`)))),
        h('div', { class: 'ki-card' },
          h('div', { class: 'ki-who-head' }, h('span', null, 'Who showed up'), h('span', { class: 'ki-tone-dim' }, String(present.length))),
          present.length ? h('div', { class: 'ki-list' }, ...present.map((c) => h('div', { class: 'ki-person' }, avatar(c, { size: 34 }), h('span', { style: { minWidth: '0' } }, h('b', null, c.displayName), h('small', { class: 'ki-tone-dim' }, c.isPet ? 'Lives here' : c.isResident ? 'Lives here' : 'Came through')))))
            : h('div', { class: 'ki-quiet' }, 'Just you and the speaker. It happens to the best of us.')),
        h('div', { class: 'ki-quiet', style: { padding: '4px 18px' } }, 'The night panel has it from here. Your phone is still on you.'));
      fill(live.actions, h('div', { class: 'ki-actions-row' },
        event ? h('button', { class: 'ki-btn', type: 'button', data: { key: 'night-chat' }, on: { click: () => ctx.openApp?.('chat', { threadId: event.id }) } }, '\u{1F4AC} Tonight\u2019s chat') : null,
        h('button', { class: 'ki-btn', type: 'button', data: { key: 'plan-next' }, on: { click: () => { ui.planNext = true; render(); } } },
          next ? (next.status === 'refused' ? 'Next: try again' : `Next: ${weekdayOf(next.date)}`) : 'Plan the next one')));
    }

    // ==== updates ===================================================================================

    function onViewChanged(next, outputs) {
      const prevParty = lastParty;
      view = next;
      lastParty = view.party ?? null;
      if (ctx.client?.cast?.ownerId) setRole('ownerId', ctx.client.cast.ownerId);
      markSeen(view);
      learnFromParty(view);
      if (!draft) draft = loadDraft(view);

      // A plan that was out and is now gone (cancelled, lapsed, undone): back to drafting, with the
      // plan kept so it can go out again.
      if (prevParty && !view.party) {
        const started = view.scenario?.hosted && (view.scenario.flags ?? []).some((f) => OPEN_FLAGS.includes(f));
        if (started) {
          draft = null;
          saveDraft();
          ui.notice = null;
          ui.forecast = null;
          ui.step = 'night';
        } else {
          const toast = (outputs ?? []).filter((o) => o?.type === 'toast').map((o) => o.text).at(-1);
          const back = cleanDraft(prevParty.plan, view);
          draft = { ...back, date: back.date ?? defaultDraft(view).date, scenarioId: back.scenarioId ?? defaultDraft(view).scenarioId };
          saveDraft();
          ui.notice = prevParty.status === 'refused' ? null : { text: toast ? `${toast} The plan is still here if you want it.` : 'The plan is off. It is still here if you want to send it again.' };
          ui.forecast = null;
          ui.step = 'night';
        }
        ui.replanning = false;
      }
      if (prevParty && view.party && prevParty.id !== view.party.id) ui.seenAtOpen = new Set(ui.seenAtOpen);
      if (!view.scenario) ui.planNext = false;

      // The draft's day went by.
      if (draft?.date && daysBetween(view.date.iso, draft.date) < 0) {
        draft.date = defaultDraft(view).date;
        saveDraft();
        ui.notice = ui.notice ?? { text: `The day you had picked has gone by. The plan moved to ${whenWords(draft.date, view.date.iso).toLowerCase()}.` };
        sig.night = null;
      }

      // The forecast depends on the save too (trust, the house, the day): ask again when that moves.
      const k = [view.date.iso, view.world?.houseHeat, view.world?.mess, view.world?.drama, (view.couples ?? []).length, (view.cast ?? []).reduce((n, c) => n + (c.rel?.trust ?? 0) * 7 + (c.rel?.tension ?? 0), 0)].join('|');
      if (k !== viewKey) {
        viewKey = k;
        if (screen() === 'plan') schedulePreview(false, VIEW_PREVIEW_DEBOUNCE_MS);
      }
      render();
    }

    if (view) {
      markSeen(view);
      learnFromParty(view);
      viewKey = '';
    }
    render();
    loadScenarios();

    return {
      update(next, outputs) {
        if (destroyed || !next) return;
        onViewChanged(next, outputs);
      },
      back() {
        if (ui.confirm) {
          ui.confirm = false;
          renderSheet();
          return true;
        }
        if (current === 'plan') {
          const i = STEPS.findIndex((s) => s.id === ui.step);
          if (i > 0) {
            goStep(STEPS[i - 1].id);
            return true;
          }
          if (ui.replanning || ui.planNext) {
            leaveEditor();
            return true;
          }
        }
        if (current === 'status' && ui.planNext) {
          leaveEditor();
          return true;
        }
        return false;
      },
      destroy() {
        if (destroyed) return;
        destroyed = true;
        memory.open = Math.max(0, memory.open - 1);
        clearTimeout(previewTimer);
        previewSeq += 1;
        const v = view ?? getView();
        if (v) markSeen(v);
        for (const m of [...Object.values(plan.big ?? {}), ...Object.values(plan.dockMeters ?? {})]) m.clear();
        shell.remove();
        style.remove();
      },
    };
  },
};
