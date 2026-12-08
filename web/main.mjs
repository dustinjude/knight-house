// Knight House in the browser: boots the director client, routes between the new-game screen and the
// game screen, owns the keyboard shortcuts and the mini-game stage, and keeps the night panel and the
// phone in step with the server through client.subscribe.
//
// How the pieces plug in:
//   web/systems/night.mjs     the night panel (left column)
//   web/systems/phone.mjs     the phone (right column, a slide-over on narrow windows); it loads the apps
//                             web/systems/phone-chat.mjs, phone-feed.mjs, party-invites.mjs, phone-people.mjs
//   web/systems/minigames.mjs the mini-games: launchMini(game, withIds, { client, getView, host, toast }) opens
//                             beer pong or the DJ booth in a full-window overlay and resolves to a handle whose
//                             `closed` promise settles when the overlay is gone. Until the module exists,
//                             launching says "not installed".
//
// Keys on the game screen (not while typing, not inside the phone): Space or Enter = Next, 1-9 = pick an
// option, Ctrl/Cmd+Z = Undo, Esc = back on the phone (or put the phone away on a narrow window).

import { createClient } from './systems/director-client.mjs';
import { h, avatar, clockTime, groupLabel } from './systems/ui-kit.mjs';
import { createNight } from './systems/night.mjs';
import { createPhone } from './systems/phone.mjs';

const root = document.querySelector('[data-ks="app"]');
const narrowQuery = matchMedia('(max-width: 959px)');
const client = createClient();

const app = {
  client,
  screen: 'boot',
  modules: null,
  titles: new Map(),
  night: null,
  phone: null,
  game: null, // the game screen's nodes
  newGame: null,
  phoneOpen: false,
  mini: null, // the open mini-game overlay's handle (minigames.mjs), or { game } while it loads
};
window.__kh = app; // a handle for tests and the console

const MINI_LABELS = { beer_pong: 'Beer pong', dj_booth: 'The DJ booth' };

// ---- toasts and errors ------------------------------------------------------------------------------

const pageToasts = h('div', { class: 'ks-toasts', attrs: { 'aria-live': 'polite' } });
document.body.append(pageToasts);

function pageToast(text, { error = false } = {}) {
  const node = h('div', { class: ['ks-toast', error ? 'ks-toast-error' : ''], attrs: { role: error ? 'alert' : 'status' } }, String(text));
  pageToasts.append(node);
  while (pageToasts.children.length > 3) pageToasts.firstElementChild.remove();
  setTimeout(() => node.remove(), error ? 4200 : 3000);
}

function friendly(error) {
  switch (error?.code) {
    case 'network': return "Can't reach the house server. Is it still running?";
    case 'nothing_to_undo': return 'Nothing left to undo.';
    case 'scenario_running': return 'A night is already going.';
    case 'no_scenario': return 'There is no night running right now.';
    case 'no_choice': return 'That choice has already been made.';
    case 'not_started': return 'Start a game first.';
    case 'party_refused': return 'The house said no to that party.';
    case 'bad_date': return error.message ? `Not that day: ${error.message}` : 'Not that day.';
    default: return error?.message ? String(error.message) : 'Something went wrong.';
  }
}

// Undo, without asking the server again once it has said there is nothing left (until something changes).
async function undo() {
  if (app.undoBlockedRev === client.rev) {
    pageToast('Nothing left to undo.');
    return null;
  }
  try {
    return await client.undo();
  } catch (error) {
    if (error?.code === 'nothing_to_undo') app.undoBlockedRev = client.rev;
    throw error;
  }
}

async function act(label, fn) {
  try {
    return await fn();
  } catch (error) {
    pageToast(friendly(error), { error: error?.code !== 'nothing_to_undo' });
    return null;
  }
}

// ---- boot ---------------------------------------------------------------------------------------------

function showMessage(title, lines, actions = []) {
  root.replaceChildren(h('div', { class: 'ks-center' }, h('div', { class: 'ks-message' },
    h('div', { class: 'ks-brand' }, 'Knight House'),
    h('h1', null, title),
    lines.map((line) => h('p', null, line)),
    actions.length ? h('div', { style: { display: 'flex', gap: '10px', flexWrap: 'wrap', justifyContent: 'center' } }, actions) : null)));
}

async function boot() {
  try {
    await client.init();
  } catch (error) {
    showMessage("Can't reach the house", [
      'The game needs its local server. From the repo, run node server/director-server.mjs and open the address it prints.',
      friendly(error),
    ], [h('button', { class: 'ks-btn ks-btn-primary', type: 'button', on: { click: () => { showMessage('Knocking…', ['Trying the server again.']); boot(); } } }, 'Try again')]);
    return;
  }
  try {
    const answer = await fetch('/api/dev/systems', { cache: 'no-store' });
    const sys = answer.ok ? await answer.json() : null;
    app.modules = sys?.modules ?? null;
    app.has3d = Boolean(sys?.has3d);
  } catch {
    app.modules = null;
    app.has3d = false;
  }
  try {
    for (const s of (await client.scenarios()).scenarios ?? []) app.titles.set(s.id, s.title ?? s.id);
  } catch {
    /* an older server: titles fall back to the id */
  }
  client.subscribe(onChange);
  setInterval(renderConnection, 1500);
  if (client.started) showGame();
  else showNewGame();
}

// ---- new game ---------------------------------------------------------------------------------------

function showNewGame() {
  app.screen = 'new';
  document.title = 'Knight House';
  if (app.game) app.game.el.hidden = true;
  const characters = client.cast?.characters ?? [];
  const eligible = characters.filter((c) => c.eligible).sort((a, b) => (b.isResident - a.isResident) || a.displayName.localeCompare(b.displayName));
  let selected = client.view?.player?.id ?? null;
  let armed = false;

  const view = client.view;
  const cards = eligible.map((c) => h('button', {
    class: 'ks-card-pick', type: 'button', data: { id: c.id }, attrs: { 'aria-pressed': String(c.id === selected) },
    on: { click: () => pick(c.id), dblclick: () => { pick(c.id); start(); } },
  },
  avatar(c, { size: 64 }),
  h('span', { class: 'ks-card-name' }, c.displayName),
  h('span', { class: 'ks-card-sub' }, groupLabel(view ?? { cast: characters }, c.group)),
  c.isResident ? h('span', { class: 'ks-chip ks-chip-teal' }, 'Lives at the house') : h('span', { class: 'ks-chip' }, 'Visitor')));

  const seed = h('input', { class: 'ks-input', type: 'text', inputMode: 'numeric', autocomplete: 'off', placeholder: 'random', maxLength: 40, attrs: { 'aria-label': 'Seed (optional)' } });
  const startBtn = h('button', { class: 'ks-btn ks-btn-primary', type: 'button', on: { click: () => start() } });
  const hint = h('span', { class: 'ks-hint' });

  function pick(id) {
    selected = id;
    armed = false;
    for (const card of cards) card.setAttribute('aria-pressed', String(card.dataset.id === id));
    renderStart();
  }

  function renderStart() {
    const who = eligible.find((c) => c.id === selected);
    startBtn.disabled = !who;
    startBtn.textContent = !who ? 'Pick someone first' : armed ? `Yes, start over as ${who.displayName}` : `Start as ${who.displayName}`;
    hint.textContent = client.started
      ? (armed ? 'This replaces the game in progress. Click again to confirm.' : 'Starting over replaces the game in progress.')
      : 'Same seed, same choices, same year.';
  }

  async function start(e) {
    const who = eligible.find((c) => c.id === selected);
    if (!who) return;
    if (client.started && !armed) {
      armed = true;
      renderStart();
      return;
    }
    if (client.started && e?.detail > 1) return;
    const raw = seed.value.trim();
    const seedValue = raw === '' ? undefined : /^-?\d{1,15}$/.test(raw) ? Number(raw) : raw;
    startBtn.disabled = true;
    const answer = await act('new game', () => client.newGame({ playerId: who.id, seed: seedValue }));
    if (answer) showGame();
    else renderStart();
  }

  const continueCard = client.started && view ? h('section', { class: 'ks-continue', attrs: { 'aria-label': 'Game in progress' } },
    avatar({ id: view.player.id, displayName: view.player.name }, { size: 48 }),
    h('div', { class: 'ks-continue-text' },
      h('strong', null, `Continue as ${view.player.name}`),
      h('span', null, `${view.date.label} · ${clockTime(view.date.minutes)}${view.scenario ? ` · out at ${view.scenario.title}` : ''}`)),
    h('button', { class: 'ks-btn ks-btn-primary', type: 'button', on: { click: () => showGame() } }, 'Continue')) : null;

  const notice = client.notice?.message ? h('div', { class: 'ks-notice', attrs: { role: 'status' } }, client.notice.message) : null;

  const el = h('div', { class: 'ks-newgame' }, h('div', { class: 'ks-newgame-inner' },
    h('header', { class: 'ks-hero' },
      h('div', { class: 'ks-brand' }, 'Knight House'),
      h('h1', null, client.started ? 'Pick up where you left off' : 'Who are you this year?'),
      h('p', null, 'One school year at the house: nights out, the group chat, who ends up with who, and who is not speaking to who by spring.')),
    notice,
    continueCard,
    h('section', { attrs: { 'aria-label': 'Who you play' } },
      h('h2', { class: 'ks-section-title' }, client.started ? 'Or start over as' : 'Play as'),
      eligible.length ? h('div', { class: 'ks-cards' }, cards) : h('div', { class: 'kn-empty' }, 'Nobody in the cast can be played yet. Check the cast seed.')),
    h('section', { class: 'ks-start-row', attrs: { 'aria-label': 'Start' } },
      h('label', { class: 'ks-field' }, 'Seed (optional)', seed),
      startBtn,
      hint)));
  seed.addEventListener('keydown', (e) => { if (e.key === 'Enter') start(); });
  app.newGame?.remove();
  app.newGame = el;
  root.replaceChildren(...[el, app.game?.el].filter(Boolean));
  renderStart();
  (cards.find((c) => c.dataset.id === selected) ?? cards[0])?.focus({ preventScroll: true });
}

// ---- the game screen --------------------------------------------------------------------------------

function buildGame() {
  const phone = createPhone({
    client,
    modules: app.modules,
    extras: { launchMini },
    onShow: () => openPhone(),
    onHide: () => closePhone(),
  });
  const night = createNight({
    client,
    act,
    launchMini,
    undo,
    openApp: (id, params) => phone.openApp(id, params),
    scenarioTitle: (id) => app.titles.get(id) ?? String(id ?? 'party').replace(/_/g, ' '),
  });

  const who = h('div', { class: 'ks-who' });
  const when = h('div', { class: 'ks-when' });
  const conn = h('span', { class: 'ks-conn', hidden: true, attrs: { role: 'status' } }, 'Reconnecting…');
  const count = h('span', { class: 'ks-count', hidden: true });
  const toggle = h('button', {
    class: 'ks-btn ks-btn-small ks-phone-toggle', type: 'button', attrs: { 'aria-label': 'Phone', 'aria-expanded': 'false' },
    on: { click: () => (app.phoneOpen ? closePhone() : openPhone()) },
  }, h('span', { attrs: { 'aria-hidden': 'true' } }, '\u{1F4F1}'), h('span', { class: 'ks-toggle-word' }, 'Phone'), count);
  const camRooms = [
    ['auto', 'Auto Cam'],
    ['pool', 'Backyard'],
    ['firepit', 'Firepit'],
    ['dj', 'Living / DJ'],
    ['kitchen', 'Kitchen'],
    ['pong', 'Garage'],
    ['balcony', 'Balcony'],
    ['exterior', 'Front'],
  ];
  let activeCam = 'auto';
  const camButtons = camRooms.map(([room, label]) => h('button', {
    class: `ks-cam-pill${room === activeCam ? ' is-on' : ''}`,
    type: 'button',
    data: { cam: room },
    on: {
      click: () => {
        activeCam = room;
        for (const b of camButtons) b.classList.toggle('is-on', b.dataset.cam === room);
        app.stage3d?.contentWindow?.postMessage({ khDirector: 'camera', room }, location.origin);
      },
    },
  }, label));
  const camGroup = h('div', { class: 'ks-3d-cam-pills' }, camButtons);
  const venuePill = h('div', { class: 'ks-3d-venue-badge', hidden: true });
  const expandLogBtn = h('button', {
    class: 'ks-cam-pill ks-3d-log-btn',
    type: 'button',
    title: 'Expand or compact story caption log',
    on: {
      click: () => {
        const expanded = el.classList.toggle('ks-3d-log-expanded');
        expandLogBtn.classList.toggle('is-on', expanded);
        expandLogBtn.textContent = expanded ? 'Compact ▾' : 'Full Log ▴';
      },
    },
  }, 'Full Log ▴');
  const camBar = h('div', { class: 'ks-3d-cam-bar', attrs: { 'aria-label': '3D scene camera and view' } }, camGroup, venuePill, expandLogBtn);

  const fabCount = h('span', { class: 'ks-count', hidden: true });
  const phoneFab = h('button', {
    class: 'ks-btn ks-btn-primary ks-3d-phone-fab',
    type: 'button',
    attrs: { 'aria-label': 'Toggle Phone' },
    on: { click: () => (app.phoneOpen ? closePhone() : openPhone()) },
  }, h('span', { attrs: { 'aria-hidden': 'true' } }, '\u{1F4F1}'), h('span', null, 'Phone'), fabCount);

  let stage3d = null;
  const toggle3d = app.has3d ? h('button', {
    class: 'ks-btn ks-btn-small ks-btn-ghost', type: 'button', title: 'Toggle 3D Cinematic Mode (or Ctrl/Cmd+click to open full /3d/)',
    on: {
      click: (ev) => {
        if (ev.metaKey || ev.ctrlKey) { window.open('/3d/', '_blank', 'noopener'); return; }
        if (!stage3d) {
          stage3d = h('iframe', {
            src: '/3d/?clean=1',
            title: 'Knight House 3D Scene',
            style: { position: 'fixed', inset: '0', width: '100%', height: '100%', border: '0', zIndex: '0', pointerEvents: 'auto' },
            on: { load: () => sync3d(client.view, []) },
          });
          app.stage3d = stage3d;
          el.prepend(stage3d);
          el.classList.add('ks-3d-active');
          toggle3d.classList.add('ks-btn-primary');
          toggle3d.classList.remove('ks-btn-ghost');
          layoutChanged();
        } else {
          const on = stage3d.hidden;
          stage3d.hidden = !on;
          el.classList.toggle('ks-3d-active', on);
          toggle3d.classList.toggle('ks-btn-primary', on);
          toggle3d.classList.toggle('ks-btn-ghost', !on);
          layoutChanged();
          if (on) sync3d(client.view, []);
        }
      },
    },
  }, '🎬 3D View') : null;
  const menu = h('button', { class: 'ks-btn ks-btn-small ks-btn-ghost', type: 'button', title: 'New game or switch who you play', on: { click: () => showNewGame() } }, 'New game');
  const topbar = h('header', { class: 'ks-topbar' }, h('div', { class: 'ks-brand' }, 'Knight House'), who, when, h('span', { class: 'ks-spacer' }), conn, toggle3d, toggle, menu);

  const closeBtn = h('button', { class: 'ks-btn ks-btn-small ks-phone-close', type: 'button', on: { click: () => closePhone() } }, 'Close');
  const wrap = h('div', {
    class: 'ks-phone-wrap',
    on: { click: (e) => { if (e.target === wrap) closePhone(); } },
  }, closeBtn, phone.el);
  const nightCol = h('div', { class: 'ks-night-col' }, night.el);
  const cols = h('main', { class: 'ks-cols' }, nightCol, wrap);
  const el = h('div', { class: 'ks-game' }, topbar, camBar, cols, phoneFab);
  document.body.append(phone.pageLayer);
  app.night = night;
  app.phone = phone;
  app.game = { el, who, when, conn, count, fabCount, phoneFab, camGroup, venuePill, toggle, wrap, topbar, nightCol, closeBtn };
  phone.ready.then(() => { if (client.view && app.screen === 'game') renderTop(client.view); });
  narrowQuery.addEventListener('change', layoutChanged);
  layoutChanged();
}

function isDrawerPhoneMode() {
  return narrowQuery.matches || Boolean(app.game?.el.classList.contains('ks-3d-active'));
}

function setPhoneBackgroundInert(on) {
  if (!app.game) return;
  const useInert = on && narrowQuery.matches;
  app.game.topbar.inert = useInert;
  app.game.nightCol.inert = useInert;
}

function layoutChanged() {
  const drawer = isDrawerPhoneMode();
  if (!app.phone) return;
  app.phone.setDocked(drawer);
  if (!drawer) {
    app.phoneOpen = false;
    app.game.wrap.classList.remove('ks-open');
    setPhoneBackgroundInert(false);
  } else if (!app.phoneOpen) {
    app.game.wrap.classList.remove('ks-open');
    setPhoneBackgroundInert(false);
  }
  app.phone.setVisible(!drawer || app.phoneOpen);
  app.game.toggle.setAttribute('aria-expanded', String(app.phoneOpen));
}

function openPhone() {
  if (!isDrawerPhoneMode() || !app.game) return;
  if (!app.phoneOpen) {
    app.phoneOpen = true;
    app.game.wrap.classList.add('ks-open');
    app.phone.setVisible(true);
    setPhoneBackgroundInert(true);
    app.game.toggle.setAttribute('aria-expanded', 'true');
    const first = app.game.wrap.querySelector('button:not([disabled]), [tabindex="0"]');
    (first ?? app.game.closeBtn)?.focus({ preventScroll: true });
  }
}

function closePhone() {
  if (!app.phoneOpen || !app.game) return;
  app.phoneOpen = false;
  app.game.wrap.classList.remove('ks-open');
  app.phone.setVisible(false);
  setPhoneBackgroundInert(false);
  app.game.toggle.setAttribute('aria-expanded', 'false');
  (narrowQuery.matches ? app.game.toggle : app.game.phoneFab)?.focus({ preventScroll: true });
}

function showGame() {
  if (!client.view) {
    showNewGame();
    return;
  }
  if (!app.game) buildGame();
  app.screen = 'game';
  app.newGame?.remove();
  app.newGame = null;
  if (!app.game.el.isConnected) root.replaceChildren(app.game.el);
  app.game.el.hidden = false;
  render(client.view, []);
}

function renderTop(view) {
  const g = app.game;
  const key = `${view.player.id}`;
  if (g.who.dataset.key !== key) {
    g.who.dataset.key = key;
    g.who.replaceChildren(avatar({ id: view.player.id, displayName: view.player.name }, { size: 30 }), h('span', { class: 'ks-who-name' }, view.player.name));
  }
  const d = view.date;
  g.when.replaceChildren(`${d.label} · ${clockTime(d.minutes)}`, d.special ? h('span', { class: 'ks-when-special' }, ` · ${d.special}`) : '');
  const n = app.phone.unread(view);
  const badge = n > 99 ? '99+' : String(n);
  g.count.hidden = n <= 0;
  g.count.textContent = badge;
  if (g.fabCount) {
    g.fabCount.hidden = n <= 0;
    g.fabCount.textContent = badge;
  }
  const v = view.scenario?.venue;
  const offCampus = Boolean(v?.id && v.id !== 'knight_house');
  if (g.camGroup && g.venuePill) {
    g.camGroup.hidden = offCampus;
    g.venuePill.hidden = !offCampus;
    if (offCampus) g.venuePill.textContent = `${v.emoji ?? '📍'} ${v.name}`;
  }
  document.title = `Knight House · ${d.label}`;
}

function renderConnection() {
  if (!app.game) return;
  const down = !client.connected;
  if (down) app.downSince ??= Date.now();
  else app.downSince = null;
  app.game.conn.hidden = !(down && Date.now() - app.downSince > 3000);
}

function sync3d(view, outputs) {
  const win = app.stage3d?.contentWindow;
  if (!win || !view) return;
  try {
    win.postMessage({ khDirector: 'sync', view, outputs: outputs ?? [] }, location.origin);
  } catch { /* iframe still booting */ }
}

window.addEventListener('message', (ev) => {
  if (ev.origin === location.origin && ev.data?.khDirector === 'ready') sync3d(client.view, []);
});

function render(view, outputs) {
  if (!view) return;
  renderTop(view);
  app.night.update(view, outputs);
  app.phone.update(view, outputs);
  sync3d(view, outputs);
  for (const o of outputs ?? []) if (o?.type === 'toast' && o.text) app.phone.toast(o.text);
  // A night that starts from the phone (Invites can start the party) is run by the night panel: on a
  // narrow window, put the phone away so the night is what the player sees.
  if (app.phoneOpen && isDrawerPhoneMode() && (outputs ?? []).some((o) => o?.type === 'scenario' && o.event === 'start')) closePhone();
}

function onChange(view, outputs) {
  if (app.screen === 'game') {
    if (!view) {
      Promise.resolve(client.refresh?.()).catch(() => {}).finally(() => showNewGame());
    } else render(view, outputs);
  } else if (app.game) {
    // Keep the hidden game screen current so Continue shows the latest state.
    if (view) {
      app.night.update(view, []);
      app.phone.update(view, []);
    }
  }
}

// ---- mini-games -----------------------------------------------------------------------------------

async function launchMini(game, withIds = []) {
  const label = MINI_LABELS[game] ?? String(game ?? 'That game').replace(/_/g, ' ');
  if (app.mini) return;
  if (!Array.isArray(app.modules) || !app.modules.includes('minigames')) {
    pageToast(`${label} is not installed yet.`);
    return;
  }
  if (!client.view?.scenario) {
    pageToast('The night is over. The table and the decks are packed up.');
    return;
  }
  app.mini = { game };
  try {
    const mod = await import('./systems/minigames.mjs');
    if (typeof mod.launchMini !== 'function') {
      pageToast(`${label} is not installed yet.`);
      return;
    }
    if (narrowQuery.matches && app.phoneOpen) closePhone();
    const run = await mod.launchMini(game, [...(withIds ?? [])], { client, getView: () => client.view, host: document.body, toast: pageToast });
    app.mini = run;
    await run.closed;
  } catch (error) {
    console.error('mini-game failed to start', error);
    pageToast(`${label} would not start.`, { error: true });
  } finally {
    app.mini = null;
  }
}

// ---- keys -------------------------------------------------------------------------------------------

document.addEventListener('keydown', (e) => {
  if (app.screen !== 'game' || app.mini || e.defaultPrevented) return;
  const t = e.target instanceof HTMLElement ? e.target : null;
  const typing = Boolean(t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)));
  const inPhone = Boolean(t && app.phone?.contains(t));
  if (e.key === 'Escape') {
    if (typing && inPhone && app.phone?.back()) {
      t.blur();
      e.preventDefault();
      return;
    }
    if (typing) return;
    if (app.phone?.back()) e.preventDefault();
    else if (app.phoneOpen) {
      e.preventDefault();
      closePhone();
    }
    return;
  }
  if (typing || inPhone || e.altKey) return;
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    act('undo', () => undo());
    return;
  }
  if (e.ctrlKey || e.metaKey) return;
  if (e.key === ' ' || e.key === 'Enter') {
    const btn = t?.closest('button, a, [role="button"], summary');
    const keepFocused = btn && (!app.night?.running || app.phoneOpen || btn.matches('.kn-opt, [data-key="next"], .ks-topbar button, .ks-phone-wrap button'));
    if (keepFocused) return; // the focused control answers it
    if (app.night?.running && !app.phoneOpen) {
      e.preventDefault();
      app.night.next();
    }
    return;
  }
  if (/^[1-9]$/.test(e.key) && app.night?.waiting && !app.phoneOpen) {
    e.preventDefault();
    app.night.chooseIndex(Number(e.key) - 1);
  }
});

boot();
