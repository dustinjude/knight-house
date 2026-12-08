// The phone's Chat app: the thread list and one thread at a time, with quick replies and free text.
//
//   import { app } from './phone-chat.mjs';
//   const handle = app.mount(root, { client, getView, openApp, toast, params: { threadId } });
//   handle.update(view, outputs); handle.back(); handle.destroy();
//
// Everything comes from the director's view model (server/DIRECTOR.md, "View model": `threads`, `cast`,
// `player`, `date`, `scenario`) and goes back through the director client (sendChat, markRead).
// Text from the server or typed by the player only ever goes into the DOM as text.
//
// Behaviour worth knowing:
// - A thread is marked read while it is open and on screen, once its incoming messages have shown.
// - Incoming messages in the open thread arrive behind a short "typing" row, one at a time. This is
//   cosmetic: the view is already in, and the order and content are the view's.
// - A quick reply or a free-text message shows as the player's bubble at once ("Sending..."), and is
//   replaced by the real message when the view has it. A refused send restores the draft.
// - Drafts are kept per thread for as long as the page lives, across remounts.

import { personColors, personInitial } from './feed-art.mjs';
import { portraitUrl } from './ui-kit.mjs';

const MAX_TEXT = 500;
const drafts = new Map(); // threadId -> half-typed text

const TONE_GLYPH = {
  loyal: '🤝', honest: '💬', chill: '😌', chaotic: '🌀', petty: '💅',
  flirty: '😏', responsible: '🧭', deflect: '🙃', hype: '🔥', kind: '🫶',
};
const GOSSIP_REPLIES = new Set(['keep_quiet', 'pass_it_on', 'tell_them']);
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export const app = {
  id: 'chat',
  title: 'Chat',
  icon: '💬',
  badge(view) {
    let n = 0;
    for (const t of view?.threads ?? []) n += Math.max(0, Number(t?.unread) || 0);
    return n;
  },
  mount(root, ctx) {
    return mountChat(root, ctx ?? {});
  },
};

// ---- small helpers ------------------------------------------------------------------------------

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const ICONS = {
  back: ['M15 5 8 12l7 7'],
  send: ['M12 19V6', 'M6 11.5 12 5.5l6 6'],
  compose: ['M4 20h4L19.5 8.5a2.1 2.1 0 0 0-3-3L5 17v3z', 'M14.5 7.5l3 3'],
  close: ['M6 6l12 12', 'M18 6 6 18'],
  down: ['M12 5v13', 'M6 12.5l6 6 6-6'],
  search: ['M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13z', 'M15.5 15.5 20 20'],
  people: ['M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z', 'M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6', 'M16 4.5a3.3 3.3 0 0 1 0 6.4', 'M18 14.3c1.8.7 3 2.7 3 5.2'],
};

function icon(name) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'kc-icon');
  for (const d of ICONS[name] ?? []) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

function button(className, label, ...children) {
  const b = el('button', className);
  b.type = 'button';
  if (label) b.setAttribute('aria-label', label);
  b.append(...children);
  return b;
}

// Puts exactly these nodes, in this order, into parent, moving as little as possible.
// Nodes that are not wanted go first, so a list that only grew (or lost its oldest entries) moves nothing.
function reconcile(parent, nodes) {
  const want = new Set(nodes);
  for (const child of [...parent.childNodes]) if (!want.has(child)) child.remove();
  let i = 0;
  for (const node of nodes) {
    const at = parent.childNodes[i];
    if (at !== node) parent.insertBefore(node, at ?? null);
    i++;
  }
}

// ---- time ---------------------------------------------------------------------------------------

function dateOfDay(view, day) {
  const [y, m, d] = String(view?.date?.iso ?? '2025-08-18').split('-').map(Number);
  return new Date(Date.UTC(y, (m || 1) - 1, d || 1) + (day - (view?.date?.dayIndex ?? 0)) * 86400000);
}

function shortDate(view, day) {
  const at = dateOfDay(view, day);
  return `${WEEKDAYS[at.getUTCDay()]}, ${MONTHS[at.getUTCMonth()]} ${at.getUTCDate()}`;
}

function clock(minutes) {
  const m = ((Math.round(Number(minutes) || 0) % 1440) + 1440) % 1440;
  const h = Math.floor(m / 60);
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m % 60).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

function dayLabel(view, day) {
  const diff = (view?.date?.dayIndex ?? 0) - day;
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  return shortDate(view, day);
}

function listStamp(view, t) {
  if (!t) return '';
  const diff = (view?.date?.dayIndex ?? 0) - t.day;
  if (diff <= 0) return clock(t.minutes);
  if (diff === 1) return 'Yesterday';
  const at = dateOfDay(view, t.day);
  if (diff < 7) return WEEKDAYS[at.getUTCDay()];
  return `${MONTHS[at.getUTCMonth()]} ${at.getUTCDate()}`;
}

const absMinutes = (t) => (Number(t?.day) || 0) * 1440 + (Number(t?.minutes) || 0);

// ---- the app ------------------------------------------------------------------------------------

function mountChat(root, ctx) {
  const doc = root.ownerDocument ?? document;
  const win = doc.defaultView ?? globalThis;
  const client = ctx.client ?? null;
  const toast = (text) => {
    try {
      ctx.toast?.(text);
    } catch {
      /* the shell's toast is optional */
    }
  };
  const reduced = win.matchMedia ? win.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };

  const style = doc.createElement('style');
  style.textContent = STYLE;
  doc.head.append(style);

  let view = ctx.getView?.() ?? client?.view ?? null;
  let castMap = new Map();
  let castFor = null;

  const st = {
    page: 'list',
    threadId: null,
    sheet: null, // { kind: 'people' | 'members', node, opener }
    sending: false,
    pending: null, // { threadId, text, known: Set<messageId>, messageId? }
    shown: new Set(),
    queue: [],
    queued: new Set(),
    animateIds: new Set(),
    timer: null,
    typingFrom: null,
    pinned: true,
    unseenBelow: 0,
    picked: null, // an older unanswered question the player chose to answer
    marking: new Set(),
    destroyed: false,
  };

  // ---- DOM skeleton -----------------------------------------------------------------------------

  const shell = el('div', 'kh-chat');

  // The list page.
  const listPage = el('section', 'kc-page kc-list');
  listPage.setAttribute('aria-label', 'Chats');
  const listTop = el('header', 'kc-top');
  const listTitle = el('h1', 'kc-title', 'Chat');
  const composeBtn = button('kc-round', 'New message', icon('compose'));
  composeBtn.title = 'New message';
  listTop.append(listTitle, composeBtn);
  const listScroll = el('div', 'kc-scroll kc-list-scroll');
  const threadList = el('ul', 'kc-threads');
  const listEmpty = el('div', 'kc-empty');
  const emptyArt = el('div', 'kc-empty-art', '💬');
  emptyArt.setAttribute('aria-hidden', 'true');
  const emptyStart = button('kc-cta', '', document.createTextNode('Start a chat'));
  listEmpty.append(emptyArt, el('p', 'kc-empty-title', 'Dead quiet in here.'),
    el('p', 'kc-empty-text', 'Nobody has texted yet. Give it a night out, or be the one who texts first.'), emptyStart);
  listScroll.append(threadList, listEmpty);
  listPage.append(listTop, listScroll);

  // The thread page.
  const threadPage = el('section', 'kc-page kc-thread');
  const bar = el('header', 'kc-bar');
  const backBtn = button('kc-round kc-back', 'Back to chats', icon('back'));
  const whoBtn = button('kc-who', '');
  const whoAvs = el('span', 'kc-who-avs');
  const whoText = el('span', 'kc-who-text');
  const whoName = el('span', 'kc-who-name');
  const whoSub = el('span', 'kc-who-sub');
  whoText.append(whoName, whoSub);
  whoBtn.append(whoAvs, whoText);
  bar.append(backBtn, whoBtn);
  const msgScroll = el('div', 'kc-scroll kc-msgs');
  msgScroll.setAttribute('role', 'log');
  msgScroll.setAttribute('aria-label', 'Messages');
  msgScroll.tabIndex = 0;
  const stack = el('div', 'kc-stack');
  const threadEmpty = el('div', 'kc-thread-empty');
  msgScroll.append(threadEmpty, stack);
  const pill = button('kc-pill', 'Jump to new messages', icon('down'), el('span', 'kc-pill-text', 'New messages'));
  pill.hidden = true;
  const tray = el('div', 'kc-tray');
  tray.hidden = true;
  const trayHead = el('div', 'kc-tray-head');
  const chips = el('div', 'kc-chips');
  tray.append(trayHead, chips);
  const composer = el('form', 'kc-compose');
  composer.noValidate = true;
  const field = el('div', 'kc-field');
  const input = el('textarea', 'kc-input');
  input.rows = 1;
  input.maxLength = MAX_TEXT;
  input.placeholder = 'Message';
  input.setAttribute('aria-label', 'Message');
  input.setAttribute('enterkeyhint', 'send');
  const counter = el('span', 'kc-counter');
  counter.hidden = true;
  field.append(input, counter);
  const sendBtn = button('kc-send', 'Send', icon('send'));
  sendBtn.type = 'submit';
  composer.append(field, sendBtn);
  const msgWrap = el('div', 'kc-msgwrap');
  msgWrap.append(msgScroll, pill);
  threadPage.append(bar, msgWrap, tray, composer);

  shell.append(listPage, threadPage);
  root.append(shell);

  // ---- people -----------------------------------------------------------------------------------

  function refreshCast() {
    if (castFor === view?.cast) return;
    castFor = view?.cast ?? null;
    castMap = new Map((view?.cast ?? []).map((c) => [c.id, c]));
  }
  const playerId = () => view?.player?.id ?? null;
  const person = (id) => castMap.get(id) ?? null;
  const nameOf = (id) => {
    if (id && id === playerId()) return 'You';
    const c = person(id);
    return c?.displayName ?? c?.name ?? (typeof id === 'string' ? id : 'Someone');
  };
  const firstName = (id) => (id && id === playerId() ? 'You' : person(id)?.name ?? nameOf(id));

  function avatar(id, size, extra = '') {
    const c = person(id);
    const node = el('span', `kc-av ${extra}`.trim());
    node.setAttribute('aria-hidden', 'true');
    node.style.setProperty('--kc-av', `${size}px`);
    if (c?.isPet) {
      node.classList.add('kc-av-pet');
      node.textContent = '🐾';
    } else {
      const colors = personColors(id);
      node.style.background = colors.bg;
      node.textContent = personInitial(c?.name ?? id);
    }
    const url = portraitUrl(id);
    if (url) {
      const img = el('img', 'kh-av-img');
      img.src = url;
      img.alt = '';
      img.loading = 'lazy';
      img.decoding = 'async';
      img.draggable = false;
      img.onerror = () => img.remove();
      node.append(img);
    }
    return node;
  }

  function threadAvatars(thread, size) {
    const box = el('span', 'kc-avs');
    const me = playerId();
    if (thread.kind === 'dm') {
      const other = thread.members?.find((m) => m !== me) ?? String(thread.id).slice(3);
      box.append(avatar(other, size));
      return box;
    }
    const picked = [];
    for (let i = thread.messages.length - 1; i >= 0 && picked.length < 2; i--) {
      const m = thread.messages[i];
      if (m.from && m.from !== me && !picked.includes(m.from) && castMap.has(m.from)) picked.push(m.from);
    }
    for (const m of thread.members ?? []) {
      if (picked.length >= 2) break;
      if (m !== me && !picked.includes(m)) picked.push(m);
    }
    box.classList.add('kc-avs-stack');
    const small = Math.round(size * 0.72);
    picked.slice(0, 2).forEach((id, i) => box.append(avatar(id, small, i ? 'kc-av-front' : 'kc-av-back')));
    box.style.setProperty('--kc-avs', `${size}px`);
    return box;
  }

  // ---- threads ----------------------------------------------------------------------------------

  function liveEventId() {
    if (!view?.scenario) return null;
    let best = null;
    let bestN = -1;
    for (const t of view.threads ?? []) {
      if (t.kind !== 'event') continue;
      const n = Number(String(t.id).replace(/^\D+/, '')) || 0;
      if (best === null || n > bestN) {
        best = t.id;
        bestN = n;
      }
    }
    return best;
  }

  const waitingIn = (thread) => thread.messages.some((m) => m.replies?.length && !m.answered);

  function findThread(id) {
    const real = view?.threads?.find((t) => t.id === id);
    if (real) return real;
    if (typeof id === 'string' && id.startsWith('dm:')) {
      const other = id.slice(3);
      const c = person(other);
      if (c && !c.isPet && !c.isPlayer) {
        return { id, name: c.displayName ?? c.name, kind: 'dm', members: [playerId(), other], unread: 0, last: null, messages: [], draft: true };
      }
    }
    return null;
  }

  function threadSub(thread) {
    const count = thread.members?.length ?? 0;
    const people = `${count} ${count === 1 ? 'person' : 'people'}`;
    if (thread.kind === 'dm') {
      const other = person(thread.members?.find((m) => m !== playerId()));
      if (!other) return '';
      if (view?.scenario && other.present) return 'Here tonight';
      if (other.isResident) return 'Lives at the house';
      return '';
    }
    if (thread.kind === 'event') {
      const first = thread.messages[0]?.t;
      const when = first ? shortDate(view, first.day) : 'Tonight';
      return thread.id === liveEventId() ? `Live now · ${people}` : `${when} · ${people}`;
    }
    if (thread.kind === 'plan') return `Party plan · ${people}`;
    return people;
  }

  // ---- the list ---------------------------------------------------------------------------------

  const rowCache = new Map(); // threadId -> { sig, node }

  function previewOf(thread) {
    const last = thread.messages.at(-1) ?? thread.last;
    if (!last) return { who: '', text: 'No messages yet' };
    if (last.system) return { who: '', text: last.text, system: true };
    if (last.from === playerId()) return { who: 'You: ', text: last.text };
    if (thread.kind === 'dm') return { who: '', text: last.text };
    return { who: `${firstName(last.from)}: `, text: last.text };
  }

  function buildRow(thread, live) {
    const li = el('li', 'kc-li');
    const row = button('kc-row', '');
    row.dataset.thread = thread.id;
    const unread = Math.max(0, Number(thread.unread) || 0);
    if (unread) row.classList.add('kc-unread');
    const mid = el('span', 'kc-row-mid');
    const waiting = waitingIn(thread);
    const line1 = el('span', 'kc-row-line');
    const name = el('span', 'kc-row-name', thread.name);
    line1.append(name);
    if (thread.id === live) line1.append(el('span', 'kc-live', 'Live'));
    else if (thread.kind === 'event' && thread.messages[0] && !waiting) line1.append(el('span', 'kc-row-tag', shortDate(view, thread.messages[0].t.day)));
    if (waiting) line1.append(el('span', 'kc-wait', 'Your move'));
    const last = thread.messages.at(-1) ?? thread.last;
    line1.append(el('span', 'kc-row-time', last ? listStamp(view, last.t) : ''));
    const line2 = el('span', 'kc-row-line');
    const prev = previewOf(thread);
    const preview = el('span', `kc-row-prev${prev.system ? ' kc-row-sys' : ''}`);
    if (prev.who) preview.append(el('span', 'kc-row-who', prev.who));
    preview.append(document.createTextNode(prev.text));
    line2.append(preview);
    if (unread) line2.append(el('span', 'kc-count', unread > 99 ? '99+' : String(unread)));
    mid.append(line1, line2);
    row.append(threadAvatars(thread, 50), mid);
    const parts = [thread.name];
    if (unread) parts.push(`${unread} unread`);
    if (waiting) parts.push('waiting for your answer');
    parts.push(`${prev.who}${prev.text}`);
    row.setAttribute('aria-label', parts.join(', '));
    li.append(row);
    return li;
  }

  function renderList() {
    const threads = view?.threads ?? [];
    const live = liveEventId();
    const day = view?.date?.dayIndex ?? 0;
    const nodes = [];
    const seen = new Set();
    for (const t of threads) {
      const last = t.messages.at(-1);
      const sig = [t.name, t.unread, last?.id, last?.answered, t.messages.length, waitingIn(t), t.id === live, day, t.members?.length].join('|');
      let entry = rowCache.get(t.id);
      if (!entry || entry.sig !== sig) {
        entry = { sig, node: buildRow(t, live) };
        rowCache.set(t.id, entry);
      }
      seen.add(t.id);
      nodes.push(entry.node);
    }
    for (const id of [...rowCache.keys()]) if (!seen.has(id)) rowCache.delete(id);
    reconcile(threadList, nodes);
    listEmpty.hidden = threads.length > 0;
    threadList.hidden = threads.length === 0;
  }

  // ---- the thread -------------------------------------------------------------------------------

  const itemCache = new Map(); // key -> { sig, node }

  function activeQuestion(thread) {
    if (st.pending?.messageId && st.pending.threadId === thread.id) return null;
    if (st.picked) {
      const m = thread.messages.find((x) => x.id === st.picked && x.replies?.length && !x.answered);
      if (m && (st.shown.has(m.id) || !st.queued.has(m.id))) return m;
      st.picked = null;
    }
    for (let i = thread.messages.length - 1; i >= 0; i--) {
      const m = thread.messages[i];
      if (st.queued.has(m.id)) continue;
      if (m.replies?.length && !m.answered) return m;
    }
    return null;
  }

  function syncReveal(thread) {
    const ids = new Set(thread.messages.map((m) => m.id));
    st.queue = st.queue.filter((id) => ids.has(id));
    for (const id of [...st.queued]) if (!ids.has(id)) st.queued.delete(id);
    const fresh = thread.messages.filter((m) => !st.shown.has(m.id) && !st.queued.has(m.id));
    if (!fresh.length) return;
    const me = playerId();
    if (reduced.matches) {
      for (const m of fresh) st.shown.add(m.id);
      return;
    }
    for (const m of fresh) {
      if (!st.queue.length && (m.from === me || m.system)) {
        st.shown.add(m.id);
        // The player's own message replaces its "Sending..." bubble without popping in a second time.
        if (!(m.from === me && st.pending?.text === m.text)) st.animateIds.add(m.id);
      } else {
        st.queue.push(m.id);
        st.queued.add(m.id);
      }
    }
    if (st.queue.length && !st.timer) scheduleReveal();
  }

  function scheduleReveal() {
    const thread = findThread(st.threadId);
    while (st.queue.length && !thread?.messages.some((m) => m.id === st.queue[0])) st.queued.delete(st.queue.shift());
    if (!thread || !st.queue.length) {
      st.typingFrom = null;
      return;
    }
    const id = st.queue[0];
    const m = thread.messages.find((x) => x.id === id);
    const incoming = !m.system && m.from !== playerId();
    const hurry = st.queue.length > 3 ? 0.45 : 1;
    const wait = incoming ? Math.min(1150, Math.max(520, 360 + String(m.text ?? '').length * 9)) * hurry : 140;
    st.typingFrom = incoming ? m.from : null;
    renderThread();
    st.timer = win.setTimeout(() => {
      st.timer = null;
      if (st.destroyed) return;
      st.queue.shift();
      st.queued.delete(id);
      st.shown.add(id);
      st.animateIds.add(id);
      st.typingFrom = null;
      renderThread({ revealed: incoming ? 1 : 0 });
      if (st.queue.length) scheduleReveal();
      else maybeMarkRead();
    }, wait);
  }

  function flushReveal() {
    if (st.timer) win.clearTimeout(st.timer);
    st.timer = null;
    for (const id of st.queue) st.shown.add(id);
    st.queue = [];
    st.queued.clear();
    st.typingFrom = null;
  }

  function messageNode(thread, m, info) {
    const me = playerId();
    const mine = m.from === me;
    const row = el('div', 'kc-msg');
    row.dataset.msg = m.id;
    if (mine) row.classList.add('kc-mine');
    if (info.first) row.classList.add('kc-first');
    if (info.last) row.classList.add('kc-last');
    if (info.pending) row.classList.add('kc-pending');
    if (info.animate) row.classList.add('kc-in');
    if (!mine) {
      const col = el('span', 'kc-avcol');
      if (info.first) col.append(avatar(m.from, 30));
      row.append(col);
    }
    const body = el('div', 'kc-body');
    if (!mine && info.first && thread.kind !== 'dm') {
      row.classList.add('kc-named');
      const from = el('span', 'kc-from', nameOf(m.from));
      from.style.color = person(m.from)?.isPet ? 'var(--kh-amber, #ffb347)' : personColors(m.from).name;
      body.append(from);
    }
    const bubble = el('div', 'kc-bubble', m.text);
    bubble.title = `${dayLabel(view, m.t?.day ?? 0)}, ${clock(m.t?.minutes ?? 0)}`;
    body.append(bubble);
    if (info.pending) body.append(el('span', 'kc-meta', 'Sending…'));
    if (m.replies?.length) {
      if (m.answered) {
        const reply = m.replies.find((r) => r.id === m.answered);
        const meta = el('span', 'kc-meta kc-answered');
        meta.append(el('span', 'kc-check', '✓'), document.createTextNode(` You replied “${reply?.label ?? m.answered}”`));
        body.append(meta);
      } else if (info.active) {
        body.append(el('span', 'kc-meta kc-waiting', 'Waiting on you · reply below'));
      } else if (!info.pending) {
        const answer = button('kc-meta kc-answer', `Answer ${nameOf(m.from)}`, document.createTextNode('Waiting on you · answer'));
        answer.dataset.answer = m.id;
        body.append(answer);
      }
    }
    row.append(body);
    return row;
  }

  function buildItems(thread) {
    const items = [];
    const me = playerId();
    const visible = thread.messages.filter((m) => !st.queued.has(m.id));
    const active = activeQuestion(thread);
    let prev = null;
    const entries = [];
    for (const m of visible) {
      const t = m.t ?? { day: 0, minutes: 0 };
      let sep = null;
      if (!prev || prev.t?.day !== t.day) sep = `${dayLabel(view, t.day)} · ${clock(t.minutes)}`;
      else if (absMinutes(t) - absMinutes(prev.t) >= 60) sep = clock(t.minutes);
      if (sep) items.push({ key: `s:${m.id}`, sig: sep, build: () => el('div', 'kc-sep', sep) });
      if (m.system) {
        items.push({
          key: `m:${m.id}`,
          sig: `sys|${m.text}`,
          build: () => {
            const node = el('div', `kc-sys${st.animateIds.has(m.id) ? ' kc-in' : ''}`, m.text);
            node.dataset.msg = m.id;
            return node;
          },
        });
        prev = m;
        entries.push(null);
        continue;
      }
      const lastEntry = entries.at(-1);
      const continues = !sep && lastEntry && lastEntry.m.from === m.from && absMinutes(t) - absMinutes(lastEntry.m.t) < 15;
      const entry = { m, first: !continues, last: true, active: active?.id === m.id };
      if (continues) lastEntry.last = false;
      entries.push(entry);
      items.push(entry);
      prev = m;
    }
    // The pending (optimistic) bubble.
    if (st.pending && st.pending.threadId === thread.id) {
      const lastEntry = entries.at(-1);
      const fake = { id: 'pending', from: me, text: st.pending.text, t: { day: view?.date?.dayIndex ?? 0, minutes: view?.date?.minutes ?? 0 } };
      const continues = lastEntry && lastEntry.m.from === me;
      if (continues) lastEntry.last = false;
      items.push({ m: fake, first: !continues, last: true, pending: true });
    }
    // Turn message entries into keyed items now that first/last are settled.
    const out = [];
    for (const it of items) {
      if (it.key) {
        out.push(it);
        continue;
      }
      const m = it.m;
      const animate = it.pending ? !reduced.matches : st.animateIds.has(m.id);
      const info = { first: it.first, last: it.last, active: it.active, pending: it.pending, animate };
      out.push({
        key: it.pending ? `p:${st.pending.text}` : `m:${m.id}`,
        sig: [m.id, m.text, m.answered ?? '', m.replies?.length ?? 0, it.first, it.last, it.active, it.pending, thread.kind === 'dm'].join('|'),
        build: () => messageNode(thread, m, info),
      });
    }
    if (st.typingFrom) {
      const from = st.typingFrom;
      out.push({
        key: 'typing',
        sig: `typing|${from}`,
        build: () => {
          const row = el('div', 'kc-msg kc-first kc-last kc-typing');
          const col = el('span', 'kc-avcol');
          col.append(avatar(from, 30));
          const body = el('div', 'kc-body');
          const dots = el('div', 'kc-bubble kc-dots');
          dots.setAttribute('aria-label', `${nameOf(from)} is typing`);
          dots.append(el('i'), el('i'), el('i'));
          body.append(dots);
          row.append(col, body);
          return row;
        },
      });
    }
    return out;
  }

  function renderHeader(thread) {
    whoName.textContent = thread.name;
    whoSub.textContent = threadSub(thread);
    whoSub.hidden = !whoSub.textContent;
    const live = thread.id === liveEventId();
    whoSub.classList.toggle('kc-sub-live', live);
    const avSig = `${thread.id}|${thread.kind === 'dm' ? '' : thread.messages.at(-1)?.from ?? ''}`;
    if (whoAvs.dataset.sig !== avSig) {
      whoAvs.dataset.sig = avSig;
      whoAvs.replaceChildren(threadAvatars(thread, 38));
    }
    const group = thread.kind !== 'dm';
    whoBtn.disabled = !group;
    whoBtn.setAttribute('aria-label', group ? `${thread.name}, ${whoSub.textContent}. Show who is in this chat` : thread.name);
  }

  function renderTray(thread) {
    const q = activeQuestion(thread);
    if (!q || st.typingFrom) {
      tray.hidden = true;
      chips.replaceChildren();
      tray.dataset.sig = '';
      return;
    }
    const sig = `${q.id}|${st.sending}`;
    tray.hidden = false;
    if (tray.dataset.sig === sig) return;
    tray.dataset.sig = sig;
    const gossip = q.replies.some((r) => GOSSIP_REPLIES.has(r.id));
    const lead = el('span', 'kc-tray-lead', gossip ? `${firstName(q.from)} is spilling. What do you do with it?` : `Reply to ${firstName(q.from)}`);
    const quote = button('kc-quote', `Show the message from ${nameOf(q.from)}`, document.createTextNode(`“${q.text}”`));
    quote.dataset.jump = q.id;
    trayHead.replaceChildren(lead, quote);
    tray.classList.toggle('kc-gossip', gossip);
    chips.replaceChildren(...q.replies.map((r) => {
      const chip = button('kc-chip', '');
      chip.dataset.reply = r.id;
      chip.dataset.message = q.id;
      chip.disabled = st.sending;
      const glyph = TONE_GLYPH[r.tone];
      if (glyph) {
        const g = el('span', 'kc-chip-tone', glyph);
        g.setAttribute('aria-hidden', 'true');
        chip.append(g);
      }
      chip.append(el('span', 'kc-chip-text', r.label));
      if (r.tone) chip.title = `Tone: ${r.tone}`;
      return chip;
    }));
  }

  function renderComposer() {
    const text = input.value;
    sendBtn.disabled = st.sending || !text.trim();
    composer.classList.toggle('kc-busy', st.sending);
    composer.setAttribute('aria-busy', st.sending ? 'true' : 'false');
    const len = [...text].length;
    counter.hidden = len < MAX_TEXT - 100;
    counter.textContent = `${len}/${MAX_TEXT}`;
    counter.classList.toggle('kc-full', len >= MAX_TEXT);
  }

  function autosize() {
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 124)}px`;
  }

  const atBottom = () => msgScroll.scrollHeight - msgScroll.scrollTop - msgScroll.clientHeight < 40;

  function scrollToBottom() {
    msgScroll.scrollTop = msgScroll.scrollHeight;
    st.pinned = true;
    st.unseenBelow = 0;
    pill.hidden = true;
  }

  function renderThread({ revealed = 0, forceBottom = false } = {}) {
    if (st.page !== 'thread') return;
    const thread = findThread(st.threadId);
    if (!thread) return;
    // The real message is in: the optimistic bubble can go.
    if (st.pending && st.pending.threadId === thread.id
      && thread.messages.some((m) => m.from === playerId() && !st.pending.known.has(m.id) && m.text === st.pending.text)) {
      st.pending = null;
    }
    renderHeader(thread);
    const items = buildItems(thread);
    const nodes = [];
    const keep = new Set();
    for (const it of items) {
      let entry = itemCache.get(it.key);
      if (!entry || entry.sig !== it.sig) {
        entry = { sig: it.sig, node: it.build() };
        itemCache.set(it.key, entry);
      }
      keep.add(it.key);
      nodes.push(entry.node);
    }
    for (const key of [...itemCache.keys()]) if (!keep.has(key)) itemCache.delete(key);
    reconcile(stack, nodes);
    // Animations play once.
    if (st.animateIds.size) st.animateIds.clear();

    const empty = thread.messages.length === 0 && !st.pending;
    threadEmpty.hidden = !empty;
    if (empty) {
      threadEmpty.replaceChildren();
      if (thread.kind === 'dm') {
        const other = thread.members.find((m) => m !== playerId());
        const big = avatar(other, 72);
        threadEmpty.append(big, el('p', 'kc-empty-title', nameOf(other)),
          el('p', 'kc-empty-text', `Nothing between you two yet. Say something. ${firstName(other)} will answer. Probably.`));
      } else {
        threadEmpty.append(el('p', 'kc-empty-text', 'Nobody has said anything here yet.'));
      }
    }
    renderTray(thread);
    renderComposer();

    if (forceBottom || st.pinned) {
      scrollToBottom();
    } else if (revealed) {
      st.unseenBelow += revealed;
      pill.hidden = false;
      pill.querySelector('.kc-pill-text').textContent = st.unseenBelow === 1 ? '1 new message' : `${st.unseenBelow} new messages`;
    }
  }

  function isOnScreen() {
    return !st.destroyed && shell.isConnected && shell.getClientRects().length > 0 && doc.visibilityState !== 'hidden';
  }

  function maybeMarkRead() {
    if (st.page !== 'thread' || !client || st.queue.length || !isOnScreen()) return;
    const thread = view?.threads?.find((t) => t.id === st.threadId);
    if (!thread || !(Number(thread.unread) > 0) || st.marking.has(thread.id)) return;
    const id = thread.id;
    st.marking.add(id);
    client.markRead(id).catch(() => {}).finally(() => st.marking.delete(id));
  }

  // ---- navigation -------------------------------------------------------------------------------

  function setPage(page, { animate = true } = {}) {
    st.page = page;
    shell.classList.toggle('kc-on-thread', page === 'thread');
    shell.classList.toggle('kc-instant', !animate);
    listPage.inert = page !== 'list';
    threadPage.inert = page !== 'thread';
    if (!animate) win.requestAnimationFrame?.(() => shell.classList.remove('kc-instant'));
  }

  function openThread(id, { animate = true, focus = true } = {}) {
    const thread = findThread(id);
    if (!thread) {
      toast('That chat is not on your phone any more.');
      return false;
    }
    closeSheet({ restoreFocus: false });
    flushReveal();
    st.threadId = id;
    st.shown = new Set(thread.messages.map((m) => m.id));
    st.picked = null;
    st.unseenBelow = 0;
    st.pinned = true;
    itemCache.clear();
    stack.replaceChildren();
    tray.dataset.sig = '';
    input.value = drafts.get(id) ?? '';
    autosize();
    setPage('thread', { animate: animate && !reduced.matches });
    renderThread({ forceBottom: true });
    win.requestAnimationFrame?.(() => {
      if (st.page === 'thread' && st.threadId === id) scrollToBottom();
    });
    if (focus) input.focus({ preventScroll: true });
    maybeMarkRead();
    return true;
  }

  function closeThread() {
    const from = st.threadId;
    flushReveal();
    st.threadId = null;
    st.picked = null;
    setPage('list', { animate: !reduced.matches });
    renderList();
    const row = from ? [...threadList.querySelectorAll('[data-thread]')].find((node) => node.dataset.thread === from) : null;
    (row ?? composeBtn).focus({ preventScroll: false });
  }

  // ---- sending ----------------------------------------------------------------------------------

  async function sendText() {
    if (st.sending || st.page !== 'thread') return;
    const threadId = st.threadId;
    const text = input.value.trim();
    if (!text) return;
    const clipped = [...text].slice(0, MAX_TEXT).join('');
    const thread = findThread(threadId);
    st.sending = true;
    st.pending = { threadId, text: clipped, known: new Set(thread?.messages.map((m) => m.id) ?? []) };
    input.value = '';
    drafts.delete(threadId);
    autosize();
    renderThread({ forceBottom: true });
    try {
      await client.sendChat({ threadId, text: clipped });
    } catch (error) {
      if (st.pending?.threadId === threadId) st.pending = null;
      if (st.threadId === threadId && !input.value) {
        input.value = clipped;
        drafts.set(threadId, clipped);
        autosize();
      } else if (!drafts.get(threadId)) {
        drafts.set(threadId, clipped);
      }
      toast(error?.code === 'network' ? 'No signal. Your message is still in the box.' : `Didn't send: ${error?.message ?? 'something went wrong'}`);
    } finally {
      st.sending = false;
      if (st.pending?.threadId === threadId) st.pending = null;
      if (!st.destroyed) {
        if (st.page === 'thread') renderThread();
        renderList();
      }
    }
  }

  async function sendReply(messageId, replyId) {
    if (st.sending || st.page !== 'thread') return;
    const threadId = st.threadId;
    const thread = findThread(threadId);
    const message = thread?.messages.find((m) => m.id === messageId);
    const reply = message?.replies?.find((r) => r.id === replyId);
    if (!message || !reply || message.answered) return;
    st.sending = true;
    st.picked = null;
    st.pending = { threadId, text: reply.label, messageId, known: new Set(thread.messages.map((m) => m.id)) };
    renderThread({ forceBottom: true });
    try {
      await client.sendChat({ threadId, messageId, replyId });
    } catch (error) {
      if (st.pending?.threadId === threadId) st.pending = null;
      toast(error?.code === 'network' ? 'No signal. Try that again in a second.' : `Couldn't answer: ${error?.message ?? 'something went wrong'}`);
    } finally {
      st.sending = false;
      if (st.pending?.threadId === threadId) st.pending = null;
      if (!st.destroyed) {
        if (st.page === 'thread') renderThread();
        renderList();
      }
    }
  }

  // ---- sheets (new message, who is in this chat) -------------------------------------------------

  function closeSheet({ restoreFocus = true } = {}) {
    if (!st.sheet) return false;
    const { node, opener } = st.sheet;
    st.sheet = null;
    node.remove();
    listPage.inert = st.page !== 'list';
    threadPage.inert = st.page !== 'thread';
    if (restoreFocus && opener?.isConnected) opener.focus();
    return true;
  }

  function personSub(c) {
    const bits = [];
    if (view?.scenario && c.present) bits.push('Here tonight');
    const status = c.rel?.status;
    if (status === 'dating') bits.push('Dating you');
    else if (status === 'talking') bits.push('Talking');
    else if (status === 'exes') bits.push('Your ex');
    else if (status === 'beef') bits.push('Beef');
    if (c.isResident) bits.push('Lives at the house');
    return bits.join(' · ');
  }

  function personRow(c, { you = false } = {}) {
    const li = el('li');
    const row = button('kc-person', '');
    row.append(avatar(c.id, 40));
    const text = el('span', 'kc-person-text');
    text.append(el('span', 'kc-person-name', you ? `${c.displayName ?? c.name} (you)` : c.displayName ?? c.name));
    const sub = you ? '' : c.isPet ? 'Good dog. Does not text.' : personSub(c);
    if (sub) text.append(el('span', 'kc-person-sub', sub));
    row.append(text);
    if (you || c.isPet) row.disabled = true;
    else {
      row.dataset.dm = c.id;
      const existing = view?.threads?.find((t) => t.id === `dm:${c.id}`);
      if (existing) row.append(el('span', 'kc-person-has', 'Open'));
    }
    li.append(row);
    return li;
  }

  function openSheet(kind, opener) {
    closeSheet({ restoreFocus: false });
    const node = el('div', 'kc-sheet');
    const scrim = button('kc-scrim', 'Close');
    scrim.tabIndex = -1;
    const panel = el('div', 'kc-panel');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    const head = el('div', 'kc-panel-head');
    const thread = kind === 'members' ? findThread(st.threadId) : null;
    const title = kind === 'members' ? thread?.name ?? 'In this chat' : 'New message';
    panel.setAttribute('aria-label', title);
    const close = button('kc-round kc-small', 'Close', icon('close'));
    close.dataset.close = '1';
    head.append(el('h2', 'kc-panel-title', title), close);
    panel.append(el('span', 'kc-grip'), head);
    const list = el('ul', 'kc-people');
    const none = el('p', 'kc-none', 'Nobody by that name. Not in this house, anyway.');
    none.hidden = true;
    let search = null;
    const people = (view?.cast ?? []).filter((c) => !c.isPlayer && !c.isPet)
      .sort((a, b) => String(a.displayName ?? a.name).localeCompare(String(b.displayName ?? b.name)));
    if (kind === 'people') {
      const box = el('label', 'kc-search');
      box.append(icon('search'));
      search = el('input', 'kc-search-input');
      search.type = 'search';
      search.placeholder = 'Search people';
      search.setAttribute('aria-label', 'Search people');
      search.autocomplete = 'off';
      box.append(search);
      panel.append(box);
      const tonight = view?.scenario ? people.filter((c) => c.present) : [];
      const fill = (q) => {
        const query = q.trim().toLocaleLowerCase();
        const match = (c) => !query || String(c.displayName ?? c.name).toLocaleLowerCase().includes(query);
        const rows = [];
        if (!query && tonight.length) {
          rows.push(el('li', 'kc-people-head', 'Here tonight'));
          rows.push(...tonight.map((c) => personRow(c)));
          rows.push(el('li', 'kc-people-head', 'Everyone'));
        }
        const matches = people.filter(match);
        rows.push(...matches.map((c) => personRow(c)));
        list.replaceChildren(...rows);
        none.hidden = matches.length > 0;
      };
      fill('');
      search.addEventListener('input', () => fill(search.value));
    } else if (thread) {
      const me = person(playerId());
      const members = (thread.members ?? []).map((id) => person(id)).filter(Boolean)
        .sort((a, b) => Number(b.isPlayer) - Number(a.isPlayer) || String(a.displayName ?? a.name).localeCompare(String(b.displayName ?? b.name)));
      list.replaceChildren(...members.map((c) => personRow(c, { you: c.id === me?.id })));
    }
    panel.append(list, none);
    node.append(scrim, panel);
    shell.append(node);
    listPage.inert = true;
    threadPage.inert = true;
    st.sheet = { kind, node, opener };
    (search ?? close).focus({ preventScroll: true });
  }

  // ---- events -----------------------------------------------------------------------------------

  const on = (target, type, fn, opts) => {
    target.addEventListener(type, fn, opts);
    cleanups.push(() => target.removeEventListener(type, fn, opts));
  };
  const cleanups = [];

  on(threadList, 'click', (event) => {
    const row = event.target.closest?.('[data-thread]');
    if (row) openThread(row.dataset.thread);
  });
  on(composeBtn, 'click', () => openSheet('people', composeBtn));
  on(emptyStart, 'click', () => openSheet('people', emptyStart));
  on(backBtn, 'click', () => closeThread());
  on(whoBtn, 'click', () => {
    const thread = findThread(st.threadId);
    if (thread && thread.kind !== 'dm') openSheet('members', whoBtn);
  });
  on(shell, 'click', (event) => {
    const t = event.target;
    if (!(t instanceof win.Element)) return;
    if (st.sheet && (t.closest('.kc-scrim') || t.closest('[data-close]'))) {
      closeSheet();
      return;
    }
    const dm = t.closest('[data-dm]');
    if (dm && st.sheet) {
      openThread(`dm:${dm.dataset.dm}`);
      return;
    }
    const chip = t.closest('.kc-chip');
    if (chip && !chip.disabled) {
      sendReply(chip.dataset.message, chip.dataset.reply);
      return;
    }
    const jump = t.closest('[data-jump]');
    if (jump) {
      const node = [...stack.querySelectorAll('[data-msg]')].find((n) => n.dataset.msg === jump.dataset.jump);
      if (node) {
        node.scrollIntoView({ block: 'center', behavior: reduced.matches ? 'auto' : 'smooth' });
        node.classList.remove('kc-flash');
        void node.offsetWidth;
        node.classList.add('kc-flash');
      }
      return;
    }
    const answer = t.closest('[data-answer]');
    if (answer) {
      st.picked = answer.dataset.answer;
      tray.dataset.sig = '';
      itemCache.clear();
      renderThread();
      chips.querySelector('.kc-chip')?.focus({ preventScroll: true });
    }
  });
  on(shell, 'keydown', (event) => {
    if (event.key === 'Escape' && st.sheet) {
      event.preventDefault();
      event.stopPropagation();
      closeSheet();
    }
  });
  on(pill, 'click', () => scrollToBottom());
  on(msgScroll, 'scroll', () => {
    st.pinned = atBottom();
    if (st.pinned) {
      st.unseenBelow = 0;
      pill.hidden = true;
    }
  }, { passive: true });
  on(input, 'input', () => {
    if (st.threadId) {
      if (input.value) drafts.set(st.threadId, input.value);
      else drafts.delete(st.threadId);
    }
    autosize();
    renderComposer();
  });
  on(input, 'keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      sendText();
    }
  });
  on(composer, 'submit', (event) => {
    event.preventDefault();
    sendText();
  });
  on(doc, 'visibilitychange', () => maybeMarkRead());
  let observer = null;
  if (win.IntersectionObserver) {
    observer = new win.IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) maybeMarkRead();
    });
    observer.observe(msgScroll);
  }

  // ---- start ------------------------------------------------------------------------------------

  refreshCast();
  setPage('list', { animate: false });
  renderList();
  const wanted = ctx.params?.threadId;
  if (wanted) {
    if (!openThread(String(wanted), { animate: false, focus: false })) setPage('list', { animate: false });
  }

  return {
    // Which thread is on screen, for the phone's banners: banners for other threads still show while
    // one is open; on the list (null) the phone stays quiet, since the list shows what came in.
    currentThreadId() {
      return !st.destroyed && st.page === 'thread' && st.threadId ? st.threadId : null;
    },
    update(next) {
      if (st.destroyed) return;
      if (next) view = next;
      refreshCast();
      renderList();
      if (st.page === 'thread') {
        const thread = findThread(st.threadId);
        if (!thread) {
          flushReveal();
          st.threadId = null;
          setPage('list');
          renderList();
          toast('That chat is gone.');
          return;
        }
        syncReveal(thread);
        renderThread();
        maybeMarkRead();
      }
      if (st.sheet?.kind === 'members' && st.page !== 'thread') closeSheet({ restoreFocus: false });
    },
    back() {
      if (st.destroyed) return false;
      if (closeSheet()) return true;
      if (st.page === 'thread') {
        closeThread();
        return true;
      }
      return false;
    },
    destroy() {
      if (st.destroyed) return;
      st.destroyed = true;
      if (st.timer) win.clearTimeout(st.timer);
      observer?.disconnect();
      for (const off of cleanups.splice(0)) off();
      shell.remove();
      style.remove();
    },
  };
}

// ---- styles -------------------------------------------------------------------------------------

const STYLE = `
.kh-chat {
  --c-bg: var(--kh-bg, #0b0d14); --c-panel: var(--kh-panel, #141826); --c-panel-2: var(--kh-panel-2, #1b2033);
  --c-line: var(--kh-line, #262d45); --c-text: var(--kh-text, #e9ecf5); --c-dim: var(--kh-dim, #8b93ab);
  --c-accent: var(--kh-teal, #2de2e6); --c-amber: var(--kh-amber, #ffb347); --c-bad: var(--kh-bad, #ff5d5d);
  position: relative; width: 100%; height: 100%; overflow: hidden; box-sizing: border-box;
  background: var(--c-bg); color: var(--c-text);
  font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; font-size: 15px; line-height: 1.35;
  -webkit-font-smoothing: antialiased; -webkit-tap-highlight-color: transparent;
}
.kh-chat *, .kh-chat *::before, .kh-chat *::after { box-sizing: border-box; }
.kh-chat button { font: inherit; color: inherit; }
.kh-chat [hidden] { display: none !important; }
.kh-chat .kc-icon { width: 22px; height: 22px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; flex: 0 0 auto; }
.kh-chat :focus-visible { outline: 2px solid var(--c-accent); outline-offset: 2px; }

/* pages */
.kh-chat .kc-page { position: absolute; inset: 0; display: flex; flex-direction: column; background: var(--c-bg);
  transition: transform 0.26s cubic-bezier(0.2, 0.8, 0.2, 1), opacity 0.26s ease; will-change: transform; }
.kh-chat .kc-thread { transform: translateX(100%); box-shadow: -18px 0 40px rgba(0, 0, 0, 0.35); }
.kh-chat.kc-on-thread .kc-thread { transform: none; }
.kh-chat.kc-on-thread .kc-list { transform: translateX(-22%); opacity: 0.4; }
.kh-chat.kc-instant .kc-page { transition: none; }
.kh-chat .kc-scroll { flex: 1 1 auto; min-height: 0; overflow-y: auto; overflow-x: hidden; overscroll-behavior: contain;
  scrollbar-width: thin; scrollbar-color: var(--c-line) transparent; }

/* round buttons */
.kh-chat .kc-round { flex: 0 0 auto; width: 40px; height: 40px; border-radius: 50%; border: 1px solid var(--c-line);
  background: var(--c-panel); display: grid; place-items: center; cursor: pointer; color: var(--c-text);
  transition: background 0.15s ease, border-color 0.15s ease, transform 0.1s ease; }
.kh-chat .kc-round:hover { background: var(--c-panel-2); border-color: #39436a; }
.kh-chat .kc-round:active { transform: scale(0.94); }
.kh-chat .kc-round.kc-small { width: 40px; height: 40px; }
.kh-chat .kc-back { border-color: transparent; background: transparent; }

/* the list */
.kh-chat .kc-top { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 14px 16px 10px 20px; }
.kh-chat .kc-title { margin: 0; font-size: 30px; font-weight: 800; letter-spacing: -0.02em; }
.kh-chat .kc-list-scroll { padding: 0 8px 28px; }
.kh-chat .kc-threads { list-style: none; margin: 0; padding: 0; }
.kh-chat .kc-row { width: 100%; display: flex; align-items: center; gap: 12px; padding: 9px 10px; min-height: 68px;
  border: 0; border-radius: 16px; background: transparent; cursor: pointer; text-align: left; }
.kh-chat .kc-row:hover { background: rgba(255, 255, 255, 0.035); }
.kh-chat .kc-row:active { background: var(--c-panel); }
.kh-chat .kc-row-mid { flex: 1 1 auto; min-width: 0; display: grid; gap: 3px; }
.kh-chat .kc-row-line { display: flex; align-items: center; gap: 8px; min-width: 0; }
.kh-chat .kc-row-name { font-weight: 650; font-size: 15.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; flex: 0 1 auto; }
.kh-chat .kc-row-tag { flex: 0 0 auto; font-size: 11.5px; color: var(--c-dim); padding: 1px 7px; border-radius: 8px; background: var(--c-panel); border: 1px solid var(--c-line); white-space: nowrap; }
.kh-chat .kc-live { flex: 0 0 auto; font-size: 10.5px; font-weight: 800; letter-spacing: 0.08em; text-transform: uppercase; color: #061a1b;
  background: var(--c-accent); padding: 2px 7px; border-radius: 8px; box-shadow: 0 0 12px rgba(45, 226, 230, 0.45); }
.kh-chat .kc-row-time { margin-left: auto; flex: 0 0 auto; font-size: 12.5px; color: var(--c-dim); font-variant-numeric: tabular-nums; white-space: nowrap; }
.kh-chat .kc-unread .kc-row-time { color: var(--c-accent); }
.kh-chat .kc-wait + .kc-row-time { margin-left: 0; }
.kh-chat .kc-row-prev { flex: 1 1 auto; min-width: 0; color: var(--c-dim); font-size: 14px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.kh-chat .kc-unread .kc-row-prev { color: var(--c-text); }
.kh-chat .kc-row-who { color: var(--c-text); opacity: 0.8; }
.kh-chat .kc-row-sys { font-style: italic; }
.kh-chat .kc-wait { flex: 0 0 auto; margin-left: auto; font-size: 11.5px; font-weight: 700; color: var(--c-amber); white-space: nowrap; display: inline-flex; align-items: center; gap: 5px; }
.kh-chat .kc-wait::before { content: ''; width: 7px; height: 7px; border-radius: 50%; background: var(--c-amber); box-shadow: 0 0 8px rgba(255, 179, 71, 0.6); }
.kh-chat .kc-count { flex: 0 0 auto; min-width: 22px; height: 22px; padding: 0 7px; border-radius: 11px; background: var(--c-accent); color: #061a1b;
  font-size: 12px; font-weight: 800; display: grid; place-items: center; font-variant-numeric: tabular-nums; box-shadow: 0 0 10px rgba(45, 226, 230, 0.35); }

/* avatars */
.kh-chat .kc-av { --kc-av: 40px; width: var(--kc-av); height: var(--kc-av); flex: 0 0 auto; border-radius: 50%; display: inline-grid; place-items: center;
  font-size: calc(var(--kc-av) * 0.44); font-weight: 700; color: #fff; text-shadow: 0 1px 2px rgba(0, 0, 0, 0.3); user-select: none;
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.12); }
.kh-chat .kc-av-pet { background: linear-gradient(145deg, #3b2f22, #1f1a14); font-size: calc(var(--kc-av) * 0.5); }
.kh-chat .kc-avs { flex: 0 0 auto; display: inline-flex; }
.kh-chat .kc-avs-stack { position: relative; width: var(--kc-avs, 50px); height: var(--kc-avs, 50px); }
.kh-chat .kc-avs-stack .kc-av { position: absolute; }
.kh-chat .kc-av-back { left: 0; top: 0; }
.kh-chat .kc-av-front { right: 0; bottom: 0; box-shadow: 0 0 0 2.5px var(--c-bg), inset 0 0 0 1px rgba(255, 255, 255, 0.12); }
.kh-chat .kc-avs-stack .kc-av:only-child { left: 50%; top: 50%; transform: translate(-50%, -50%); }

/* empty */
.kh-chat .kc-empty { display: grid; justify-items: center; text-align: center; gap: 8px; padding: 70px 28px 20px; }
.kh-chat .kc-empty-art { width: 84px; height: 84px; border-radius: 28px; display: grid; place-items: center; font-size: 40px;
  background: radial-gradient(circle at 30% 30%, rgba(45, 226, 230, 0.25), transparent 70%), var(--c-panel); border: 1px solid var(--c-line); margin-bottom: 8px; }
.kh-chat .kc-empty-title { margin: 0; font-size: 18px; font-weight: 700; overflow-wrap: anywhere; }
.kh-chat .kc-empty-text { margin: 0; color: var(--c-dim); line-height: 1.5; max-width: 290px; overflow-wrap: anywhere; }
.kh-chat .kc-cta { margin-top: 12px; min-height: 44px; padding: 0 20px; border-radius: 22px; border: 0; cursor: pointer; font-weight: 700;
  background: var(--c-accent); color: #061a1b; box-shadow: 0 0 18px rgba(45, 226, 230, 0.35); }

/* the thread */
.kh-chat .kc-bar { flex: 0 0 auto; display: flex; align-items: center; gap: 4px; padding: 8px 12px 8px 6px; min-height: 58px;
  background: rgba(20, 24, 38, 0.92); border-bottom: 1px solid var(--c-line); position: relative; z-index: 2; }
.kh-chat .kc-who { flex: 1 1 auto; min-width: 0; display: flex; align-items: center; gap: 10px; padding: 4px 8px; border: 0; background: transparent;
  border-radius: 12px; cursor: pointer; text-align: left; min-height: 44px; }
.kh-chat .kc-who:disabled { cursor: default; }
.kh-chat .kc-who:not(:disabled):hover { background: rgba(255, 255, 255, 0.04); }
.kh-chat .kc-who-text { display: grid; min-width: 0; }
.kh-chat .kc-who-name { font-weight: 700; font-size: 16px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.kh-chat .kc-who-sub { font-size: 12.5px; color: var(--c-dim); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.kh-chat .kc-sub-live { color: var(--c-accent); }
.kh-chat .kc-msgs { padding: 10px 10px 14px; position: relative; display: flex; flex-direction: column; }
.kh-chat .kc-msgs:focus-visible { outline-offset: -2px; }
.kh-chat .kc-stack { display: flex; flex-direction: column; margin-top: auto; flex: 0 0 auto; }
.kh-chat .kc-thread-empty { display: grid; justify-items: center; text-align: center; gap: 6px; padding: 80px 24px 24px; flex: 0 0 auto; }
.kh-chat .kc-thread-empty .kc-av { margin-bottom: 8px; }
.kh-chat .kc-sep { align-self: center; margin: 14px 0 6px; padding: 3px 10px; border-radius: 10px; font-size: 11.5px; font-weight: 600;
  color: var(--c-dim); background: rgba(27, 32, 51, 0.7); font-variant-numeric: tabular-nums; }
.kh-chat .kc-sys { align-self: center; margin: 6px 24px; font-size: 12.5px; color: var(--c-dim); text-align: center; overflow-wrap: anywhere; }
.kh-chat .kc-msg { display: flex; align-items: flex-start; gap: 8px; margin-top: 2px; max-width: 100%; }
.kh-chat .kc-msg.kc-first { margin-top: 10px; }
.kh-chat .kc-mine { justify-content: flex-end; }
.kh-chat .kc-avcol { flex: 0 0 30px; width: 30px; display: flex; }
.kh-chat .kc-named .kc-avcol { padding-top: 18px; }
.kh-chat .kc-msg:not(.kc-mine) .kc-body { padding-top: 0; }
.kh-chat .kc-body { display: flex; flex-direction: column; align-items: flex-start; min-width: 0; max-width: min(78%, 300px); }
.kh-chat .kc-mine .kc-body { align-items: flex-end; max-width: min(80%, 310px); }
.kh-chat .kc-from { font-size: 12px; font-weight: 700; margin: 0 0 3px 12px; max-width: 100%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.kh-chat .kc-bubble { padding: 8px 13px 9px; border-radius: 20px; background: var(--c-panel-2); border: 1px solid rgba(255, 255, 255, 0.04);
  white-space: pre-wrap; overflow-wrap: anywhere; word-break: break-word; max-width: 100%; }
.kh-chat .kc-msg:not(.kc-mine):not(.kc-first) .kc-bubble { border-top-left-radius: 6px; }
.kh-chat .kc-msg:not(.kc-mine):not(.kc-last) .kc-bubble { border-bottom-left-radius: 6px; }
.kh-chat .kc-mine .kc-bubble { background: linear-gradient(160deg, #3cecef, #1fb9c4); color: #04191c; border-color: transparent;
  box-shadow: 0 2px 14px rgba(45, 226, 230, 0.16); }
.kh-chat .kc-mine:not(.kc-first) .kc-bubble { border-top-right-radius: 6px; }
.kh-chat .kc-mine:not(.kc-last) .kc-bubble { border-bottom-right-radius: 6px; }
.kh-chat .kc-pending .kc-bubble { opacity: 0.6; }
.kh-chat .kc-meta { margin: 4px 8px 0; font-size: 12px; color: var(--c-dim); overflow-wrap: anywhere; }
.kh-chat .kc-answered { color: var(--c-dim); }
.kh-chat .kc-check { color: var(--c-accent); font-weight: 800; }
.kh-chat .kc-waiting { color: var(--c-amber); font-weight: 600; }
.kh-chat .kc-answer { border: 1px solid rgba(255, 179, 71, 0.45); background: rgba(255, 179, 71, 0.08); color: var(--c-amber); font-weight: 600;
  border-radius: 12px; min-height: 32px; padding: 4px 10px; cursor: pointer; }
.kh-chat .kc-answer:hover { background: rgba(255, 179, 71, 0.16); }
.kh-chat .kc-dots { display: inline-flex; gap: 5px; align-items: center; padding: 13px 15px; }
.kh-chat .kc-dots i { width: 7px; height: 7px; border-radius: 50%; background: var(--c-dim); animation: kh-chat-dot 1.1s infinite ease-in-out; }
.kh-chat .kc-dots i:nth-child(2) { animation-delay: 0.15s; }
.kh-chat .kc-dots i:nth-child(3) { animation-delay: 0.3s; }
.kh-chat .kc-typing { animation: kh-chat-in 0.22s ease-out both; }
.kh-chat .kc-in { animation: kh-chat-in 0.28s cubic-bezier(0.2, 0.9, 0.3, 1.2) both; }
.kh-chat .kc-mine.kc-in { transform-origin: bottom right; }
.kh-chat .kc-msg.kc-in:not(.kc-mine) { transform-origin: bottom left; }
@keyframes kh-chat-in { from { opacity: 0; transform: translateY(10px) scale(0.96); } to { opacity: 1; transform: none; } }
@keyframes kh-chat-dot { 0%, 60%, 100% { transform: translateY(0); opacity: 0.45; } 30% { transform: translateY(-4px); opacity: 1; } }

/* the new-messages pill */
.kh-chat .kc-msgwrap { position: relative; flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; }
.kh-chat .kc-pill { position: absolute; left: 50%; bottom: 12px; transform: translateX(-50%); z-index: 3; display: inline-flex; align-items: center; gap: 6px;
  min-height: 40px; padding: 0 16px 0 12px; border-radius: 20px; border: 1px solid rgba(45, 226, 230, 0.5); background: rgba(20, 24, 38, 0.96);
  color: var(--c-accent); font-weight: 700; font-size: 13px; cursor: pointer; box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45); animation: kh-chat-in 0.2s ease-out; }
.kh-chat .kc-pill .kc-icon { width: 18px; height: 18px; }

/* quick replies */
.kh-chat .kc-tray { flex: 0 0 auto; padding: 10px 12px 2px; border-top: 1px solid var(--c-line); background: var(--c-panel); max-height: 46%; overflow-y: auto; }
.kh-chat .kc-tray-head { display: grid; gap: 1px; margin: 0 4px 8px; min-width: 0; }
.kh-chat .kc-tray-lead { font-size: 12px; font-weight: 700; letter-spacing: 0.02em; color: var(--c-dim); overflow-wrap: anywhere; }
.kh-chat .kc-quote { display: block; width: 100%; min-width: 0; border: 0; padding: 2px 0; background: transparent; color: var(--c-text); opacity: 0.75; font-size: 13px;
  text-align: left; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; cursor: pointer; }
.kh-chat .kc-quote:hover { opacity: 1; }
.kh-chat .kc-flash .kc-bubble { animation: kh-chat-flash 1.2s ease-out; }
@keyframes kh-chat-flash { 0%, 30% { box-shadow: 0 0 0 2px var(--c-amber), 0 0 18px rgba(255, 179, 71, 0.45); } 100% { box-shadow: none; } }
.kh-chat .kc-gossip .kc-tray-head { color: var(--c-amber); }
.kh-chat .kc-chips { display: flex; flex-wrap: wrap; gap: 8px; padding-bottom: 6px; }
.kh-chat .kc-chip { display: inline-flex; align-items: center; gap: 7px; max-width: 100%; min-height: 40px; padding: 7px 14px 7px 11px; border-radius: 20px;
  border: 1px solid rgba(45, 226, 230, 0.45); background: rgba(45, 226, 230, 0.07); color: var(--c-text); cursor: pointer; text-align: left;
  transition: background 0.15s ease, transform 0.1s ease, border-color 0.15s ease; animation: kh-chat-in 0.24s ease-out both; }
.kh-chat .kc-chip:nth-child(2) { animation-delay: 0.04s; }
.kh-chat .kc-chip:nth-child(3) { animation-delay: 0.08s; }
.kh-chat .kc-chip:nth-child(4) { animation-delay: 0.12s; }
.kh-chat .kc-chip:hover:not(:disabled) { background: rgba(45, 226, 230, 0.16); border-color: var(--c-accent); }
.kh-chat .kc-chip:active:not(:disabled) { transform: scale(0.97); }
.kh-chat .kc-chip:disabled { opacity: 0.5; cursor: default; }
.kh-chat .kc-chip-tone { font-size: 15px; flex: 0 0 auto; }
.kh-chat .kc-chip-text { overflow-wrap: anywhere; font-size: 14px; line-height: 1.3; }

/* the composer */
.kh-chat .kc-compose { flex: 0 0 auto; display: flex; align-items: flex-end; gap: 8px; padding: 8px 10px 18px; background: var(--c-panel); border-top: 1px solid var(--c-line); }
.kh-chat .kc-tray:not([hidden]) + .kc-compose { border-top: 0; }
.kh-chat .kc-field { position: relative; flex: 1 1 auto; min-width: 0; display: flex; }
.kh-chat .kc-input { width: 100%; min-height: 42px; max-height: 124px; resize: none; border-radius: 21px; border: 1px solid var(--c-line); background: var(--c-bg);
  color: var(--c-text); font: inherit; font-size: 15px; line-height: 1.35; padding: 10px 15px; outline: none; overflow-y: auto; scrollbar-width: none; }
.kh-chat .kc-input::placeholder { color: var(--c-dim); }
.kh-chat .kc-input:focus { border-color: rgba(45, 226, 230, 0.6); box-shadow: 0 0 0 3px rgba(45, 226, 230, 0.12); }
.kh-chat .kc-counter { position: absolute; right: 12px; top: -20px; font-size: 11px; color: var(--c-dim); font-variant-numeric: tabular-nums;
  background: var(--c-panel); padding: 0 6px; border-radius: 6px; }
.kh-chat .kc-counter.kc-full { color: var(--c-bad); }
.kh-chat .kc-send { flex: 0 0 auto; width: 42px; height: 42px; border-radius: 50%; border: 0; background: var(--c-accent); color: #04191c; display: grid; place-items: center;
  cursor: pointer; box-shadow: 0 0 14px rgba(45, 226, 230, 0.35); transition: opacity 0.15s ease, transform 0.1s ease; }
.kh-chat .kc-send:active:not(:disabled) { transform: scale(0.92); }
.kh-chat .kc-send:disabled { opacity: 0.35; box-shadow: none; cursor: default; }
.kh-chat .kc-send .kc-icon { stroke-width: 2.6; }
.kh-chat .kc-busy .kc-send { opacity: 0.6; }

/* sheets */
.kh-chat .kc-sheet { position: absolute; inset: 0; z-index: 10; display: flex; flex-direction: column; justify-content: flex-end; }
.kh-chat .kc-scrim { position: absolute; inset: 0; border: 0; background: rgba(3, 4, 8, 0.6); cursor: pointer; animation: kh-chat-fade 0.2s ease-out; }
.kh-chat .kc-panel { position: relative; max-height: 86%; display: flex; flex-direction: column; background: var(--c-panel); border-radius: 22px 22px 0 0;
  border: 1px solid var(--c-line); border-bottom: 0; box-shadow: 0 -20px 50px rgba(0, 0, 0, 0.5); animation: kh-chat-up 0.26s cubic-bezier(0.2, 0.8, 0.2, 1); }
.kh-chat .kc-grip { align-self: center; width: 38px; height: 5px; border-radius: 3px; background: var(--c-line); margin-top: 8px; }
.kh-chat .kc-panel-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 6px 12px 6px 20px; }
.kh-chat .kc-panel-title { margin: 0; font-size: 18px; font-weight: 750; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kh-chat .kc-search { display: flex; align-items: center; gap: 8px; margin: 4px 16px 8px; padding: 0 12px; min-height: 42px; border-radius: 14px; background: var(--c-bg);
  border: 1px solid var(--c-line); color: var(--c-dim); }
.kh-chat .kc-search:focus-within { border-color: rgba(45, 226, 230, 0.6); }
.kh-chat .kc-search .kc-icon { width: 18px; height: 18px; }
.kh-chat .kc-search-input { flex: 1 1 auto; min-width: 0; border: 0; outline: none; background: transparent; color: var(--c-text); font: inherit; min-height: 40px; }
.kh-chat .kc-people { list-style: none; margin: 0; padding: 0 8px 24px; overflow-y: auto; min-height: 0; flex: 1 1 auto; scrollbar-width: thin; scrollbar-color: var(--c-line) transparent; }
.kh-chat .kc-people-head { font-size: 11.5px; font-weight: 750; letter-spacing: 0.1em; text-transform: uppercase; color: var(--c-dim); padding: 12px 12px 4px; }
.kh-chat .kc-person { width: 100%; display: flex; align-items: center; gap: 12px; min-height: 54px; padding: 7px 12px; border: 0; border-radius: 14px; background: transparent;
  cursor: pointer; text-align: left; }
.kh-chat .kc-person:hover:not(:disabled) { background: rgba(255, 255, 255, 0.04); }
.kh-chat .kc-person:disabled { cursor: default; opacity: 0.75; }
.kh-chat .kc-person-text { display: grid; min-width: 0; flex: 1 1 auto; }
.kh-chat .kc-person-name { font-weight: 650; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.kh-chat .kc-person-sub { font-size: 12.5px; color: var(--c-dim); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.kh-chat .kc-person-has { flex: 0 0 auto; font-size: 12px; color: var(--c-accent); font-weight: 650; }
.kh-chat .kc-none { margin: 4px 24px 28px; color: var(--c-dim); }
@keyframes kh-chat-up { from { transform: translateY(40px); opacity: 0; } to { transform: none; opacity: 1; } }
@keyframes kh-chat-fade { from { opacity: 0; } to { opacity: 1; } }

@media (prefers-reduced-motion: reduce) {
  .kh-chat *, .kh-chat *::before, .kh-chat *::after { animation: none !important; transition: none !important; }
}
`;
