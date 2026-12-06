// The People app on the phone: everyone you know, how you stand with each of them, a page per person
// (rumours about them, their couples, their last messages to you) and "Who's with who".
//
// Change markers: the app remembers, per player, how things stood when it was last closed (in
// localStorage), and marks every trust, tension or status that has moved since then with an up or
// down arrow. The badge counts relationships whose status changed since then.
//
// ctx.params: { personId } opens that person's page directly.

import { h, avatar, colorFor, groupLabel, moodEmoji, personOf, nameOf, timeAgo, plural, addStyle } from './ui-kit.mjs';

const STORE_PREFIX = 'kh-people-seen:';
const STATUS = {
  dating: { label: 'Dating', icon: '\u{1F49E}', tone: 'pink' },
  talking: { label: 'Talking', icon: '\u{1F4AC}', tone: 'teal' },
  crush: { label: 'Crush', icon: '\u{1F440}', tone: 'amber' },
  exes: { label: 'Exes', icon: '\u{1F494}', tone: 'dim' },
  beef: { label: 'Beef', icon: '\u{1F525}', tone: 'bad' },
};
const COUPLE_SECTIONS = [
  { status: 'dating', title: 'Together' },
  { status: 'talking', title: 'Talking' },
  { status: 'beef', title: 'Beef' },
  { status: 'exes', title: 'Exes' },
];

// ---- what the player saw last time ----------------------------------------------------------------

const memo = { key: null, value: undefined };

function storeKey(view) {
  return `${STORE_PREFIX}${view?.player?.id ?? 'nobody'}`;
}

function readSeen(view) {
  const key = storeKey(view);
  if (memo.key === key && memo.value !== undefined) return memo.value;
  let value = null;
  try {
    value = JSON.parse(localStorage.getItem(key) ?? 'null');
  } catch {
    value = null;
  }
  if (!value || typeof value !== 'object' || typeof value.people !== 'object') value = null;
  memo.key = key;
  memo.value = value;
  return value;
}

function snapshot(view) {
  const people = {};
  for (const c of view.cast ?? []) if (!c.isPlayer && c.rel) people[c.id] = [c.rel.trust, c.rel.tension, c.rel.status, c.rel.likesYou];
  return {
    day: view.date?.dayIndex ?? 0,
    people,
    couples: (view.couples ?? []).map((c) => `${[c.a, c.b].sort().join('|')}|${c.status}`),
  };
}

function writeSeen(view) {
  const value = snapshot(view);
  memo.key = storeKey(view);
  memo.value = value;
  try {
    localStorage.setItem(memo.key, JSON.stringify(value));
  } catch {
    /* private mode: markers last for this page only */
  }
  return value;
}

// The baseline: what was seen last time. A save that went back in time (a new game) starts afresh.
function baseline(view) {
  let seen = readSeen(view);
  if (!seen || seen.day > (view.date?.dayIndex ?? 0)) seen = writeSeen(view);
  return seen;
}

const coupleKey = (c) => `${[c.a, c.b].sort().join('|')}|${c.status}`;

function changesSince(view, seen) {
  let n = 0;
  for (const c of view.cast ?? []) {
    if (c.isPlayer || !c.rel) continue;
    const before = seen.people[c.id];
    if (before && before[2] !== c.rel.status) n += 1;
  }
  const known = new Set(seen.couples ?? []);
  for (const c of view.couples ?? []) {
    if (c.a !== view.player?.id && c.b !== view.player?.id && !known.has(coupleKey(c))) n += 1;
  }
  return n;
}

// ---- the stylesheet ----------------------------------------------------------------------------------

const STYLES = `
.kh-people { position: absolute; inset: 0; display: flex; flex-direction: column; background: var(--kh-bg, #0b0d14); color: var(--kh-text, #e9ecf5);
  font-family: system-ui, sans-serif; font-size: 14px; line-height: 1.4; overflow: hidden; }
.kh-people * { box-sizing: border-box; }
.kh-people button { font: inherit; color: inherit; cursor: pointer; }
.kh-people :focus-visible { outline: 2px solid var(--kh-teal, #2de2e6); outline-offset: 2px; }
.kh-people .kh-people-head { flex: 0 0 auto; padding: 10px 16px 8px; display: grid; gap: 10px; border-bottom: 1px solid var(--kh-line, #262d45); }
.kh-people .kh-people-title { margin: 0; font-size: 26px; font-weight: 800; letter-spacing: -0.01em; }
.kh-people .kh-people-tabs { display: grid; grid-template-columns: 1fr 1fr; padding: 3px; border-radius: 12px; background: var(--kh-panel, #141826); border: 1px solid var(--kh-line, #262d45); }
.kh-people .kh-people-tab { min-height: 38px; border: 0; border-radius: 9px; background: transparent; font-weight: 650; font-size: 13.5px; color: var(--kh-dim, #8b93ab); position: relative; }
.kh-people .kh-people-tab[aria-pressed="true"] { background: var(--kh-panel-2, #1b2033); color: var(--kh-text, #e9ecf5); box-shadow: 0 1px 0 rgba(255,255,255,0.05), 0 4px 12px rgba(0,0,0,0.3); }
.kh-people .kh-people-dot { display: inline-block; width: 7px; height: 7px; margin-left: 6px; border-radius: 50%; background: var(--kh-pink, #ff3d9a); vertical-align: 2px; box-shadow: 0 0 8px rgba(255, 61, 154, 0.7); }
.kh-people .kh-people-search { width: 100%; min-height: 40px; padding: 8px 12px 8px 34px; border-radius: 12px; border: 1px solid var(--kh-line, #262d45); background: var(--kh-panel, #141826) no-repeat 11px 50% / 15px 15px; color: var(--kh-text, #e9ecf5); font: inherit;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%238b93ab' stroke-width='2.4' stroke-linecap='round'%3E%3Ccircle cx='11' cy='11' r='7'/%3E%3Cpath d='M20 20l-4-4'/%3E%3C/svg%3E"); }
.kh-people .kh-people-search:focus { outline: none; border-color: var(--kh-teal, #2de2e6); }
.kh-people .kh-people-filters { display: flex; gap: 6px; overflow-x: auto; scrollbar-width: none; margin: 0 -16px; padding: 0 16px 2px; }
.kh-people .kh-people-filters::-webkit-scrollbar { display: none; }
.kh-people .kh-people-filter { flex: 0 0 auto; min-height: 34px; padding: 0 12px; border-radius: 999px; border: 1px solid var(--kh-line, #262d45); background: transparent; font-size: 12.5px; font-weight: 650; color: var(--kh-dim, #8b93ab); white-space: nowrap; }
.kh-people .kh-people-filter[aria-pressed="true"] { color: #04161a; background: var(--kh-teal, #2de2e6); border-color: transparent; box-shadow: 0 0 14px rgba(45, 226, 230, 0.3); }
.kh-people .kh-people-scroll { flex: 1 1 auto; min-height: 0; overflow-y: auto; overflow-x: hidden; overscroll-behavior: contain; padding: 6px 0 24px; }
.kh-people .kh-people-row { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: 12px; align-items: center; width: 100%; min-height: 64px; padding: 9px 16px; border: 0; background: transparent; text-align: left; }
.kh-people .kh-people-row:hover { background: rgba(255,255,255,0.03); }
.kh-people .kh-people-row + .kh-people-row { box-shadow: inset 0 1px 0 rgba(38, 45, 69, 0.6); }
.kh-people .kh-people-face { position: relative; display: inline-grid; }
.kh-people .kh-people-here { position: absolute; right: -1px; bottom: -1px; width: 13px; height: 13px; border-radius: 50%; background: var(--kh-good, #5be38b); box-shadow: 0 0 0 2.5px var(--kh-bg, #0b0d14); }
.kh-people .kh-people-main { min-width: 0; display: grid; gap: 3px; }
.kh-people .kh-people-name { display: flex; align-items: center; gap: 6px; min-width: 0; font-weight: 700; font-size: 15px; }
.kh-people .kh-people-name > span:first-child { flex: 0 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 4ch; }
.kh-people .kh-people-sub { color: var(--kh-dim, #8b93ab); font-size: 12.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kh-people .kh-people-chip { flex: 0 0 auto; display: inline-flex; align-items: center; gap: 3px; padding: 1px 7px; border-radius: 999px; font-size: 11px; font-weight: 700; border: 1px solid currentColor; white-space: nowrap; }
.kh-people .kh-people-chip-pink { color: #ff7dbd; } .kh-people .kh-people-chip-teal { color: var(--kh-teal, #2de2e6); }
.kh-people .kh-people-chip-amber { color: var(--kh-amber, #ffb347); } .kh-people .kh-people-chip-bad { color: var(--kh-bad, #ff5d5d); }
.kh-people .kh-people-chip-dim { color: var(--kh-dim, #8b93ab); } .kh-people .kh-people-chip-good { color: var(--kh-good, #5be38b); }
.kh-people .kh-people-heart { padding: 1px 6px; }
.kh-people .kh-people-chip-new { color: #fff; background: var(--kh-pink, #ff3d9a); border-color: transparent; }
.kh-people .kh-people-bars { width: 92px; display: grid; gap: 5px; }
.kh-people .kh-people-meter { display: grid; grid-template-columns: 1fr auto; gap: 1px 6px; align-items: center; font-size: 10.5px; color: var(--kh-dim, #8b93ab); }
.kh-people .kh-people-meter b { font-weight: 700; color: var(--kh-text, #e9ecf5); font-variant-numeric: tabular-nums; display: inline-flex; gap: 3px; align-items: center; }
.kh-people .kh-people-bar { grid-column: 1 / -1; height: 4px; border-radius: 2px; background: rgba(255,255,255,0.08); overflow: hidden; }
.kh-people .kh-people-bar i { display: block; height: 100%; border-radius: 2px; }
.kh-people .kh-people-trust i { background: var(--kh-teal, #2de2e6); }
.kh-people .kh-people-tension i { background: var(--kh-pink, #ff3d9a); }
.kh-people .kh-people-up { color: var(--kh-good, #5be38b); font-size: 10px; font-weight: 800; }
.kh-people .kh-people-down { color: var(--kh-bad, #ff5d5d); font-size: 10px; font-weight: 800; }
.kh-people .kh-people-empty { margin: 28px 22px; padding: 18px; border-radius: 16px; border: 1px dashed var(--kh-line, #262d45); color: var(--kh-dim, #8b93ab); text-align: center; overflow-wrap: anywhere; }
.kh-people .kh-people-count { padding: 4px 16px 6px; font-size: 12px; color: var(--kh-dim, #8b93ab); }
.kh-people .kh-people-section { padding: 14px 16px 4px; font-size: 11.5px; font-weight: 750; letter-spacing: 0.12em; text-transform: uppercase; color: var(--kh-dim, #8b93ab); display: flex; justify-content: space-between; }
.kh-people .kh-people-pair { display: grid; grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr); gap: 6px; align-items: center; margin: 6px 12px; padding: 6px; border-radius: 16px; background: var(--kh-panel, #141826); border: 1px solid var(--kh-line, #262d45); }
.kh-people .kh-people-pair-new { border-color: rgba(255, 61, 154, 0.55); box-shadow: 0 0 18px rgba(255, 61, 154, 0.12); }
.kh-people .kh-people-pair-who { display: flex; align-items: center; gap: 8px; min-width: 0; min-height: 44px; padding: 4px 6px; border: 0; border-radius: 12px; background: transparent; text-align: left; font-weight: 650; }
.kh-people .kh-people-pair-who:hover { background: rgba(255,255,255,0.04); }
.kh-people .kh-people-pair-who:last-child { flex-direction: row-reverse; text-align: right; }
.kh-people .kh-people-pair-who span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.kh-people .kh-people-pair-mid { display: grid; justify-items: center; gap: 2px; font-size: 18px; }
.kh-people .kh-people-pair-mid small { font-size: 10px; font-weight: 800; color: var(--kh-pink, #ff3d9a); letter-spacing: 0.06em; text-transform: uppercase; }
.kh-people .kh-people-top { flex: 0 0 auto; display: flex; align-items: center; gap: 4px; padding: 6px 8px; border-bottom: 1px solid var(--kh-line, #262d45); min-height: 52px; }
.kh-people .kh-people-back { display: inline-flex; align-items: center; gap: 2px; min-height: 40px; padding: 0 10px 0 4px; border: 0; border-radius: 10px; background: transparent; color: var(--kh-teal, #2de2e6); font-weight: 650; font-size: 15px; }
.kh-people .kh-people-back:hover { background: rgba(45, 226, 230, 0.08); }
.kh-people .kh-people-profile { display: grid; justify-items: center; gap: 6px; padding: 18px 18px 8px; text-align: center; }
.kh-people .kh-people-glow { padding: 4px; border-radius: 50%; }
.kh-people .kh-people-big { margin: 4px 0 0; font-size: 24px; font-weight: 800; overflow-wrap: anywhere; }
.kh-people .kh-people-meta { display: flex; flex-wrap: wrap; justify-content: center; gap: 6px; }
.kh-people .kh-people-mood { color: var(--kh-dim, #8b93ab); font-size: 13.5px; }
.kh-people .kh-people-card { margin: 10px 14px; padding: 14px; border-radius: 16px; background: var(--kh-panel, #141826); border: 1px solid var(--kh-line, #262d45); display: grid; gap: 12px; }
.kh-people .kh-people-stat { display: grid; grid-template-columns: 78px minmax(0, 1fr) auto; gap: 10px; align-items: center; font-size: 13px; }
.kh-people .kh-people-stat > span:first-child { color: var(--kh-dim, #8b93ab); }
.kh-people .kh-people-stat .kh-people-bar { grid-column: auto; height: 7px; border-radius: 4px; }
.kh-people .kh-people-stat b { font-variant-numeric: tabular-nums; display: inline-flex; gap: 4px; align-items: center; justify-content: flex-end; min-width: 52px; }
.kh-people .kh-people-actions { display: flex; gap: 8px; padding: 2px 14px 4px; }
.kh-people .kh-people-btn { flex: 1 1 auto; min-height: 42px; border-radius: 12px; border: 1px solid var(--kh-line, #262d45); background: var(--kh-panel-2, #1b2033); font-weight: 650; }
.kh-people .kh-people-btn-primary { border-color: transparent; background: linear-gradient(180deg, #43eef1, #1fc4c8); color: #04161a; box-shadow: 0 6px 20px rgba(45, 226, 230, 0.2); }
.kh-people .kh-people-list { display: grid; gap: 8px; }
.kh-people .kh-people-item { display: grid; gap: 3px; padding: 10px 12px; border-radius: 12px; background: var(--kh-panel-2, #1b2033); overflow-wrap: anywhere; }
.kh-people .kh-people-item small { color: var(--kh-dim, #8b93ab); font-size: 11.5px; }
.kh-people .kh-people-quiet { color: var(--kh-dim, #8b93ab); font-size: 13px; }
.kh-people .kh-people-in { animation: kh-people-in 0.22s ease-out; }
@keyframes kh-people-in { from { opacity: 0; transform: translateX(14px); } to { opacity: 1; transform: none; } }
@media (prefers-reduced-motion: reduce) { .kh-people .kh-people-in { animation: none; } }
`;

// ---- the app -----------------------------------------------------------------------------------------

export const app = {
  id: 'people',
  title: 'People',
  icon: '\u{1F465}',

  badge(view) {
    if (!view?.cast) return 0;
    return changesSince(view, baseline(view));
  },

  mount(root, ctx) {
    const style = addStyle(STYLES);
    const getView = () => ctx.getView?.() ?? ctx.client?.view ?? null;
    let view = getView();
    const seen = view ? baseline(view) : { people: {}, couples: [] };
    const state = { tab: 'people', filter: 'all', query: '', personId: null };
    const wanted = ctx.params?.personId ?? ctx.params?.charId ?? ctx.params?.id ?? null;
    if (wanted && view?.cast?.some((c) => c.id === wanted && !c.isPlayer)) state.personId = wanted;

    const shell = h('div', { class: 'kh-people' });
    root.append(shell);

    // Kept across renders so a half-typed search and its focus survive update().
    const search = h('input', {
      class: 'kh-people-search', type: 'search', placeholder: 'Search people', autocomplete: 'off', spellcheck: false,
      attrs: { 'aria-label': 'Search people' },
      on: { input: () => { state.query = search.value; renderList(); } },
    });
    const listScroll = h('div', { class: 'kh-people-scroll' });
    const filters = h('div', { class: 'kh-people-filters', attrs: { role: 'group', 'aria-label': 'Filter' } });
    const tabs = h('div', { class: 'kh-people-tabs', attrs: { role: 'group', 'aria-label': 'View' } });
    const head = h('div', { class: 'kh-people-head' }, h('h1', { class: 'kh-people-title' }, 'People'), tabs);
    const scrolls = { people: 0, couples: 0 };

    function keepFocus(container, render) {
      const active = document.activeElement;
      const key = active && container.contains(active) && active !== search ? active.dataset?.key : null;
      render();
      if (key) container.querySelector(`[data-key="${CSS_escape(key)}"]`)?.focus({ preventScroll: true });
    }

    function marker(now, before, goodWhenUp) {
      if (typeof before !== 'number' || typeof now !== 'number' || now === before) return null;
      const up = now > before;
      const good = up === goodWhenUp;
      return h('span', { class: good ? 'kh-people-up' : 'kh-people-down', attrs: { 'aria-label': `${up ? 'up' : 'down'} ${Math.abs(now - before)} since you last looked`, title: `${up ? 'Up' : 'Down'} ${Math.abs(now - before)} since you last looked` } }, `${up ? '\u25B2' : '\u25BC'}${Math.abs(now - before)}`);
    }

    function statusChip(status, changed) {
      const s = STATUS[status];
      if (!s) return null;
      return h('span', { class: `kh-people-chip kh-people-chip-${changed ? 'new' : s.tone}`, attrs: { title: changed ? `${s.label} (new)` : s.label } }, `${s.icon} ${s.label}`);
    }

    function likesChip(likes) {
      if (likes === 'yes') return h('span', { class: 'kh-people-chip kh-people-chip-pink kh-people-heart', attrs: { title: 'Seems into you', 'aria-label': 'into you' } }, '\u2665');
      if (likes === 'maybe') return h('span', { class: 'kh-people-chip kh-people-chip-dim kh-people-heart', attrs: { title: 'Might be into you', 'aria-label': 'maybe into you' } }, '\u2665?');
      return null;
    }

    function drunkWord(n) {
      if (n >= 70) return 'wasted';
      if (n >= 45) return 'drunk';
      if (n >= 20) return 'tipsy';
      return null;
    }

    function people() {
      return (view?.cast ?? []).filter((c) => !c.isPlayer);
    }

    function renderTabs() {
      const news = view ? changesSince(view, seen) : 0;
      const coupleNews = view ? (view.couples ?? []).filter((c) => !(seen.couples ?? []).includes(coupleKey(c))).length : 0;
      keepFocus(tabs, () => tabs.replaceChildren(
        h('button', { class: 'kh-people-tab', type: 'button', data: { key: 'tab-people' }, attrs: { 'aria-pressed': String(state.tab === 'people') }, on: { click: () => setTab('people') } },
          'Everyone', news - coupleNews > 0 ? h('span', { class: 'kh-people-dot', attrs: { 'aria-label': 'changes' } }) : null),
        h('button', { class: 'kh-people-tab', type: 'button', data: { key: 'tab-couples' }, attrs: { 'aria-pressed': String(state.tab === 'couples') }, on: { click: () => setTab('couples') } },
          "Who's with who", coupleNews > 0 ? h('span', { class: 'kh-people-dot', attrs: { 'aria-label': 'new' } }) : null)));
    }

    function renderFilters() {
      const list = people();
      const groups = [...new Set(list.map((c) => c.group).filter(Boolean))];
      const here = view?.scenario ? list.filter((c) => c.present).length : 0;
      const options = [
        { id: 'all', label: 'All' },
        here ? { id: 'here', label: `Here tonight \u00b7 ${here}` } : null,
        ...groups.map((g) => ({ id: `group:${g}`, label: groupLabel(view, g) })),
        { id: 'into', label: '\u2665 Into you' },
      ].filter(Boolean);
      if (!options.some((o) => o.id === state.filter)) state.filter = 'all';
      keepFocus(filters, () => filters.replaceChildren(...options.map((o) => h('button', {
        class: 'kh-people-filter', type: 'button', data: { key: `f:${o.id}` }, attrs: { 'aria-pressed': String(state.filter === o.id) },
        on: { click: () => { state.filter = o.id; renderFilters(); renderList(); listScroll.scrollTop = 0; } },
      }, o.label))));
    }

    function filtered() {
      let list = people();
      if (state.filter === 'here') list = list.filter((c) => c.present);
      else if (state.filter === 'into') list = list.filter((c) => c.rel?.likesYou === 'yes' || c.rel?.likesYou === 'maybe');
      else if (state.filter.startsWith('group:')) list = list.filter((c) => c.group === state.filter.slice(6));
      const q = state.query.trim().toLowerCase();
      if (q) list = list.filter((c) => `${c.displayName} ${c.name}`.toLowerCase().includes(q));
      const running = Boolean(view?.scenario);
      return list.sort((a, b) => (running ? Number(b.present) - Number(a.present) : 0)
        || (b.rel?.trust ?? 0) - (a.rel?.trust ?? 0)
        || a.displayName.localeCompare(b.displayName));
    }

    function row(c) {
      const rel = c.rel ?? { trust: 0, tension: 0, status: 'none', likesYou: 'no' };
      const before = seen.people?.[c.id];
      const statusChanged = Boolean(before && before[2] !== rel.status && rel.status !== 'none');
      const drunk = c.present ? drunkWord(c.drunk ?? 0) : null;
      const sub = [
        c.mood ? `${moodEmoji(c.mood)} ${c.mood}` : null,
        c.present ? (drunk ? `here, ${drunk}` : 'here tonight') : null,
        c.isPet ? 'the house dog' : groupLabel(view, c.group),
      ].filter(Boolean).join(' \u00b7 ');
      const face = h('span', { class: 'kh-people-face' }, avatar(c, { size: 44 }), c.present ? h('span', { class: 'kh-people-here', attrs: { title: 'Here tonight' } }) : null);
      return h('button', {
        class: 'kh-people-row', type: 'button', data: { key: `p:${c.id}` },
        attrs: { 'aria-label': `${c.displayName}. Trust ${rel.trust}, tension ${rel.tension}${STATUS[rel.status] ? `, ${STATUS[rel.status].label.toLowerCase()}` : ''}. Open.` },
        on: { click: () => openPerson(c.id) },
      },
      face,
      h('span', { class: 'kh-people-main' },
        h('span', { class: 'kh-people-name' }, h('span', null, c.displayName), statusChip(rel.status, statusChanged), likesChip(rel.likesYou)),
        h('span', { class: 'kh-people-sub' }, sub)),
      h('span', { class: 'kh-people-bars', attrs: { 'aria-hidden': 'true' } },
        h('span', { class: 'kh-people-meter kh-people-trust' }, h('span', null, 'trust'), h('b', null, marker(rel.trust, before?.[0], true), String(rel.trust)), h('span', { class: 'kh-people-bar' }, h('i', { style: { width: `${clamp(rel.trust)}%` } }))),
        c.isPet ? null : h('span', { class: 'kh-people-meter kh-people-tension' }, h('span', null, 'tension'), h('b', null, marker(rel.tension, before?.[1], false), String(rel.tension)), h('span', { class: 'kh-people-bar' }, h('i', { style: { width: `${clamp(rel.tension)}%` } })))));
    }

    function renderList() {
      const list = filtered();
      const q = state.query.trim();
      keepFocus(listScroll, () => {
        if (!list.length) {
          listScroll.replaceChildren(h('div', { class: 'kh-people-empty' }, q
            ? `Nobody called \u201c${q}\u201d. Not in this house, anyway.`
            : state.filter === 'into' ? 'Nobody is giving you the look. Yet.'
              : state.filter === 'here' ? 'Nobody is here. Did you go to the wrong house?'
                : 'Nobody here fits that. Everyone you know is somewhere else, apparently.'));
          return;
        }
        listScroll.replaceChildren(h('div', { class: 'kh-people-count' }, plural(list.length, 'person', 'people')), ...list.map(row));
      });
    }

    function renderCouples() {
      const couples = view?.couples ?? [];
      const known = new Set(seen.couples ?? []);
      const sections = COUPLE_SECTIONS.map((s) => ({ ...s, pairs: couples.filter((c) => c.status === s.status) })).filter((s) => s.pairs.length);
      keepFocus(listScroll, () => {
        if (!sections.length) {
          listScroll.replaceChildren(h('div', { class: 'kh-people-empty' }, "Nobody's official and nobody's fighting. Give it a weekend."));
          return;
        }
        listScroll.replaceChildren(...sections.flatMap((s) => [
          h('div', { class: 'kh-people-section' }, h('span', null, `${STATUS[s.status].icon} ${s.title}`), h('span', null, String(s.pairs.length))),
          ...s.pairs.map((c) => {
            const fresh = !known.has(coupleKey(c));
            const who = (id) => {
              const p = personOf(view, id);
              const isYou = id === view.player?.id;
              return h('button', {
                class: 'kh-people-pair-who', type: 'button', data: { key: `c:${s.status}:${c.a}:${c.b}:${id}` }, disabled: isYou,
                attrs: { 'aria-label': isYou ? 'You' : `Open ${p.displayName}` }, on: { click: () => openPerson(id) },
              }, avatar(isYou ? { id, displayName: view.player.name } : p, { size: 34 }), h('span', null, isYou ? 'You' : p.displayName));
            };
            return h('div', { class: ['kh-people-pair', fresh ? 'kh-people-pair-new' : ''] },
              who(c.a),
              h('span', { class: 'kh-people-pair-mid', attrs: { 'aria-label': STATUS[c.status].label } }, STATUS[c.status].icon, fresh ? h('small', null, 'new') : null),
              who(c.b));
          }),
        ]));
      });
    }

    function renderPerson() {
      const c = (view?.cast ?? []).find((p) => p.id === state.personId);
      if (!c) {
        state.personId = null;
        render();
        return;
      }
      const rel = c.rel ?? { trust: 0, tension: 0, status: 'none', likesYou: 'no' };
      const before = seen.people?.[c.id];
      const statusChanged = Boolean(before && before[2] !== rel.status);
      const rumors = (view.rumors ?? []).filter((r) => (r.about ?? []).includes(c.id)).slice().reverse();
      const couples = (view.couples ?? []).filter((p) => p.a === c.id || p.b === c.id);
      const messages = lastMessagesFrom(c.id);
      const drunk = c.present ? drunkWord(c.drunk ?? 0) : null;
      const into = rel.likesYou === 'yes' ? 'Into you. It is not subtle.' : rel.likesYou === 'maybe' ? 'Maybe? Hard to read.' : 'Not that way, as far as you can tell.';
      const stat = (label, value, prev, goodUp, cls) => h('div', { class: 'kh-people-stat' },
        h('span', null, label),
        h('span', { class: `kh-people-bar ${cls}` }, h('i', { style: { width: `${clamp(value)}%` } })),
        h('b', null, marker(value, prev, goodUp), String(value)));
      const color = colorFor(c.id);
      const page = h('div', { class: 'kh-people-scroll kh-people-in' },
        h('div', { class: 'kh-people-profile' },
          h('span', { class: 'kh-people-glow', style: { boxShadow: `0 0 0 2px ${color}, 0 0 28px ${color}` } }, avatar(c, { size: 84 })),
          h('h2', { class: 'kh-people-big' }, c.displayName),
          h('div', { class: 'kh-people-meta' },
            h('span', { class: 'kh-people-chip kh-people-chip-dim' }, c.isPet ? 'the house dog' : groupLabel(view, c.group)),
            c.isResident ? h('span', { class: 'kh-people-chip kh-people-chip-teal' }, 'lives at the house') : null,
            c.present ? h('span', { class: 'kh-people-chip kh-people-chip-good' }, drunk ? `here \u00b7 ${drunk}` : 'here tonight') : null,
            statusChip(rel.status, statusChanged && rel.status !== 'none')),
          c.mood ? h('div', { class: 'kh-people-mood' }, `${moodEmoji(c.mood)} feeling ${c.mood}`) : null),
        h('div', { class: 'kh-people-card', attrs: { 'aria-label': 'How you stand' } },
          stat('Trust', rel.trust, before?.[0], true, 'kh-people-trust'),
          c.isPet ? null : stat('Tension', rel.tension, before?.[1], false, 'kh-people-tension'),
          c.isPet ? h('div', { class: 'kh-people-quiet' }, 'Good dog. Trust is the only number that matters here.')
            : h('div', { class: 'kh-people-stat' }, h('span', null, 'Into you'), h('span', null, into), h('span'))),
        c.isPet ? null : h('div', { class: 'kh-people-actions' },
          h('button', { class: 'kh-people-btn kh-people-btn-primary', type: 'button', data: { key: 'message' }, on: { click: () => ctx.openApp?.('chat', { threadId: `dm:${c.id}` }) } }, `Message ${c.displayName}`)),
        section('What you have heard', rumors.length
          ? rumors.map((r) => h('div', { class: 'kh-people-item' }, h('span', null, `\u201c${r.text}\u201d`),
            h('small', null, `${r.heardFrom ? `${nameOf(view, r.heardFrom)} told you` : 'You saw it yourself'}${typeof r.day === 'number' ? ` \u00b7 ${daysAgo(view.date.dayIndex - r.day)}` : ''}`)))
          : h('div', { class: 'kh-people-quiet' }, `No gossip about ${c.displayName} has reached you. Yet.`)),
        c.isPet ? null : section('Who they are with', couples.length
          ? couples.map((p) => {
            const other = p.a === c.id ? p.b : p.a;
            return h('div', { class: 'kh-people-item' }, h('span', null, `${STATUS[p.status]?.icon ?? ''} ${coupleWords(p.status, nameOf(view, other, { you: true }))}`));
          })
          : h('div', { class: 'kh-people-quiet' }, 'Nobody, as far as you know.')),
        c.isPet ? null : section('Their last messages to you', messages.length
          ? messages.map((m) => h('div', { class: 'kh-people-item' }, h('span', null, m.text), h('small', null, `${m.thread} \u00b7 ${timeAgo(m.t, view.date)}`)))
          : h('div', { class: 'kh-people-quiet' }, `${c.displayName} has not texted you anything yet.`)));
      const top = h('div', { class: 'kh-people-top' },
        h('button', { class: 'kh-people-back', type: 'button', data: { key: 'back' }, attrs: { 'aria-label': 'Back to people' }, on: { click: () => closePerson() } }, '\u2039 People'));
      const scrollTop = shell.querySelector('.kh-people-scroll')?.scrollTop ?? 0;
      const samePerson = shell.dataset.person === c.id;
      keepFocus(shell, () => shell.replaceChildren(top, page));
      shell.dataset.person = c.id;
      if (samePerson) {
        page.classList.remove('kh-people-in');
        page.scrollTop = scrollTop;
      }
    }

    function section(title, body) {
      return h('div', null, h('div', { class: 'kh-people-section' }, h('span', null, title)), h('div', { class: 'kh-people-list', style: { padding: '6px 14px 2px' } }, body));
    }

    function coupleWords(status, other) {
      switch (status) {
        case 'dating': return `Dating ${other}`;
        case 'talking': return `Talking to ${other}`;
        case 'exes': return `Exes with ${other}`;
        case 'beef': return `Beef with ${other}`;
        default: return other;
      }
    }

    function lastMessagesFrom(id) {
      const found = [];
      const threads = (view?.threads ?? []).slice().sort((a, b) => (a.id === `dm:${id}` ? -1 : b.id === `dm:${id}` ? 1 : 0));
      for (const t of threads) {
        for (const m of t.messages ?? []) if (m.from === id && !m.system && m.text) found.push({ text: m.text, t: m.t, thread: t.kind === 'dm' ? 'to you' : t.name });
      }
      return found.sort((a, b) => (b.t.day * 1440 + b.t.minutes) - (a.t.day * 1440 + a.t.minutes)).slice(0, 4);
    }

    function render() {
      if (!view) {
        shell.replaceChildren(h('div', { class: 'kh-people-empty' }, 'No game yet. Start one and your people will show up here.'));
        return;
      }
      if (state.personId) {
        renderPerson();
        return;
      }
      delete shell.dataset.person;
      if (!shell.contains(head)) {
        shell.replaceChildren(head, listScroll);
      }
      renderTabs();
      const toolsOn = state.tab === 'people';
      if (toolsOn && !head.contains(search)) head.append(search, filters);
      if (!toolsOn) {
        search.remove();
        filters.remove();
      }
      if (state.tab === 'people') {
        renderFilters();
        renderList();
      } else {
        renderCouples();
      }
    }

    function setTab(tab) {
      if (state.tab === tab) return;
      scrolls[state.tab] = listScroll.scrollTop;
      state.tab = tab;
      render();
      listScroll.scrollTop = scrolls[tab] ?? 0;
    }

    function openPerson(id) {
      scrolls[state.tab] = listScroll.scrollTop;
      state.personId = id;
      render();
      shell.querySelector('.kh-people-back')?.focus({ preventScroll: true });
    }

    function closePerson() {
      const id = state.personId;
      state.personId = null;
      render();
      listScroll.scrollTop = scrolls[state.tab] ?? 0;
      if (id) shell.querySelector(`[data-key="${CSS_escape(`p:${id}`)}"]`)?.focus({ preventScroll: true });
    }

    render();

    return {
      update(next) {
        if (!next) return;
        view = next;
        const top = listScroll.scrollTop;
        render();
        if (!state.personId) listScroll.scrollTop = top;
      },
      back() {
        if (state.personId) {
          closePerson();
          return true;
        }
        if (state.tab !== 'people') {
          setTab('people');
          return true;
        }
        return false;
      },
      destroy() {
        const v = view ?? getView();
        if (v?.cast) writeSeen(v);
        shell.remove();
        style.remove();
      },
    };
  },
};

function daysAgo(d) {
  if (d <= 0) return 'today';
  if (d === 1) return 'yesterday';
  return `${d} days ago`;
}

function clamp(n) {
  return Math.max(0, Math.min(100, Number(n) || 0));
}

function CSS_escape(s) {
  return typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(s) : String(s).replace(/["\\]/g, '\\$&');
}
