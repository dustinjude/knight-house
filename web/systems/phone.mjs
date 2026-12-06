// The in-game phone: the frame, a status bar with the in-game time and date, a home screen of app
// icons with unread badges, opening and closing apps, banner notifications and toasts.
//
//   import { createPhone, PHONE_APPS } from './phone.mjs';
//   const phone = createPhone({ client, modules, extras: { launchMini }, onShow, onHide });
//   container.append(phone.el); document.body.append(phone.pageLayer);
//   phone.update(view, outputs)          // after every change (main.mjs does this through client.subscribe)
//   phone.openApp('chat', { threadId })  // also ctx.openApp inside every app
//   phone.back() -> bool                 // the open app's back() first, then home; false when already home
//   phone.goHome(), phone.toast(text), phone.unread(view), phone.setVisible(bool), phone.setDocked(bool)
//
// Apps are loaded with import() from web/systems/<module>.mjs. A module that is missing, fails to load
// or exports no usable `app` gets a dimmed tile and a "not installed yet" screen instead. `modules` is
// the list from GET /api/dev/systems (so a missing file is never requested and the console stays
// clean); pass null to try every module.
//
// Each app is mounted as app.mount(root, ctx) with
//   ctx = { client, getView(), openApp(id, params), toast(text), params, goHome(), launchMini(game, withIds) }
// and gets update(view, outputs) after every change while it is open; destroy() when it closes; back()
// when the player presses back (true: handled inside the app, false: go home).
// Banners: a chat message from someone else, or an RSVP, while the player is not looking at that
// thread. When the Chat app is open the phone asks its handle which thread is on screen, through
// handle.currentThreadId() or handle.threadId if the app offers one; otherwise it stays quiet while
// Chat is open.

import { h, avatar, clockTime, personOf, reducedMotion, hashString } from './ui-kit.mjs';

export const PHONE_APPS = Object.freeze([
  Object.freeze({ id: 'chat', module: 'phone-chat', title: 'Chat', icon: '\u{1F4AC}', tint: ['#22c1d6', '#0b4f66'] }),
  Object.freeze({ id: 'feed', module: 'phone-feed', title: 'Feed', icon: '\u{2728}', tint: ['#ff4fa6', '#6d1c5e'] }),
  Object.freeze({ id: 'invites', module: 'party-invites', title: 'Invites', icon: '\u{1F389}', tint: ['#ffbe5c', '#9a4d16'] }),
  Object.freeze({ id: 'people', module: 'phone-people', title: 'People', icon: '\u{1F465}', tint: ['#8b7dff', '#33287f'] }),
]);

const RSVP_WORD = { yes: 'Going', maybe: 'Maybe', no: "Can't" };
const BANNER_MS = 5200;
const PAGE_BANNER_MS = 3600;

export function createPhone({ client, modules = null, extras = {}, onShow = () => {}, onHide = () => {} } = {}) {
  const entries = PHONE_APPS.map((def) => ({ ...def, app: null, state: 'loading', reason: '' }));
  let current = null; // { entry, root, handle, params }
  let lastView = null;
  let visible = true;
  let docked = false;
  let destroyed = false;
  const timers = new Set();

  // ---- the frame --------------------------------------------------------------------------------

  const timeEl = h('span', { class: 'kp-status-time' }, '--:--');
  const dateEl = h('span', { class: 'kp-status-date' });
  const status = h('div', { class: 'kp-status' },
    timeEl,
    h('span', { class: 'kp-status-right', attrs: { 'aria-hidden': 'true' } },
      dateEl,
      h('span', { class: 'kp-bars' }, h('i'), h('i'), h('i'), h('i')),
      h('span', { class: 'kp-battery' }, h('i'))));

  const clockTimeEl = h('span');
  const clockAmPm = h('span', { class: 'kp-clock-ampm' });
  const clockDate = h('div', { class: 'kp-clock-date' });
  const clockTag = h('div', { class: 'kp-clock-tag', hidden: true });
  const notesTitle = h('div', { class: 'kp-notes-title' }, h('span', { text: 'Notifications' }));
  const notesList = h('div', { class: 'kp-notes', attrs: { role: 'list', 'aria-label': 'Notifications' } });
  const dock = h('div', { class: 'kp-dock', attrs: { role: 'group', 'aria-label': 'Apps' } });
  const wall = h('div', { class: 'kp-wall', attrs: { 'aria-hidden': 'true' } });
  for (let i = 0; i < 26; i++) {
    const r = hashString(`star${i}`);
    const size = 1 + (r % 3) * 0.6;
    wall.append(h('i', { style: { left: `${r % 100}%`, top: `${(r >>> 8) % 62}%`, width: `${size}px`, height: `${size}px`, opacity: String(0.2 + ((r >>> 16) % 50) / 100) } }));
  }
  const home = h('div', { class: 'kp-home' },
    wall,
    h('div', { class: 'kp-clock' }, h('div', { class: 'kp-clock-time' }, clockTimeEl, clockAmPm), clockDate, clockTag),
    notesTitle,
    notesList,
    dock);

  const layer = h('div', { class: 'kp-layer', hidden: true });
  const banners = h('div', { class: 'kp-banners', attrs: { 'aria-live': 'polite' } });
  const toasts = h('div', { class: 'kp-toasts', attrs: { 'aria-live': 'polite' } });
  const body = h('div', { class: 'kp-body' }, home, layer, toasts);

  const backBtn = h('button', {
    class: 'kp-nav-btn', type: 'button', title: 'Back (Esc)', attrs: { 'aria-label': 'Back' },
    on: { click: () => back() },
  }, chevron());
  const pill = h('button', { class: 'kp-pill', type: 'button', title: 'Home', attrs: { 'aria-label': 'Home' }, on: { click: () => goHome() } }, h('i'));
  const hideBtn = h('button', {
    class: 'kp-nav-btn', type: 'button', title: 'Put the phone away', attrs: { 'aria-label': 'Put the phone away' }, hidden: true,
    on: { click: () => onHide() },
  }, '\u{2304}');
  const nav = h('div', { class: 'kp-nav' }, backBtn, pill, h('span', { style: { display: 'grid', justifyItems: 'center' } }, hideBtn));

  const screen = h('div', { class: 'kp-screen kp-home-on', attrs: { role: 'region', 'aria-label': 'Phone' } }, status, body, banners, nav);
  const el = h('div', { class: 'kp-device' }, screen);
  const pageLayer = h('div', { class: 'ks-page-banners', attrs: { 'aria-live': 'polite' } });

  function chevron() {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', 'M15 5l-7 7 7 7');
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '2.4');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
    svg.append(path);
    return svg;
  }

  // ---- tiles ------------------------------------------------------------------------------------

  for (const entry of entries) {
    entry.badgeEl = h('span', { class: 'kp-badge', hidden: true });
    entry.iconEl = h('span', { class: 'kp-icon', style: { '--kp-a': entry.tint[0], '--kp-b': entry.tint[1] } }, h('span', { attrs: { 'aria-hidden': 'true' } }, entry.icon), entry.badgeEl);
    entry.labelEl = h('span', { class: 'kp-tile-label' }, entry.title);
    entry.tile = h('button', {
      class: 'kp-tile kp-tile-loading', type: 'button', data: { app: entry.id },
      attrs: { 'aria-label': entry.title }, on: { click: () => openApp(entry.id) },
    }, entry.iconEl, entry.labelEl);
    dock.append(entry.tile);
  }

  function renderTile(entry) {
    const off = entry.state === 'missing' || entry.state === 'broken';
    entry.tile.classList.toggle('kp-tile-off', off);
    entry.tile.classList.toggle('kp-tile-loading', entry.state === 'loading');
    entry.iconEl.firstChild.textContent = entry.icon;
    entry.labelEl.textContent = entry.title;
    entry.tile.setAttribute('aria-label', off ? `${entry.title} (not installed yet)` : entry.title);
    entry.tile.title = off ? `${entry.title} is not installed yet` : entry.title;
  }

  async function loadEntry(entry) {
    if (Array.isArray(modules) && !modules.includes(entry.module)) {
      entry.state = 'missing';
      return;
    }
    try {
      const mod = await import(`./${entry.module}.mjs`);
      const app = mod?.app;
      if (!app || typeof app.mount !== 'function') {
        entry.state = 'broken';
        entry.reason = 'The module has no app to open.';
      } else {
        entry.app = app;
        entry.state = 'ready';
        if (typeof app.title === 'string' && app.title.trim()) entry.title = app.title.trim();
        if (typeof app.icon === 'string' && app.icon.trim()) entry.icon = app.icon.trim();
      }
    } catch (error) {
      entry.state = 'broken';
      entry.reason = String(error?.message ?? error);
      console.warn(`phone: ${entry.module}.mjs did not load`, error);
    }
  }

  const ready = Promise.all(entries.map(async (entry) => {
    await loadEntry(entry);
    if (destroyed) return;
    renderTile(entry);
    if (lastView) renderBadges(lastView);
    if (current?.entry === entry && !current.handle) mountCurrent();
  }));

  // ---- apps -------------------------------------------------------------------------------------

  function makeCtx(params) {
    return {
      client,
      getView: () => client?.view ?? lastView,
      openApp: (id, p) => openApp(id, p),
      toast: (t) => toast(t),
      params: { ...(params ?? {}) },
      goHome: () => goHome(),
      ...extras,
    };
  }

  function showMissing(entry, root) {
    const broken = entry.state === 'broken';
    const loading = entry.state === 'loading';
    root.replaceChildren(h('div', { class: 'kp-missing' },
      h('span', { class: 'kp-icon', style: { '--kp-a': entry.tint[0], '--kp-b': entry.tint[1] } }, entry.icon),
      h('h2', { text: loading ? `Opening ${entry.title}…` : `${entry.title} isn't installed yet` }),
      loading ? null : h('p', { text: broken
        ? `${entry.title} is still being built and would not open. Give it another update.`
        : `${entry.title} is still being built. It'll show up here after the next update.` }),
      loading ? null : h('button', { class: 'ks-btn ks-btn-small', type: 'button', on: { click: () => goHome() } }, 'Back to home')));
  }

  function mountCurrent() {
    const c = current;
    if (!c) return;
    const { entry, root } = c;
    if (entry.state !== 'ready') {
      showMissing(entry, root);
      return;
    }
    root.replaceChildren();
    try {
      const handle = entry.app.mount(root, makeCtx(c.params));
      if (!handle || typeof handle.update !== 'function') throw new Error('mount() returned no handle');
      c.handle = handle;
    } catch (error) {
      console.error(`phone: ${entry.id} failed to open`, error);
      c.handle = null;
      entry.state = 'broken';
      entry.reason = String(error?.message ?? error);
      renderTile(entry);
      showMissing(entry, root);
    }
  }

  function destroyCurrent() {
    const c = current;
    current = null;
    if (!c) return;
    if (c.handle) {
      try {
        c.handle.destroy?.();
      } catch (error) {
        console.error(`phone: ${c.entry.id} failed to close`, error);
      }
    }
    c.root.remove();
  }

  function openApp(id, params = {}) {
    if (destroyed) return false;
    onShow();
    const entry = entries.find((e) => e.id === id);
    if (!entry) {
      toast('That app is not on this phone.');
      return false;
    }
    const wasOpen = Boolean(current);
    destroyCurrent();
    clearBannersFor(params?.threadId);
    const root = h('div', { class: 'kp-app-root' });
    layer.replaceChildren(root);
    layer.hidden = false;
    screen.classList.remove('kp-home-on');
    screen.classList.add('kp-in-app');
    current = { entry, root, handle: null, params: { ...(params ?? {}) } };
    mountCurrent();
    if (!wasOpen && !reducedMotion()) {
      layer.classList.remove('kp-layer-in');
      void layer.offsetWidth;
      layer.classList.add('kp-layer-in');
    }
    renderNav();
    return true;
  }

  function goHome() {
    if (!current) return false;
    destroyCurrent();
    layer.hidden = true;
    layer.replaceChildren();
    layer.classList.remove('kp-layer-in');
    screen.classList.remove('kp-in-app');
    screen.classList.add('kp-home-on');
    if (!reducedMotion()) {
      home.classList.remove('kp-home-in');
      void home.offsetWidth;
      home.classList.add('kp-home-in');
    }
    renderNav();
    if (lastView) renderHome(lastView);
    return true;
  }

  function back() {
    if (!current) return false;
    let handled = false;
    if (current.handle && typeof current.handle.back === 'function') {
      try {
        handled = current.handle.back() === true;
      } catch (error) {
        console.error(`phone: ${current.entry.id} back() failed`, error);
      }
    }
    if (!handled) goHome();
    return true;
  }

  function renderNav() {
    backBtn.disabled = !current;
    hideBtn.hidden = !docked;
  }

  // ---- toasts and banners -----------------------------------------------------------------------

  function later(fn, ms) {
    const t = setTimeout(() => {
      timers.delete(t);
      fn();
    }, ms);
    timers.add(t);
    return t;
  }

  function toast(text) {
    if (destroyed || text === null || text === undefined || text === '') return;
    const node = h('div', { class: visible ? 'kp-toast' : 'ks-toast' }, String(text));
    const box = visible ? toasts : pageToasts();
    box.append(node);
    while (box.children.length > 3) box.firstElementChild.remove();
    later(() => node.remove(), 3200);
  }

  let pageToastBox = null;
  function pageToasts() {
    if (!pageToastBox || !pageToastBox.isConnected) {
      pageToastBox = document.querySelector('.ks-toasts') ?? h('div', { class: 'ks-toasts' });
      if (!pageToastBox.isConnected) document.body.append(pageToastBox);
    }
    return pageToastBox;
  }

  function viewingThread() {
    if (!current || current.entry.id !== 'chat') return undefined; // not in Chat
    const handle = current.handle;
    let id = null;
    try {
      id = typeof handle?.currentThreadId === 'function' ? handle.currentThreadId() : handle?.threadId ?? null;
    } catch {
      id = null;
    }
    return id ?? null; // null: Chat is open but it does not say where
  }

  function bannersFrom(view, outputs) {
    if (!view || !outputs?.length) return [];
    const playerId = view.player?.id;
    const groups = new Map();
    const rsvps = new Map();
    for (const o of outputs) if (o?.type === 'rsvp' && o.charId) rsvps.set(o.charId, o.answer);
    for (const o of outputs) {
      if (o?.type !== 'chat' || !o.message) continue;
      const m = o.message;
      if (!m.from || m.from === playerId || m.system) continue;
      const g = groups.get(o.threadId) ?? { threadId: o.threadId, messages: [] };
      g.messages.push(m);
      groups.set(o.threadId, g);
    }
    // An RSVP whose chat line did not come with it still gets a banner.
    const planThread = view.party ? `plan:${view.party.id}` : null;
    for (const [charId, answer] of rsvps) {
      const covered = [...groups.values()].some((g) => g.messages.some((m) => m.from === charId));
      if (!covered && planThread) {
        const g = groups.get(planThread) ?? { threadId: planThread, messages: [] };
        g.messages.push({ from: charId, text: '', rsvpOnly: true });
        groups.set(planThread, g);
      }
    }
    const watching = viewingThread();
    const list = [];
    for (const g of groups.values()) {
      if (watching === null) continue; // Chat is open and showing who knows what: let it speak for itself
      if (watching !== undefined && watching === g.threadId) continue;
      const thread = view.threads?.find((t) => t.id === g.threadId);
      const last = g.messages[g.messages.length - 1];
      const sender = personOf(view, last.from);
      const name = sender.displayName ?? sender.name;
      const threadName = thread?.name ?? (g.threadId?.startsWith('plan:') ? 'Party plan' : 'Chat');
      list.push({
        threadId: g.threadId,
        sender,
        title: thread?.kind === 'dm' ? name : `${name} · ${threadName}`,
        text: last.rsvpOnly ? `${RSVP_WORD[rsvps.get(last.from)] ?? 'Answered'}.` : last.text,
        rsvp: rsvps.get(last.from) ?? null,
        more: g.messages.length - 1,
      });
    }
    return list;
  }

  // One banner at a time, as phones do: the newest chat that changed, and how many others did.
  function showBanners(list) {
    if (!list.length) return;
    const box = visible ? banners : pageLayer;
    const b = list[list.length - 1];
    const others = list.length - 1;
    const moreBits = [];
    if (b.more > 0) moreBits.push(`+${b.more} more in this chat`);
    if (others > 0) moreBits.push(`${others} other chat${others === 1 ? '' : 's'}`);
    const node = h('button', {
      class: 'kp-banner', type: 'button', data: { thread: b.threadId },
      attrs: { 'aria-label': `${b.title}: ${b.text}. Open in Chat.` },
      on: { click: () => { dismiss(node, true); openApp('chat', { threadId: b.threadId }); } },
    },
    avatar(b.sender, { size: 36 }),
    h('span', { class: 'kp-banner-main' },
      h('span', { class: 'kp-banner-top' }, h('span', { attrs: { 'aria-hidden': 'true' } }, '\u{1F4AC}'), h('span', { text: 'Chat' }), h('span', { text: 'now' })),
      h('span', { class: 'kp-banner-title' }, b.title),
      h('span', { class: 'kp-banner-text' },
        b.rsvp ? h('span', { class: `kp-rsvp kp-rsvp-${b.rsvp}` }, RSVP_WORD[b.rsvp] ?? b.rsvp) : null,
        b.text),
      moreBits.length ? h('span', { class: 'kp-banner-more' }, moreBits.join(' \u00b7 ')) : null));
    for (const old of [...box.children]) dismiss(old, true);
    box.prepend(node);
    later(() => dismiss(node), visible ? BANNER_MS : PAGE_BANNER_MS);
  }

  function dismiss(node, now = false) {
    if (!node.isConnected) return;
    if (now || reducedMotion()) {
      node.remove();
      return;
    }
    node.classList.add('kp-banner-out');
    later(() => node.remove(), 240);
  }

  function clearBannersFor(threadId) {
    if (!threadId) return;
    for (const box of [banners, pageLayer]) for (const node of [...box.children]) if (node.dataset.thread === threadId) node.remove();
  }

  // ---- rendering --------------------------------------------------------------------------------

  function renderStatus(view) {
    const d = view?.date;
    const time = d ? clockTime(d.minutes) : '--:--';
    timeEl.textContent = time.replace(/\s?(AM|PM)$/, '');
    dateEl.textContent = d?.label ?? '';
    screen.style.setProperty('--kp-battery', `${Math.max(18, 92 - ((d?.minutes ?? 600) - 600) / 14)}%`);
  }

  function renderHome(view) {
    const d = view?.date;
    const time = d ? clockTime(d.minutes) : '--:--';
    const m = /^(\d+:\d\d)\s?(AM|PM)?$/.exec(time);
    clockTimeEl.textContent = m ? m[1] : time;
    clockAmPm.textContent = m?.[2] ?? '';
    clockDate.textContent = d ? `${d.weekday}, ${String(d.label).replace(/^\w+,\s*/, '')}` : '';
    const sc = view?.scenario;
    const tag = sc ? `${sc.venue?.emoji ?? ''} ${sc.title}${sc.phase?.label ? ` · ${sc.phase.label}` : ''}`.trim() : d?.special ?? '';
    clockTag.hidden = !tag;
    clockTag.textContent = tag;

    const unreadThreads = (view?.threads ?? []).filter((t) => t.unread > 0);
    const total = unreadThreads.reduce((n, t) => n + t.unread, 0);
    notesTitle.replaceChildren(h('span', { text: 'Notifications' }), h('span', { text: total ? `${total} unread` : '' }));
    const nodes = unreadThreads.slice(0, 4).map((t) => {
      const from = t.last?.from ? personOf(view, t.last.from) : null;
      const pic = t.kind === 'dm' && from ? avatar(from, { size: 36 }) : from ? avatar(from, { size: 36 }) : h('span', { class: 'kp-icon', style: { width: '36px', height: '36px', fontSize: '18px', borderRadius: '11px' } }, '\u{1F4AC}');
      const who = from && t.kind !== 'dm' ? `${from.displayName}: ` : '';
      return h('button', {
        class: 'kp-note', type: 'button', attrs: { role: 'listitem', 'aria-label': `${t.name}, ${t.unread} unread. Open in Chat.` },
        on: { click: () => openApp('chat', { threadId: t.id }) },
      },
      pic,
      h('span', { class: 'kp-note-main' }, h('span', { class: 'kp-note-title' }, t.name), h('span', { class: 'kp-note-text' }, `${who}${t.last?.text ?? ''}`)),
      h('span', { class: 'kp-note-side' }, h('span', { text: t.last?.t ? clockTime(t.last.t.minutes) : '' }), h('span', { class: 'kp-note-count' }, t.unread > 99 ? '99+' : String(t.unread))));
    });
    if (unreadThreads.length > 4) {
      const more = unreadThreads.length - 4;
      nodes.push(h('div', { class: 'kp-quiet' }, `${more} more ${more === 1 ? 'chat is' : 'chats are'} waiting in Chat.`));
    }
    if (!nodes.length) {
      nodes.push(h('div', { class: 'kp-quiet' }, view ? 'All caught up. Suspiciously quiet for this house.' : 'No signal yet.'));
    }
    notesList.replaceChildren(...nodes);
  }

  function badgeOf(entry, view) {
    if (entry.state !== 'ready' || typeof entry.app.badge !== 'function' || !view) return 0;
    try {
      const n = Number(entry.app.badge(view));
      return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
    } catch (error) {
      if (!entry.badgeWarned) console.error(`phone: ${entry.id} badge() failed`, error);
      entry.badgeWarned = true;
      return 0;
    }
  }

  function renderBadges(view) {
    for (const entry of entries) {
      const n = badgeOf(entry, view);
      entry.badge = n;
      entry.badgeEl.hidden = n <= 0;
      entry.badgeEl.textContent = n > 99 ? '99+' : String(n);
      entry.tile.setAttribute('aria-label', `${entry.title}${n ? `, ${n} new` : ''}${entry.state === 'missing' || entry.state === 'broken' ? ' (not installed yet)' : ''}`);
    }
  }

  function update(view, outputs = []) {
    if (destroyed) return;
    lastView = view;
    renderStatus(view);
    renderBadges(view);
    if (!current) renderHome(view);
    if (current?.handle && view) {
      try {
        current.handle.update(view, outputs);
      } catch (error) {
        if (!current.updateWarned) console.error(`phone: ${current.entry.id} update() failed`, error);
        current.updateWarned = true;
      }
    }
    showBanners(bannersFrom(view, outputs));
  }

  function unread(view = lastView) {
    if (!view) return 0;
    return entries.reduce((n, entry) => n + badgeOf(entry, view), 0);
  }

  function setVisible(v) {
    visible = Boolean(v);
    if (visible) for (const node of [...pageLayer.children]) node.remove();
  }

  function setDocked(v) {
    docked = Boolean(v);
    renderNav();
  }

  function destroy() {
    destroyed = true;
    destroyCurrent();
    for (const t of timers) clearTimeout(t);
    timers.clear();
    el.remove();
    pageLayer.remove();
  }

  renderNav();
  return {
    el,
    pageLayer,
    ready,
    update,
    openApp,
    goHome,
    back,
    toast,
    unread,
    setVisible,
    setDocked,
    destroy,
    get currentApp() { return current?.entry.id ?? null; },
    get apps() { return entries.map(({ id, title, icon, state }) => ({ id, title, icon, state })); },
    contains(node) { return el.contains(node) || pageLayer.contains(node); },
  };
}
