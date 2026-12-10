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
import { h, avatar, clockTime, groupLabel, personOf, moodEmoji } from './systems/ui-kit.mjs';
import { createNight } from './systems/night.mjs';
import { createPhone } from './systems/phone.mjs';
import { openHeatCheck as launchHeatCheckOverlay } from './systems/heat-check.mjs';
import { createCrewIntel, computeHeatStars } from './systems/crew-intel.mjs';

const root = document.querySelector('[data-ks="app"]');
const narrowQuery = matchMedia('(max-width: 959px)');
const client = createClient();

const app = {
  client,
  screen: 'boot',
  modules: null,
  has3d: false,
  titles: new Map(),
  night: null,
  phone: null,
  game: null, // the game screen's nodes
  newGame: null,
  phoneOpen: false,
  mini: null, // the open mini-game overlay's handle (minigames.mjs), or { game } while it loads
  stage3d: null,
  stage3dReady: false,
  exploreOn: false,
  socialPop: null,
  snapModal: null,
  reactToast: null,
  heatCheckPop: null,
  crewIntel: null,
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
  closeSocialPop();
  closeSnapModal();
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

function closeHeatCheck() {
  if (!app.heatCheckPop) return;
  app.heatCheckPop.close();
  app.heatCheckPop = null;
}

function openHeatCheck(mode = null) {
  closeSocialPop();
  closeSnapModal();
  app.crewIntel?.close();
  closeHeatCheck();
  if (!client.view) return;
  app.heatCheckPop = openHeatCheckModal({
    client,
    getView: () => client.view,
    mode,
    toast: (msg) => pageToast(msg),
    postTo3d: (payload) => app.stage3d?.contentWindow?.postMessage(payload, location.origin),
    onComplete: (res) => {
      if (res?.outcome === 'win') app.crewIntel?.recordEvent('heat_check_win');
      else app.crewIntel?.evaluate(client.view);
    },
    onClose: () => {
      app.heatCheckPop = null;
    },
  });
}

function openHeatCheckModal(opts) {
  return launchHeatCheckOverlay(opts);
}

function openCrewIntel() {
  closeSocialPop();
  closeSnapModal();
  closeHeatCheck();
  app.crewIntel?.open();
}

function buildGame() {
  app.crewIntel = createCrewIntel({
    getView: () => client.view,
    toast: (msg) => pageToast(msg),
    onPickPerson: (id) => openSocialWheel(id),
    onLaunchHeatCheck: () => openHeatCheck(),
  });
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
    onHeatCheck: () => openHeatCheck(),
    onPersonClick: (id, ev) => {
      const r = ev?.currentTarget?.getBoundingClientRect?.();
      openSocialWheel(id, r ? r.left + r.width / 2 : null, r ? r.top : null);
    },
  });

  const who = h('div', { class: 'ks-who' });
  const when = h('div', { class: 'ks-when' });
  const heatPill = h('button', {
    class: 'ks-heat-pill',
    type: 'button',
    data: { action: 'heat-check', stars: '0' },
    title: 'Wanted Heat Level — click for a Heat Check encounter',
    on: { click: () => openHeatCheck() },
  }, '☆☆☆☆☆');
  const conn = h('span', { class: 'ks-conn', hidden: true, attrs: { role: 'status' } }, 'Reconnecting…');
  const count = h('span', { class: 'ks-count', hidden: true });
  const toggle = h('button', {
    class: 'ks-btn ks-btn-small ks-phone-toggle', type: 'button', attrs: { 'aria-label': 'Phone', 'aria-expanded': 'false' },
    on: { click: () => (app.phoneOpen ? closePhone() : openPhone()) },
  }, h('span', { attrs: { 'aria-hidden': 'true' } }, '\u{1F4F1}'), h('span', { class: 'ks-toggle-word' }, 'Phone'), count);
  const intelBtn = h('button', {
    class: 'ks-btn ks-btn-small ks-btn-ghost ks-intel-btn',
    type: 'button',
    data: { action: 'crew-intel' },
    title: 'Crew Intel Dossier, Tension Radar & Side Hustles',
    on: { click: () => (app.crewIntel?.isOpen() ? app.crewIntel.close() : openCrewIntel()) },
  }, '🎯 Intel');
  const intelBadge = h('span', { class: 'ks-chip', style: { padding: '1px 6px', fontSize: '10.5px' } }, '0/6');
  intelBtn.append(intelBadge);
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
        renderRoomActions(client.view);
      },
    },
  }, label));
  const camGroup = h('div', { class: 'ks-3d-cam-pills' }, camButtons);
  const venuePill = h('div', { class: 'ks-3d-venue-badge', hidden: true });
  let activeVenueStage = 'auto';
  const venueButtons = [
    ['chillers_rooftop', '🌆 Chillers 3D'],
    ['wall_st_plaza', '🧱 Wall St 3D'],
  ].map(([vid, label]) => h('button', {
    class: 'ks-cam-pill',
    type: 'button',
    data: { venueStage: vid },
    title: `Switch 3D stage to ${label}`,
    on: {
      click: () => {
        activeVenueStage = activeVenueStage === vid ? 'auto' : vid;
        for (const b of venueButtons) b.classList.toggle('is-on', b.dataset.venueStage === activeVenueStage);
        app.stage3d?.contentWindow?.postMessage({ khDirector: 'venue_stage', venue: activeVenueStage }, location.origin);
      },
    },
  }, label));
  let forensicsOn = false;
  const forensicsBtn = h('button', {
    class: 'ks-cam-pill',
    type: 'button',
    data: { action: 'toggle-forensics' },
    title: 'Inspect morning-after 3D clues around the house and clean up before Kelsey notices',
    on: {
      click: () => {
        forensicsOn = !forensicsOn;
        forensicsBtn.classList.toggle('is-on', forensicsOn);
        if (forensicsOn) {
          activeVenueStage = 'auto';
          for (const b of venueButtons) b.classList.remove('is-on');
        }
        app.stage3d?.contentWindow?.postMessage({ khDirector: 'forensics', on: forensicsOn }, location.origin);
      },
    },
  }, '🔍 Forensics');
  const exploreBtn = h('button', {
    class: 'ks-cam-pill',
    type: 'button',
    title: 'Walk freely around the house with WASD / joystick + drag look',
    on: { click: () => setExplore(!app.exploreOn) },
  }, '🚶 Explore');
  const snapBtn = h('button', {
    class: 'ks-cam-pill ks-cam-snap',
    type: 'button',
    title: 'Take a snapshot from the 3D scene and post to Feed',
    on: { click: () => openSnapModal() },
  }, '📸 Snap');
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
  const camBar = h('div', { class: 'ks-3d-cam-bar', attrs: { 'aria-label': '3D scene camera and view' } }, camGroup, venuePill, ...venueButtons, forensicsBtn, exploreBtn, snapBtn, expandLogBtn);
  const actionBar = h('div', { class: 'ks-3d-actions', attrs: { 'aria-label': 'Scene actions' } });

  const fabCount = h('span', { class: 'ks-count', hidden: true });
  const phoneFab = h('button', {
    class: 'ks-btn ks-btn-primary ks-3d-phone-fab',
    type: 'button',
    attrs: { 'aria-label': 'Toggle Phone' },
    on: { click: () => (app.phoneOpen ? closePhone() : openPhone()) },
  }, h('span', { attrs: { 'aria-hidden': 'true' } }, '\u{1F4F1}'), h('span', null, 'Phone'), fabCount);

  let stage3d = null;
  function setExplore(on) {
    app.exploreOn = Boolean(on);
    exploreBtn.classList.toggle('is-on', app.exploreOn);
    exploreBtn.textContent = app.exploreOn ? '🎬 Cam' : '🚶 Explore';
    el.classList.toggle('ks-3d-exploring', app.exploreOn);
    app.stage3d?.contentWindow?.postMessage({ khDirector: 'explore', on: app.exploreOn }, location.origin);
  }
  function set3dMode(on, { persist = false } = {}) {
    if (!app.has3d) return;
    if (persist) {
      try { localStorage.setItem('kh_view_mode', on ? '3d' : '2d'); } catch {}
    }
    if (on) {
      if (!stage3d) {
        stage3d = h('iframe', {
          src: '/3d/?clean=1',
          title: 'Knight House 3D Scene',
          style: { position: 'fixed', inset: '0', width: '100%', height: '100%', border: '0', zIndex: '0', pointerEvents: 'auto' },
          on: {
            load: () => {
              sync3d(client.view, []);
              if (app.exploreOn) app.stage3d?.contentWindow?.postMessage({ khDirector: 'explore', on: true }, location.origin);
            },
          },
        });
        app.stage3d = stage3d;
        app.stage3dReady = false;
        el.prepend(stage3d);
      } else {
        stage3d.hidden = false;
      }
      el.classList.add('ks-3d-active');
      if (toggle3d) {
        toggle3d.classList.add('ks-btn-primary');
        toggle3d.classList.remove('ks-btn-ghost');
        toggle3d.textContent = '📋 2D Classic';
      }
      layoutChanged();
      sync3d(client.view, []);
      renderRoomActions(client.view);
    } else {
      if (app.exploreOn) setExplore(false);
      if (stage3d) stage3d.hidden = true;
      el.classList.remove('ks-3d-active');
      if (toggle3d) {
        toggle3d.classList.remove('ks-btn-primary');
        toggle3d.classList.add('ks-btn-ghost');
        toggle3d.textContent = '🎬 3D World';
      }
      layoutChanged();
    }
  }
  const toggle3d = app.has3d ? h('button', {
    class: 'ks-btn ks-btn-small ks-btn-ghost', type: 'button', title: 'Switch between 3D World and 2D Classic view (Ctrl/Cmd+click to open standalone /3d/)',
    on: {
      click: (ev) => {
        if (ev.metaKey || ev.ctrlKey) { window.open('/3d/', '_blank', 'noopener'); return; }
        set3dMode(!el.classList.contains('ks-3d-active'), { persist: true });
      },
    },
  }, '🎬 3D World') : null;
  const menu = h('button', { class: 'ks-btn ks-btn-small ks-btn-ghost', type: 'button', title: 'New game or switch who you play', on: { click: () => showNewGame() } }, 'New game');
  const topbar = h('header', { class: 'ks-topbar' }, h('div', { class: 'ks-brand' }, 'Knight House'), who, when, heatPill, h('span', { class: 'ks-spacer' }), conn, intelBtn, toggle3d, toggle, menu);

  const closeBtn = h('button', { class: 'ks-btn ks-btn-small ks-phone-close', type: 'button', on: { click: () => closePhone() } }, 'Close');
  const wrap = h('div', {
    class: 'ks-phone-wrap',
    on: { click: (e) => { if (e.target === wrap) closePhone(); } },
  }, closeBtn, phone.el);
  const nightCol = h('div', { class: 'ks-night-col' }, night.el);
  const cols = h('main', { class: 'ks-cols' }, nightCol, wrap);
  const el = h('div', { class: 'ks-game' }, topbar, camBar, actionBar, cols, phoneFab);
  document.body.append(phone.pageLayer);
  app.night = night;
  app.phone = phone;
  app.game = {
    el, who, when, heatPill, intelBtn, intelBadge, conn, count, fabCount, phoneFab, camGroup, venuePill, actionBar, toggle, wrap, topbar, nightCol, closeBtn,
    set3dMode, getActiveCam: () => activeCam, setExplore,
  };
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

let initialized3dDefault = false;
function prefers3dDefault() {
  if (!app.has3d) return false;
  try {
    const pref = localStorage.getItem('kh_view_mode');
    if (pref === '3d') return true;
    if (pref === '2d') return false;
  } catch {}
  if (typeof navigator !== 'undefined' && navigator.webdriver) return false;
  try {
    const probe = document.createElement('canvas');
    return Boolean(probe.getContext('webgl2') || probe.getContext('webgl'));
  } catch {
    return false;
  }
}

function getRoomActions(view) {
  const v = view?.scenario?.venue;
  const offCampus = Boolean(v?.id && v.id !== 'knight_house');
  const hot = Number(view?.world?.houseHeat ?? 0) >= 24 || Number(view?.world?.drama ?? 0) >= 40;
  let list;
  if (offCampus) {
    list = [
      { kind: 'react', reactionType: 'bought_round', label: '🍻 Buy a Round' },
      { kind: 'react', reactionType: 'started_chant', label: '📣 Start a Chant' },
      { kind: 'react', reactionType: 'made_shots', label: '🥃 Order Shots' },
      { kind: 'react', reactionType: 'suggested_road_trip', label: '🚗 Late Night Run' },
    ];
    if (['downtown_club', 'warehouse_rave', 'concert_venue', 'tinker_field', 'festival_grounds'].includes(v.id)) {
      list.unshift({ kind: 'mini', game: 'dj_booth', label: '🎧 DJ Set' });
    }
    if (hot) list.push({ kind: 'heat_check', label: '🔥 Heat Check' });
    return list;
  }
  const cam = app.game?.getActiveCam?.() || 'auto';
  switch (cam) {
    case 'kitchen':
      list = [
        { kind: 'react', reactionType: 'made_shots', label: '🥂 Pour Shots' },
        { kind: 'react', reactionType: 'ate_leftovers', targetNeed: 'explicit', label: '🍕 Raid Fridge' },
        { kind: 'react', reactionType: 'cleaned_up', label: '🧹 Tidy Counter' },
      ];
      break;
    case 'pong':
      list = [
        { kind: 'mini', game: 'beer_pong', label: '🏓 Play Beer Pong' },
        { kind: 'react', reactionType: 'joined_smoke_circle', label: '🌿 Garage Circle' },
        { kind: 'react', reactionType: 'cleaned_up', label: '🧹 Pick Up Cups' },
      ];
      break;
    case 'dj':
      list = [
        { kind: 'mini', game: 'dj_booth', label: '🎧 Jump on DJ Decks' },
        { kind: 'react', reactionType: 'aux_hijack', label: '🎵 Take the Aux' },
        { kind: 'react', reactionType: 'started_chant', label: '🙌 Start a Chant' },
      ];
      break;
    case 'firepit':
      list = [
        { kind: 'react', reactionType: 'started_chant', label: '🔥 Rally Firepit' },
        { kind: 'react', reactionType: 'joined_smoke_circle', label: '🌙 Chill Circle' },
        { kind: 'react', reactionType: 'bought_round', label: '🍻 Crack Cooler' },
      ];
      break;
    case 'balcony':
      list = [
        { kind: 'react', reactionType: 'climbed_on_roof', label: '🪜 Climb to Roof' },
        { kind: 'react', reactionType: 'started_chant', label: '📣 Shout Below' },
      ];
      break;
    case 'exterior':
      list = [
        { kind: 'react', reactionType: 'suggested_road_trip', label: '🚗 Pitch Road Trip' },
        { kind: 'react', reactionType: 'pet_fed', targetId: 'grizzly', label: '🐾 Call Grizzly' },
      ];
      break;
    default:
      list = [
        { kind: 'react', reactionType: 'jumped_in_pool', label: '💦 Jump in Pool' },
        { kind: 'react', reactionType: 'bought_round', label: '🧊 Grab Cooler Round' },
        { kind: 'react', reactionType: 'pet_fed', targetId: 'grizzly', label: '🐾 Pet Grizzly' },
        { kind: 'react', reactionType: 'made_shots', label: '🥂 Pour Shots' },
      ];
      break;
  }
  if (hot) list.push({ kind: 'heat_check', label: '🔥 Heat Check' });
  return list;
}

function renderRoomActions(view) {
  const bar = app.game?.actionBar;
  if (!bar) return;
  if (!view) {
    bar.replaceChildren();
    bar.hidden = true;
    return;
  }
  const actions = getRoomActions(view);
  bar.hidden = actions.length === 0;
  bar.replaceChildren(...actions.map((item) => h('button', {
    class: 'ks-act-pill',
    type: 'button',
    on: {
      click: () => {
        if (item.kind === 'mini') launchMini(item.game);
        else if (item.kind === 'heat_check') openHeatCheck();
        else runWorldReaction(item.reactionType, item.targetId ?? null, item.label, { explicitTarget: item.targetNeed === 'explicit' });
      },
    },
  }, item.label)));
}

let reactToastTimer = null;
function showReactionToast(reaction, titleLabel, view) {
  app.reactToast?.remove();
  clearTimeout(reactToastTimer);
  if (!reaction) return;
  const v = view ?? client.view;
  const sp = reaction.speakerId ? personOf(v, reaction.speakerId) : null;
  const by = reaction.bystanderId ? personOf(v, reaction.bystanderId) : null;
  const chips = [];
  const pushDelta = (label, n, goodUp = true) => {
    if (!n) return;
    const cls = (n > 0) === goodUp ? 'is-good' : 'is-bad';
    chips.push(h('span', { class: ['ks-react-chip', cls] }, `${label} ${n > 0 ? `+${n}` : n}`));
  };
  pushDelta('Trust', reaction.trustDelta, true);
  pushDelta('Energy', reaction.partyEnergyDelta, true);
  pushDelta('Heat', reaction.houseHeatDelta, false);
  pushDelta('Drama', reaction.dramaDelta, false);
  pushDelta('Rep', reaction.campusRepDelta, true);

  const box = h('div', { class: 'ks-react-toast', attrs: { role: 'status' } },
    h('div', { class: 'ks-react-head' },
      sp ? avatar(sp, { size: 22 }) : null,
      h('span', null, `${sp ? sp.displayName : 'House'} · ${String(titleLabel || 'Moment')}`),
      reaction.newMood ? h('span', { style: { marginLeft: 'auto' } }, `${moodEmoji(reaction.newMood)} ${reaction.newMood}`) : null),
    reaction.dialogue ? h('div', { class: 'ks-react-line' }, `"${reaction.dialogue}"`) : null,
    reaction.bystanderReaction && by ? h('div', { class: 'ks-react-by' }, `${by.displayName}: "${reaction.bystanderReaction}"`) : null,
    chips.length ? h('div', { class: 'ks-react-deltas' }, chips) : null);
  box.addEventListener('click', () => {
    box.remove();
    if (app.reactToast === box) app.reactToast = null;
  });
  document.body.append(box);
  app.reactToast = box;
  reactToastTimer = setTimeout(() => {
    if (app.reactToast === box) {
      box.remove();
      app.reactToast = null;
    }
  }, 4800);
}

let reactBusy = false;
async function runWorldReaction(reactionType, targetId = null, label = 'Moment', { explicitTarget = false } = {}) {
  const v = client.view;
  if (!v?.player?.id || reactBusy) return null;
  let resolvedTarget = targetId;
  if (reactionType === 'pet_fed') resolvedTarget = 'grizzly';
  if (!resolvedTarget && explicitTarget) {
    const presentIds = v.scenario?.present ?? [];
    const resident = (v.cast ?? []).find((c) => !c.isPlayer && !c.isPet && (presentIds.length ? presentIds.includes(c.id) : c.isResident));
    resolvedTarget = resident?.id ?? (v.player.id === 'kelsey' ? 'taran' : 'kelsey');
  }
  reactBusy = true;
  try {
    const event = { type: reactionType, actorId: v.player.id, ...(resolvedTarget ? { targetId: resolvedTarget } : {}) };
    const ans = await act(label || 'react', () => client.react(event));
    if (reactionType === 'pet_fed') {
      app.stage3d?.contentWindow?.postMessage({ khDirector: 'grizzly_zoomies' }, location.origin);
    }
    const reaction = ans?.reaction ?? (ans?.outputs ?? []).find((o) => o?.type === 'reaction' && o.reaction)?.reaction;
    if (reaction) showReactionToast(reaction, label, ans.view ?? client.view);
    else if (ans) pageToast(label || 'Done');
    return ans;
  } finally {
    reactBusy = false;
  }
}

function closeSocialPop() {
  if (!app.socialPop) return;
  app.socialPop.cleanup?.();
  app.socialPop.node.remove();
  app.socialPop = null;
}

const SOCIAL_ACTIONS = [
  ['compliment', '✨ Compliment'],
  ['flirted', '💫 Flirt'],
  ['shared_secret', '🤫 Share Secret'],
  ['insult', '🔥 Roast'],
  ['apology', '🤝 Apologize'],
  ['defended', '🛡️ Back Them Up'],
];

function openSocialWheel(personId, screenX = null, screenY = null) {
  closeSocialPop();
  const v = client.view;
  if (!v) return;
  const p = personOf(v, personId);
  if (!p || p.isPlayer) return;
  if (p.isPet) {
    runWorldReaction('pet_fed', 'grizzly', 'Pet Grizzly');
    return;
  }
  const trust = Math.max(0, Math.min(100, Math.round(p.rel?.trust ?? 50)));
  const tension = Math.max(0, Math.min(100, Math.round(p.rel?.tension ?? 0)));
  const statusTag = p.rel?.status && p.rel.status !== 'none' ? ` · ${p.rel.status}` : '';
  const closeBtn = h('button', { class: 'ks-social-close', type: 'button', attrs: { 'aria-label': 'Close' }, on: { click: () => closeSocialPop() } }, '✕');
  const node = h('div', { class: 'ks-social-pop', attrs: { role: 'dialog', 'aria-label': p.displayName } },
    h('div', { class: 'ks-social-head' },
      avatar(p, { size: 42 }),
      h('div', { class: 'ks-social-meta' },
        h('div', { class: 'ks-social-name' }, p.displayName),
        h('div', { class: 'ks-social-sub' }, `${p.isResident ? 'Resident' : 'Crew'}${p.mood ? ` · ${moodEmoji(p.mood)} ${p.mood}` : ''}${statusTag}`)),
      closeBtn),
    h('div', { class: 'ks-social-bars' },
      h('div', { class: 'ks-social-bar' },
        h('span', null, 'Trust ', h('b', null, String(trust))),
        h('div', { class: 'ks-social-track' }, h('i', { style: { width: `${trust}%`, background: 'var(--kh-teal)' } }))),
      h('div', { class: 'ks-social-bar' },
        h('span', null, 'Tension ', h('b', null, String(tension))),
        h('div', { class: 'ks-social-track' }, h('i', { style: { width: `${tension}%`, background: 'var(--kh-pink)' } })))),
    h('div', { class: 'ks-social-grid' }, SOCIAL_ACTIONS.map(([type, label]) => h('button', {
      class: 'ks-social-act',
      type: 'button',
      on: {
        click: () => {
          closeSocialPop();
          runWorldReaction(type, p.id, label);
        },
      },
    }, label))),
    h('div', { class: 'ks-social-foot' },
      h('button', {
        class: 'ks-btn ks-btn-small ks-btn-ghost',
        type: 'button',
        style: { width: '100%' },
        on: {
          click: () => {
            closeSocialPop();
            openPhone();
            app.phone.openApp('people', { personId: p.id });
          },
        },
      }, '👤 Profile & DM')));

  const W = window.innerWidth || 1280;
  const H = window.innerHeight || 720;
  const left = Math.max(12, Math.min(W - 328, (screenX ?? W / 2) - 158));
  const top = Math.max(66, Math.min(H - 290, (screenY ?? H * 0.42) - 180));
  node.style.left = `${Math.round(left)}px`;
  node.style.top = `${Math.round(top)}px`;
  document.body.append(node);

  const onOutside = (ev) => {
    if (ev.target instanceof Node && !node.contains(ev.target)) closeSocialPop();
  };
  const timer = setTimeout(() => document.addEventListener('pointerdown', onOutside), 0);
  app.socialPop = {
    node,
    cleanup: () => {
      clearTimeout(timer);
      document.removeEventListener('pointerdown', onOutside);
    },
  };
}

let snapCounter = 0;
const pendingSnaps = new Map();
function makeFallbackSnapPhoto(v) {
  const c = document.createElement('canvas');
  c.width = 480;
  c.height = 270;
  const ctx = c.getContext('2d');
  if (ctx) {
    const g = ctx.createLinearGradient(0, 0, 480, 270);
    g.addColorStop(0, '#131b33');
    g.addColorStop(0.55, '#1d2d4e');
    g.addColorStop(1, '#311432');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 480, 270);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
    ctx.font = '700 22px system-ui, sans-serif';
    ctx.fillText('KNIGHT HOUSE', 24, 52);
    ctx.fillStyle = 'rgba(45, 226, 230, 0.85)';
    ctx.font = '600 15px system-ui, sans-serif';
    ctx.fillText(v?.scenario ? `${v.scenario.title}` : `${v?.date?.label ?? 'Tonight'}`, 24, 82);
  }
  return c.toDataURL('image/jpeg', 0.85);
}

function requestSceneSnap() {
  const v = client.view;
  const win = app.stage3d && !app.stage3d.hidden ? app.stage3d.contentWindow : null;
  if (!win) return Promise.resolve({ photo: makeFallbackSnapPhoto(v), with: [], room: null });
  const requestId = `snap-${++snapCounter}`;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingSnaps.delete(requestId);
      resolve({ photo: makeFallbackSnapPhoto(v), with: [], room: null });
    }, app.stage3dReady ? 25000 : 1200);
    pendingSnaps.set(requestId, (payload) => {
      clearTimeout(timer);
      pendingSnaps.delete(requestId);
      resolve({
        photo: payload?.photo || makeFallbackSnapPhoto(v),
        with: Array.isArray(payload?.with) ? payload.with : [],
        room: payload?.room || null,
      });
    });
    try {
      win.postMessage({ khDirector: 'capture_snap', requestId }, location.origin);
    } catch {
      clearTimeout(timer);
      pendingSnaps.delete(requestId);
      resolve({ photo: makeFallbackSnapPhoto(v), with: [], room: null });
    }
  });
}

function closeSnapModal() {
  if (!app.snapModal) return;
  app.snapModal.remove();
  app.snapModal = null;
}

async function openSnapModal() {
  closeSocialPop();
  closeSnapModal();
  const v = client.view;
  if (!v) return;
  const snap = await requestSceneSnap();
  let kind = 'story';
  const presentHumans = (v.scenario?.present ?? []).filter((id) => {
    const c = personOf(v, id);
    return !c.isPlayer && !c.isPet;
  });
  const candidates = [...new Set([...(snap.with ?? []), ...presentHumans, ...((v.cast ?? []).filter((c) => !c.isPlayer && !c.isPet && c.isResident).map((c) => c.id))])].slice(0, 6);
  const selectedWith = new Set((snap.with?.length ? snap.with : presentHumans.slice(0, 3)).filter((id) => candidates.includes(id)));

  const captionInput = h('input', {
    class: 'ks-input',
    type: 'text',
    maxLength: 160,
    value: v.scenario ? `${v.scenario.title} — ${snap.room || 'right now'}` : 'At the house right now',
    attrs: { placeholder: 'Add a caption…', 'aria-label': 'Snap caption' },
  });
  const storyBtn = h('button', { class: 'ks-cam-pill is-on', type: 'button', on: { click: () => { kind = 'story'; syncKind(); } } }, 'Story');
  const postBtn = h('button', { class: 'ks-cam-pill', type: 'button', on: { click: () => { kind = 'post'; syncKind(); } } }, 'Feed Post');
  function syncKind() {
    storyBtn.classList.toggle('is-on', kind === 'story');
    postBtn.classList.toggle('is-on', kind === 'post');
  }
  const tagChips = candidates.map((id) => {
    const p = personOf(v, id);
    const chip = h('button', {
      class: ['ks-snap-tag', selectedWith.has(id) ? 'is-on' : ''],
      type: 'button',
      on: {
        click: () => {
          if (selectedWith.has(id)) selectedWith.delete(id);
          else selectedWith.add(id);
          chip.classList.toggle('is-on', selectedWith.has(id));
        },
      },
    }, p.displayName);
    return chip;
  });
  const submitBtn = h('button', {
    class: 'ks-btn ks-btn-primary',
    type: 'button',
    on: {
      click: async () => {
        submitBtn.disabled = true;
        const caption = captionInput.value.trim() || 'Caught on camera at the house';
        const ans = await act('post snap', () => client.postSnap({
          caption,
          kind,
          with: [...selectedWith],
          photo: snap.photo,
          risk: 'hype',
        }));
        if (ans) {
          closeSnapModal();
          app.crewIntel?.recordEvent('snap_posted');
          pageToast(kind === 'story' ? 'Posted Snap to Stories!' : 'Posted Snap to Feed!');
          openPhone();
          app.phone.openApp('feed');
        } else {
          submitBtn.disabled = false;
        }
      },
    },
  }, 'Post to Feed');

  const modal = h('div', {
    class: 'ks-snap-modal',
    attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Post 3D Snap' },
    on: { click: (ev) => { if (ev.target === modal) closeSnapModal(); } },
  }, h('div', { class: 'ks-snap-card' },
    h('div', { class: 'ks-snap-head' },
      h('h2', null, '📸 Snap & Post'),
      h('button', { class: 'ks-social-close', type: 'button', attrs: { 'aria-label': 'Close' }, on: { click: () => closeSnapModal() } }, '✕')),
    h('img', { class: 'ks-snap-preview', src: snap.photo, attrs: { alt: 'Captured Knight House snapshot' } }),
    h('div', { class: 'ks-snap-seg' }, storyBtn, postBtn),
    captionInput,
    tagChips.length ? h('div', { class: 'ks-snap-tags' }, tagChips) : null,
    h('div', { style: { display: 'flex', gap: '8px', justifyContent: 'flex-end' } },
      h('button', { class: 'ks-btn ks-btn-ghost ks-btn-small', type: 'button', on: { click: () => closeSnapModal() } }, 'Cancel'),
      submitBtn)));
  document.body.append(modal);
  app.snapModal = modal;
  captionInput.focus({ preventScroll: true });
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
  if (!initialized3dDefault) {
    initialized3dDefault = true;
    if (prefers3dDefault()) app.game.set3dMode(true);
  }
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
  const stars = computeHeatStars(view);
  if (g.heatPill) {
    g.heatPill.textContent = `${'★'.repeat(stars)}${'☆'.repeat(5 - stars)}`;
    g.heatPill.dataset.stars = String(stars);
    g.heatPill.classList.toggle('is-hot', stars >= 2);
    g.heatPill.classList.toggle('is-raid', stars >= 3);
    g.heatPill.title = `Wanted Heat ${Math.round(Number(view.world?.houseHeat ?? 0))}/100 (${stars}★) — click for Heat Check`;
  }
  if (g.intelBadge && app.crewIntel) {
    const summary = app.crewIntel.evaluate(view);
    g.intelBadge.textContent = summary.badge;
  }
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
  renderRoomActions(view);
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
    win.postMessage({
      khDirector: 'heat_level',
      stars: computeHeatStars(view),
      houseHeat: Number(view.world?.houseHeat ?? 0),
      drama: Number(view.world?.drama ?? 0),
      partyEnergy: Number(view.world?.partyEnergy ?? 0),
    }, location.origin);
  } catch { /* iframe still booting */ }
}

window.addEventListener('message', (ev) => {
  if (ev.origin !== location.origin || !ev.data) return;
  if (ev.data.khDirector === 'ready') {
    app.stage3dReady = true;
    sync3d(client.view, []);
    if (app.exploreOn) app.stage3d?.contentWindow?.postMessage({ khDirector: 'explore', on: true }, location.origin);
    return;
  }
  if (ev.data.khDirector === 'snap_captured') {
    const cb = pendingSnaps.get(ev.data.requestId);
    if (cb) cb(ev.data);
    return;
  }
  if (ev.data.khDirector === 'event') {
    if (ev.data.type === 'pick_character' && ev.data.dirId) {
      const rect = app.stage3d?.getBoundingClientRect();
      const sx = rect && typeof ev.data.screenX === 'number' ? rect.left + ev.data.screenX : null;
      const sy = rect && typeof ev.data.screenY === 'number' ? rect.top + ev.data.screenY : null;
      openSocialWheel(ev.data.dirId, sx, sy);
    } else if (ev.data.type === 'world_action' && ev.data.reactionType) {
      runWorldReaction(ev.data.reactionType, ev.data.targetId ?? null, ev.data.label ?? 'Moment', { explicitTarget: ev.data.reactionType === 'ate_leftovers' });
    } else if (ev.data.type === 'launch_minigame' && ev.data.game) {
      launchMini(ev.data.game);
    } else if (ev.data.type === 'heat_check') {
      openHeatCheck(ev.data.mode ?? null);
    } else if (ev.data.type === 'forensic_clue') {
      const note = ev.data.detail ? `${ev.data.title} — ${ev.data.detail}` : (ev.data.title || 'Forensic clue cleared');
      pageToast(`🔍 ${note}`);
      runWorldReaction(ev.data.reactionType || 'cleaned_up', 'kelsey', ev.data.title || 'Morning Forensics');
    }
  }
});

function render(view, outputs) {
  if (!view) return;
  renderTop(view);
  app.night.update(view, outputs);
  app.phone.update(view, outputs);
  app.crewIntel?.evaluate(view);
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
    app.crewIntel?.recordEvent('minigame_played');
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
    if (app.heatCheckPop) {
      e.preventDefault();
      closeHeatCheck();
      return;
    }
    if (app.crewIntel?.isOpen()) {
      e.preventDefault();
      app.crewIntel.close();
      return;
    }
    if (app.snapModal) {
      e.preventDefault();
      closeSnapModal();
      return;
    }
    if (app.socialPop) {
      e.preventDefault();
      closeSocialPop();
      return;
    }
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
  if (app.snapModal || app.heatCheckPop || app.crewIntel?.isOpen() || typing || inPhone || e.altKey) return;
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    act('undo', () => undo());
    return;
  }
  if (e.ctrlKey || e.metaKey) return;
  if (e.key === ' ' || e.key === 'Enter') {
    const btn = t?.closest('button, a, [role="button"], summary');
    const keepFocused = btn && (!app.night?.running || app.phoneOpen || btn.matches('.kn-opt, [data-key="next"], .ks-topbar button, .ks-phone-wrap button, .ks-social-pop button, .ks-3d-actions button, .ks-3d-cam-bar button'));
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
