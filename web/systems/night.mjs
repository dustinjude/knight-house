// The night panel: the left half of the game screen.
//
//   import { createNight } from './night.mjs';
//   const night = createNight({ client, act, launchMini, openApp, undo, scenarioTitle });
//   column.append(night.el);
//   night.update(view, outputs)   // after every change
//   night.next()                  // the primary action (Space / Enter): advance the night
//   night.chooseIndex(i)          // pick option i (0-based) of the pending choice (keys 1-9)
//   night.destroy()
//
// Between nights it shows the day: date, specials, tonight's offers, the party plan, time controls,
// last night's recap and the dated specials ahead (a time-travel strip, for testing). During a night
// it shows the venue, the phase, the meters, who is here, the narration as a log, the pending choice,
// mini-game offers and Next / End / Undo. Chat and feed are not shown here: they arrive on the phone.
//
// `act(label, fn)` runs one client call and reports a failure (main.mjs owns the error toasts);
// it resolves to the answer, or null when the call failed.

import { h, avatar, avatarStack, clockTime, nameOf, personOf, castMap, moodEmoji, plural, reducedMotion } from './ui-kit.mjs';

const METERS = [
  { key: 'partyEnergy', label: 'Energy', color: '#ff3d9a', night: true },
  { key: 'houseHeat', label: 'House heat', color: '#ff7a4d' },
  { key: 'mess', label: 'Mess', color: '#ffb347' },
  { key: 'campusRep', label: 'Campus rep', color: '#2de2e6' },
  { key: 'drama', label: 'Drama', color: '#b48cff' },
];

const TONE_FAMILY = {
  kind: 'warm', loyal: 'warm', supportive: 'warm', honest: 'warm', wholesome: 'warm', sweet: 'warm', responsible: 'cool', calm: 'cool',
  flirty: 'hot', bold: 'hot', reckless: 'hot', hype: 'hot', wild: 'hot', chaotic: 'hot',
  petty: 'sharp', savage: 'sharp', cold: 'sharp', mean: 'sharp', blunt: 'sharp', roast: 'sharp',
  deflect: 'plain', chill: 'cool', neutral: 'plain', funny: 'cool',
};

const MINI_NAMES = {
  beer_pong: { label: 'Beer pong', icon: '\u{1F3D3}', action: 'Play beer pong' },
  dj_booth: { label: 'The DJ booth', icon: '\u{1F3A7}', action: 'Take the DJ booth' },
};
// The garage table and the aux console: open any time a night is running at the house.
const HOUSE_MINIS = [
  { game: 'beer_pong', place: 'Garage', icon: '\u{1F3D3}', idleLabel: 'play beer pong', offerLabel: 'the table is yours', offerTag: 'Your table' },
  { game: 'dj_booth', place: 'Aux', icon: '\u{1F3A7}', idleLabel: 'take the aux console', offerLabel: 'the decks are yours', offerTag: 'Your turn' },
];
const atTheHouse = (sc) => Boolean(sc) && (sc.hosted === true || sc.venue?.kind === 'house' || sc.venue?.id === 'knight_house' || sc.venue?.id === 'home');
const NEXT_SLOT = { morning: 'Skip to the afternoon', afternoon: 'Skip to the evening', evening: 'Skip to tonight', night: 'Sleep till morning' };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function rippleTitle(view, tag) {
  switch (tag) {
    case 'Event.KelseyHouseWarning': return 'Warning from the house';
    case 'Event.CrowdSurge': return 'Crowd surge';
    case 'Event.CrossGroupClash': return 'The crews clash';
    case 'Event.SpontaneousRoadTrip': return 'Road trip';
    case 'Event.GrizzlyChaos': {
      const pet = (view?.cast ?? []).find((c) => c.isPet);
      return pet ? `${pet.displayName} chaos` : 'Pet chaos';
    }
    default: return String(tag ?? 'Something happened').replace(/^Event\./, '').replace(/([a-z])([A-Z])/g, '$1 $2');
  }
}

export function rippleLine(tag, reason) {
  const r = String(reason ?? '');
  if (/^houseHeat at \d+/.test(r)) return 'The house is running hot. Somebody is about to say something.';
  if (/^partyEnergy at \d+/.test(r)) return 'Everyone is here at once and the room just tipped over.';
  if (/^mess at \d+/.test(r)) return 'The place is a wreck and the dog has noticed.';
  if (/^tension between /.test(r)) return `Things just got tense ${r.replace(/^tension /, '')}.`;
  if (/ over a rumou?r$/.test(r)) return `${r.replace(/ over a rumou?r$/, '')}: it's about a rumour.`;
  if (/^(beat |react |effect$)/.test(r) || !/\s/.test(r)) {
    switch (tag) {
      case 'Event.KelseyHouseWarning': return 'The house has had enough of the noise.';
      case 'Event.CrowdSurge': return 'More people just showed up than anyone planned for.';
      case 'Event.CrossGroupClash': return 'Two crews, one room, and it is not going well.';
      case 'Event.SpontaneousRoadTrip': return 'Somebody has a car and a terrible idea.';
      case 'Event.GrizzlyChaos': return 'Four paws, zero rules.';
      default: return 'Something just shifted.';
    }
  }
  return r;
}

export function statusPhrase(view, a, b, from, to) {
  let x = nameOf(view, a, { you: true });
  let y = nameOf(view, b, { you: true });
  if (y === 'You') [x, y] = [y, x];
  switch (to) {
    case 'talking': return `${x} and ${y} are talking now`;
    case 'dating': return `${x} and ${y} are dating`;
    case 'exes': return `${x} and ${y} broke up`;
    case 'beef': return `${x} and ${y} have beef`;
    case 'crush': return `Something is sparking between ${x} and ${y}`;
    default:
      if (from === 'beef') return `${x} and ${y} squashed it`;
      if (from === 'talking') return `${x} and ${y} stopped talking`;
      if (from === 'crush') return `The spark between ${x} and ${y} fizzled`;
      if (from === 'dating') return `${x} and ${y} are done`;
      return `${x} and ${y} are back to normal`;
  }
}

const STATUS_ICON = { talking: '\u{1F4AC}', dating: '\u{1F49E}', exes: '\u{1F494}', beef: '\u{1F525}', crush: '\u{1F440}', none: '\u{1F91D}' };

function dateLabel(iso) {
  const d = new Date(`${iso}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return iso;
  return `${WEEKDAYS[d.getUTCDay()]}, ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

const prettyId = (id) => {
  const s = String(id ?? '').replace(/_/g, ' ').trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : 'A night out';
};

const logKey = (e) => (e ? `${e.day}|${e.minutes}|${e.kind}|${e.text}` : '');
const lastLogKey = (view) => logKey(view?.log?.[view.log.length - 1]);
const looksLikeId = (text) => !/\s/.test(String(text ?? ''));

export function createNight({ client, act = async (_l, fn) => fn(), launchMini = () => {}, openApp = () => {}, undo = () => client.undo(), scenarioTitle = prettyId, onPersonClick = null, onHeatCheck = null } = {}) {
  let view = null;
  let mode = null; // 'day' | 'night'
  let busy = false;
  let destroyed = false;
  let pendingYou = null;
  let endArmed = null;
  const timers = new Set();

  const el = h('section', { class: 'kn', attrs: { 'aria-label': 'Tonight' } });

  // ================================================================================ shared bits

  function later(fn, ms) {
    const t = setTimeout(() => {
      timers.delete(t);
      fn();
    }, ms);
    timers.add(t);
    return t;
  }

  async function run(label, fn) {
    if (busy) return null;
    busy = true;
    renderBusy();
    try {
      return await act(label, fn);
    } finally {
      busy = false;
      if (!destroyed) renderBusy();
    }
  }

  function makeMeter(def) {
    const value = h('b', { text: '0' });
    const fill = h('i');
    const node = h('div', { class: 'kn-meter', style: { '--kn-c': def.color }, attrs: { role: 'meter', 'aria-label': def.label, 'aria-valuemin': '0', 'aria-valuemax': '100' } },
      h('div', { class: 'kn-meter-top' }, h('span', { class: 'kn-meter-label', text: def.label }), value),
      h('div', { class: 'kn-bar' }, fill));
    let last = null;
    return {
      el: node,
      set(v) {
        const n = Math.max(0, Math.min(100, Math.round(Number(v) || 0)));
        node.setAttribute('aria-valuenow', String(n));
        fill.style.width = `${n}%`;
        if (last !== null && n !== last) {
          const d = n - last;
          value.replaceChildren(h('span', { class: `kn-delta ${d > 0 ? 'kn-delta-up' : 'kn-delta-down'}` }, `${d > 0 ? '+' : ''}${d}`), String(n));
          node.classList.remove('kn-meter-pulse');
          void node.offsetWidth;
          node.classList.add('kn-meter-pulse');
        } else if (last === null || n !== last) {
          value.textContent = String(n);
        }
        last = n;
      },
      reset() { last = null; },
    };
  }

  // Keeps keyboard focus across a re-render: the focused element's data-key is looked up again.
  function keepFocus(container, render) {
    const active = document.activeElement;
    const key = active && container.contains(active) ? active.dataset?.key : null;
    render();
    if (key) container.querySelector(`[data-key="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
  }

  // =========================================================================================== day

  const dayScroll = h('div', { class: 'kn-scroll' });
  const dayInner = h('div', { class: 'kn-day' });
  dayScroll.append(dayInner);
  const dayMeters = METERS.filter((m) => !m.night).map(makeMeter);

  function offerCard(offer) {
    const palette = offer.venue?.palette ?? view?.scenario?.venue?.palette ?? null;
    const going = (offer.going ?? []).map((id) => personOf(view, id)).filter((p) => !p.isPlayer);
    const card = h('article', {
      class: ['kn-offer', offer.special ? 'kn-offer-special' : ''],
      style: palette?.length ? { '--kn-a': palette[0], '--kn-b': palette[1] ?? palette[0] } : null,
    },
    h('div', { class: 'kn-offer-top' },
      h('span', { class: 'kn-emoji', attrs: { 'aria-hidden': 'true' } }, offer.venue?.emoji ?? venueEmoji(offer)),
      h('div', { style: { minWidth: '0' } },
        h('div', { class: 'kn-offer-title' }, offer.title ?? prettyId(offer.scenarioId)),
        h('div', { class: 'kn-offer-venue' }, offer.venue?.name ?? ''))),
    offer.special || offer.hosted ? h('div', { class: 'kn-recap-row' },
      offer.special ? h('span', { class: 'ks-chip ks-chip-amber' }, `★ ${offer.label ?? 'Special'}`) : null,
      offer.hosted ? h('span', { class: 'ks-chip ks-chip-pink' }, 'Hosted') : null) : null,
    offer.blurb ? h('p', { class: 'kn-offer-blurb' }, offer.blurb) : null,
    h('div', { class: 'kn-offer-foot' },
      h('div', { class: 'kn-going' }, going.length ? avatarStack(going, { size: 26, max: 6, ring: 'var(--kh-panel-2)' }) : null,
        h('span', { text: going.length ? `${plural(going.length, 'person', 'people')} going` : 'Nobody has said yet' })),
      h('button', {
        class: 'ks-btn ks-btn-primary ks-btn-small', type: 'button', data: { key: `go:${offer.scenarioId}` },
        on: {
          click: () => {
            const p = view?.party;
            const isPlannedToday = p?.status === 'planned' && p.plan?.date === view.date.iso && p.plan?.scenarioId === offer.scenarioId;
            return isPlannedToday ? run('start party', () => client.partyStart()) : run('start', () => client.start(offer.scenarioId));
          },
        },
      }, "Let's go")));
    return card;
  }

  function venueEmoji(offer) {
    if (offer.hosted) return '\u{1F3E0}';
    return {
      bar: '\u{1F37A}', club: '\u{1FA69}', party: '\u{1F389}', tailgate: '\u{1F3C8}',
      festival: '\u{1F3AA}', holiday: '\u{1F386}', road_trip: '\u{1F697}', spring_break: '\u{1F3D6}',
      hangout: '\u{1F6CB}', beach: '\u{1F3D6}', springs: '\u{1F30A}',
    }[offer.kind] ?? '\u{1F319}';
  }

  function partyCard() {
    const p = view.party;
    if (!p) {
      return h('article', { class: 'kn-offer kn-party-card' },
        h('div', { class: 'kn-offer-top' }, h('span', { class: 'kn-emoji', attrs: { 'aria-hidden': 'true' } }, '\u{1F389}'),
          h('div', null, h('div', { class: 'kn-offer-title' }, 'Throw a party'), h('div', { class: 'kn-offer-venue' }, 'Pick a night, a guest list and how loud it gets'))),
        h('p', { class: 'kn-offer-blurb' }, 'Plans live in the Invites app on your phone. Who says yes depends on who else is coming.'),
        h('div', { class: 'kn-offer-foot' }, h('span'),
          h('button', { class: 'ks-btn ks-btn-small', type: 'button', data: { key: 'invites' }, on: { click: () => openApp('invites') } }, 'Plan it in Invites')));
    }
    const answers = { yes: 0, maybe: 0, no: 0 };
    for (const r of p.rsvps ?? []) if (answers[r.answer] !== undefined) answers[r.answer] += 1;
    const invited = p.plan?.invited?.length ?? 0;
    const isToday = p.plan?.date === view.date.iso;
    const refused = p.status === 'refused';
    const when = isToday ? 'Tonight' : dateLabel(p.plan?.date);
    return h('article', { class: ['kn-offer', 'kn-party-card', isToday && !refused ? 'kn-offer-special' : ''] },
      h('div', { class: 'kn-offer-top' }, h('span', { class: 'kn-emoji', attrs: { 'aria-hidden': 'true' } }, refused ? '\u{1F6AB}' : '\u{1F389}'),
        h('div', { style: { minWidth: '0' } }, h('div', { class: 'kn-offer-title' }, `Your ${scenarioTitle(p.plan?.scenarioId).toLowerCase()}`), h('div', { class: 'kn-offer-venue' }, `${when} · ${plural(invited, 'invite')}`))),
      refused
        ? h('p', { class: 'kn-offer-blurb' }, p.approval?.text ? `The house said no: “${p.approval.text}”` : 'The house said no to this one.')
        : h('div', { class: 'kn-recap-row' },
          h('span', { class: 'ks-chip ks-chip-teal' }, `${answers.yes} going`),
          h('span', { class: 'ks-chip ks-chip-amber' }, `${answers.maybe} maybe`),
          h('span', { class: 'ks-chip' }, `${answers.no} can't`),
          p.forecast?.expected !== undefined ? h('span', { class: 'ks-chip' }, `~${p.forecast.expected} expected`) : null),
      h('div', { class: 'kn-offer-foot' },
        h('button', { class: 'ks-btn ks-btn-small', type: 'button', data: { key: 'invites' }, on: { click: () => openApp('invites') } }, 'Open Invites'),
        isToday && !refused ? h('button', {
          class: 'ks-btn ks-btn-primary ks-btn-small', type: 'button', data: { key: 'party-start' },
          on: { click: () => run('party start', () => client.party.start()) },
        }, 'Start the party') : null));
  }

  function recapCard() {
    const ln = view.lastNight;
    if (!ln) return null;
    const ago = view.date.dayIndex - (ln.day ?? view.date.dayIndex);
    if (ago > 6) return null; // old news
    const heading = ago <= 0 ? 'Last night' : ago === 1 ? 'The night before last' : `${ago} days ago`;
    const rumors = (ln.rumorIds ?? []).map((id) => view.rumors?.find((r) => r.id === id)).filter(Boolean);
    const changes = ln.statusChanges ?? [];
    const d = ln.deltas ?? {};
    const deltaChips = [['campusRep', 'Campus rep'], ['houseHeat', 'House heat'], ['mess', 'Mess'], ['drama', 'Drama']]
      .filter(([k]) => d[k]).map(([k, label]) => h('span', { class: `ks-chip ${d[k] > 0 === (k === 'campusRep') ? 'ks-chip-teal' : 'ks-chip-pink'}` }, `${label} ${d[k] > 0 ? '+' : ''}${d[k]}`));
    return h('section', { class: 'kn-recap', attrs: { 'aria-label': 'Recap' } },
      h('div', { style: { display: 'flex', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap', alignItems: 'baseline' } },
        h('div', null, h('div', { class: 'kn-h', style: { margin: '0' } }, heading), h('div', { class: 'kn-recap-title' }, ln.title ?? prettyId(ln.scenarioId))),
        ln.energyPeak ? h('span', { class: 'ks-chip ks-chip-pink' }, `Peak energy ${ln.energyPeak}`) : null),
      // Engine highlights can start lowercase ("you played a solid set..."): a list item reads as a sentence.
      ln.highlights?.length ? h('ul', null, ln.highlights.map((t) => h('li', null, String(t).charAt(0).toUpperCase() + String(t).slice(1)))) : h('div', { class: 'ks-hint' }, 'A quiet one. Nobody will be talking about it.'),
      changes.length ? h('div', { class: 'kn-recap-row' }, changes.map((c) => h('span', { class: 'kn-pair' },
        avatarStack([personOf(view, c.a), personOf(view, c.b)], { size: 22, ring: 'var(--kh-panel)' }),
        h('span', null, `${STATUS_ICON[c.to] ?? ''} ${statusPhrase(view, c.a, c.b, c.from, c.to)}`)))) : null,
      rumors.length ? h('div', { style: { display: 'grid', gap: '6px' } }, rumors.map((r) => h('div', { class: 'kn-rumor' }, `“${r.text}”`))) : null,
      deltaChips.length ? h('div', { class: 'kn-recap-row' }, deltaChips) : null);
  }

  function upcoming() {
    const today = view.date.iso;
    const list = (view.calendar ?? []).filter((c) => c.iso > today);
    if (!list.length) return null;
    return h('section', { attrs: { 'aria-label': 'Coming up' } },
      h('h3', { class: 'kn-h' }, 'Coming up', h('small', null, 'Time travel for testing: click a day to jump there')),
      h('div', { class: 'kn-dates' }, list.map((c) => h('button', {
        class: ['kn-date', c.scenarioIds?.length ? 'kn-date-night' : ''], type: 'button', data: { key: `jump:${c.iso}` },
        title: `Jump to ${c.label} (${c.iso}). Testing only: days in between pass without anything happening.`,
        on: { click: () => run('jump', () => client.jump(c.iso)) },
      }, h('small', null, dateLabel(c.iso)), h('strong', null, c.label)))));
  }

  let dayNotes = [];
  function dayNotesCard() {
    if (!dayNotes.length) return null;
    return h('section', { class: 'kn-recap', attrs: { 'aria-label': 'Just now' } },
      h('h3', { class: 'kn-h' }, 'Just now'),
      ...dayNotes.map((text) => h('p', { class: 'kn-line' }, text)));
  }

  function renderDay() {
    const d = view.date;
    const offers = view.tonight ?? [];
    keepFocus(dayInner, () => {
      dayInner.replaceChildren(...[
        h('header', { class: 'kn-day-head' },
          h('div', null,
            h('h2', { class: 'kn-day-date' }, `${d.weekday}, ${String(d.label).replace(/^\w+,\s*/, '')}`),
            h('div', { class: 'kn-day-time' }, `${clockTime(d.minutes)} · ${d.slot ?? ''}`)),
          d.special ? h('span', { class: 'kn-special' }, '★ ', d.special) : null),
        dayNotesCard(),
        recapCard(),
        h('section', { attrs: { 'aria-label': 'Tonight' } },
          h('h3', { class: 'kn-h' }, 'Tonight', offers.length ? h('small', null, plural(offers.length, 'thing', 'things') + ' going on') : null),
          h('div', { class: 'kn-offers' },
            offers.length ? offers.map(offerCard) : h('div', { class: 'kn-empty' }, 'Nothing on tonight. The group chat is pretending that is a choice.'),
            partyCard())),
        h('section', { attrs: { 'aria-label': 'Time' } },
          h('h3', { class: 'kn-h' }, 'Time'),
          h('div', { class: 'kn-time-row' },
            h('button', { class: 'ks-btn', type: 'button', data: { key: 'pass' }, on: { click: () => run('pass time', () => client.passTime()) } }, NEXT_SLOT[d.slot] ?? 'Pass time'),
            h('button', { class: 'ks-btn', type: 'button', data: { key: 'nextday' }, on: { click: () => run('next day', () => client.nextDay()) } }, 'Next day'),
            h('button', { class: 'ks-btn ks-btn-ghost', type: 'button', data: { key: 'undo' }, title: 'Undo (Ctrl+Z)', on: { click: () => run('undo', () => undo()) } }, '↶ Undo'))),
        h('section', { attrs: { 'aria-label': 'The house' } },
          h('h3', { class: 'kn-h' }, 'The house'),
          h('div', { class: 'kn-world' }, dayMeters.map((m) => m.el))),
        upcoming(),
      ].filter(Boolean));
    });
    METERS.filter((m) => !m.night).forEach((m, i) => dayMeters[i].set(view.world?.[m.key]));
  }

  // ========================================================================================= night

  const nightMeters = METERS.map(makeMeter);
  const venueEmojiEl = h('span', { class: 'kn-emoji', attrs: { 'aria-hidden': 'true' } });
  const venueTitle = h('h2', { class: 'kn-venue-title' });
  const venueSub = h('div', { class: 'kn-venue-sub' });
  const dots = h('div', { class: 'kn-dots', attrs: { 'aria-hidden': 'true' } });
  const phaseLabel = h('span', { class: 'kn-phase-label' });
  const beatLabel = h('span', { class: 'kn-beat' });
  const progress = h('i');
  const venue = h('header', { class: 'kn-venue' },
    h('div', { class: 'kn-venue-top' }, venueEmojiEl, h('div', { style: { minWidth: '0' } }, venueTitle, venueSub)),
    h('div', { class: 'kn-phase' }, dots, phaseLabel, beatLabel),
    h('div', { class: 'kn-progress', attrs: { 'aria-hidden': 'true' } }, progress));
  const faces = h('div', { class: 'kn-faces' });
  const hereLabel = h('span', { class: 'kn-here-label' });
  const moreFaces = h('button', { class: 'ks-btn ks-btn-ghost ks-btn-small kn-more', type: 'button', hidden: true, on: { click: () => { faces.classList.toggle('kn-faces-all'); renderFacesToggle(); } } });
  const quickHeatBtn = onHeatCheck ? h('button', {
    class: 'kn-heat-btn',
    type: 'button',
    hidden: true,
    data: { action: 'night-heat-check' },
    on: { click: () => onHeatCheck() },
  }, '⚡ Heat Check · House Running Hot') : null;
  const metersRow = h('div', { class: 'kn-meters' }, nightMeters.map((m) => m.el), quickHeatBtn);
  const statusBox = h('div', { class: 'kn-status' },
    metersRow,
    h('div', { class: 'kn-here' }, hereLabel, faces, moreFaces));
  const log = h('div', { class: 'kn-log', attrs: { role: 'log', 'aria-label': 'What happens tonight', 'aria-live': 'polite' } });
  const choiceBox = h('div', { class: 'kn-choice-slot' });
  const logScroll = h('div', { class: 'kn-scroll', on: { scroll: () => { if (nearBottom()) newer.hidden = true; } } }, log, choiceBox);
  const newer = h('button', { class: 'ks-btn ks-btn-small kn-newer', type: 'button', hidden: true, on: { click: () => scrollToEnd(true) } }, 'New lines ↓');
  const logWrap = h('div', { class: 'kn-logwrap' }, logScroll, newer);
  const minisBox = h('div', { class: 'kn-minis' });
  const nextLabel = h('span', null, 'Next');
  const nextBtn = h('button', { class: 'ks-btn ks-btn-primary kn-next', type: 'button', data: { key: 'next' }, on: { click: () => next() } }, nextLabel, h('span', { class: 'ks-kbd kn-long', attrs: { 'aria-hidden': 'true' } }, 'Space'));
  const endLong = h('span', { class: 'kn-long' }, 'End the night');
  const endShort = h('span', { class: 'kn-short' }, 'End');
  const endBtn = h('button', { class: 'ks-btn ks-btn-danger', type: 'button', data: { key: 'end' }, title: 'End the night', on: { click: () => endNight() } }, endLong, endShort);
  const undoBtn = h('button', { class: 'ks-btn ks-btn-ghost', type: 'button', data: { key: 'undo-night' }, title: 'Undo (Ctrl+Z)', attrs: { 'aria-label': 'Undo' }, on: { click: () => run('undo', () => undo()) } }, '↶', h('span', { class: 'kn-long' }, 'Undo'));
  const dock = h('div', { class: 'kn-dock' }, minisBox, h('div', { class: 'kn-actions' }, undoBtn, endBtn, nextBtn));

  // The night's log: built from outputs as they come, rebuilt from view.log after a jump back.
  let entries = [];
  let rendered = 0;
  let anchors = new Map(); // last log key -> entries.length at that point
  let prevKey = '';
  let nightId = null;
  let choiceSig = '';
  let minisSig = '';

  function entriesFrom(outputs) {
    const list = [];
    for (const o of outputs ?? []) {
      switch (o?.type) {
        case 'scenario':
          if (o.event === 'start') list.push({ kind: 'divider', text: `${o.title ?? 'Tonight'} · ${clockTime(view?.date?.minutes ?? 0)}` });
          break;
        case 'phase': list.push({ kind: 'divider', text: o.phase?.label ?? '' }); break;
        case 'narration': if (o.text) list.push({ kind: 'line', text: o.text }); break;
        case 'ripple': list.push({ kind: 'ripple', tag: o.tag, text: rippleLine(o.tag, o.reason) }); break;
        case 'status': list.push({ kind: 'status', a: o.a, b: o.b, from: o.from, to: o.to }); break;
        case 'rumor': list.push({ kind: 'rumor', text: o.text, heardFrom: o.heardFrom }); break;
        case 'moment': if (o.moment?.caption) list.push({ kind: 'moment', text: o.moment.caption }); break;
        case 'mini': list.push({ kind: 'mini', game: o.game, with: o.with ?? [] }); break;
        case 'reaction': if (o.reaction?.dialogue) list.push({ kind: 'reaction', who: o.reaction.speakerId, text: o.reaction.dialogue }); break;
        default: break;
      }
    }
    return list;
  }

  function entriesFromLog(v) {
    const lines = v.log ?? [];
    let start = -1;
    for (let i = lines.length - 1; i >= 0; i--) {
      if (lines[i].kind === 'scenario' && / started$/.test(lines[i].text)) {
        start = i;
        break;
      }
    }
    const list = [{ kind: 'divider', text: `${v.scenario?.title ?? 'Tonight'} · so far` }];
    for (const e of lines.slice(start + 1)) {
      if (e.kind === 'beat' || e.kind === 'choice') {
        if (!looksLikeId(e.text)) list.push({ kind: 'line', text: e.text });
      } else if (e.kind === 'ripple') {
        const m = /^(Event\.\w+): ?(.*)$/.exec(e.text);
        list.push({ kind: 'ripple', tag: m?.[1] ?? e.text, text: rippleLine(m?.[1], m?.[2]) });
      } else if (e.kind === 'status') {
        list.push({ kind: 'note', icon: '\u{1F4AB}', text: e.text });
      } else if (e.kind === 'rumor') {
        const known = v.rumors?.find((r) => r.text === e.text);
        list.push({ kind: 'rumor', text: e.text, heardFrom: known?.heardFrom ?? null });
      }
    }
    return list;
  }

  function entryNode(e) {
    switch (e.kind) {
      case 'divider': return h('div', { class: 'kn-divider' }, e.text);
      case 'line': return h('p', { class: 'kn-line' }, e.text);
      case 'you': return h('div', { class: 'kn-line-you', attrs: { 'aria-label': `You chose: ${e.text}` } }, e.text);
      case 'ripple': return h('div', { class: 'kn-ripple', attrs: { role: 'note' } }, h('strong', null, `⚡ ${rippleTitle(view, e.tag)}`), h('span', null, e.text));
      case 'status': return h('div', { class: 'kn-note' }, h('span', { attrs: { 'aria-hidden': 'true' } }, STATUS_ICON[e.to] ?? '\u{1F4AB}'), h('span', null, statusPhrase(view, e.a, e.b, e.from, e.to)));
      case 'note': return h('div', { class: 'kn-note' }, h('span', { attrs: { 'aria-hidden': 'true' } }, e.icon ?? '\u{1F4AB}'), h('span', null, e.text));
      case 'rumor': return h('div', { class: 'kn-note' }, h('span', { attrs: { 'aria-hidden': 'true' } }, '\u{1F442}'),
        h('span', null, e.heardFrom ? h('b', null, `${nameOf(view, e.heardFrom)} told you: `) : h('b', null, 'You saw it: '), e.text));
      case 'moment': return h('div', { class: 'kn-note' }, h('span', { attrs: { 'aria-hidden': 'true' } }, '\u{1F4F8}'), h('span', null, h('b', null, 'Worth posting: '), e.text));
      case 'mini': {
        const m = MINI_NAMES[e.game] ?? { label: prettyId(e.game), icon: '\u{1F3AE}' };
        return h('div', { class: 'kn-note' }, h('span', { attrs: { 'aria-hidden': 'true' } }, m.icon), h('span', null, `${m.label} is open. It's below when you want it.`));
      }
      case 'reaction': return h('div', { class: 'kn-note' }, h('span', { attrs: { 'aria-hidden': 'true' } }, '\u{1F5E8}'), h('span', null, h('b', null, `${nameOf(view, e.who)}: `), e.text));
      default: return h('p', { class: 'kn-line' }, e.text ?? '');
    }
  }

  function nearBottom() {
    return logScroll.scrollHeight - logScroll.scrollTop - logScroll.clientHeight < 120;
  }

  function scrollToEnd(smooth) {
    newer.hidden = true;
    logScroll.scrollTo({ top: logScroll.scrollHeight, behavior: smooth && !reducedMotion() ? 'smooth' : 'auto' });
  }

  function renderLog({ animate }) {
    if (rendered > entries.length) {
      log.replaceChildren();
      rendered = 0;
      animate = false;
    }
    const stick = rendered === 0 || nearBottom();
    const fresh = entries.slice(rendered);
    fresh.forEach((e, i) => {
      const node = entryNode(e);
      if (animate && !reducedMotion()) {
        node.classList.add('kn-in');
        node.style.animationDelay = `${Math.min(i, 6) * 70}ms`;
      }
      log.append(node);
    });
    rendered = entries.length;
    if (!fresh.length) return;
    if (stick) requestAnimationFrame(() => scrollToEnd(animate));
    else newer.hidden = false;
  }

  function resetLog(list) {
    entries = list;
    rendered = 0;
    log.replaceChildren();
    anchors = new Map();
  }

  function syncLog(outputs) {
    const key = lastLogKey(view);
    const started = (outputs ?? []).some((o) => o?.type === 'scenario' && o.event === 'start');
    let animate = true;
    if (started) {
      resetLog(entriesFrom(outputs));
    } else if (nightId !== view.scenario.id || !entries.length) {
      resetLog(entriesFromLog(view));
      animate = false;
    } else if (key === prevKey || (view.log ?? []).some((e) => logKey(e) === prevKey)) {
      const fresh = entriesFrom(outputs);
      if (fresh.length && pendingYou && client.rev > pendingYou.rev) {
        fresh.unshift({ kind: 'you', text: pendingYou.label });
        pendingYou = null;
      }
      entries.push(...fresh);
    } else if (anchors.has(key)) {
      entries = entries.slice(0, anchors.get(key)); // undo: back to how the log was then
      log.replaceChildren();
      rendered = 0;
      animate = false;
    } else {
      resetLog(entriesFromLog(view));
      animate = false;
    }
    if (pendingYou && client.rev > pendingYou.rev + 1) pendingYou = null;
    nightId = view.scenario.id;
    prevKey = key;
    anchors.set(key, entries.length);
    renderLog({ animate });
  }

  function renderVenue() {
    const sc = view.scenario;
    const palette = sc.venue?.palette ?? [];
    el.style.setProperty('--kn-a', palette[0] ?? '#2de2e6');
    el.style.setProperty('--kn-b', palette[1] ?? palette[0] ?? '#ff3d9a');
    venueEmojiEl.textContent = sc.venue?.emoji ?? '\u{1F319}';
    venueTitle.textContent = sc.title ?? prettyId(sc.id);
    venueSub.textContent = [sc.venue?.name, clockTime(view.date.minutes), sc.hosted ? 'hosted' : null].filter(Boolean).join(' · ');
    const count = sc.phase?.count ?? 1;
    const index = sc.phase?.index ?? 0;
    if (dots.children.length !== count) dots.replaceChildren(...Array.from({ length: count }, () => h('i', { class: 'kn-dot' })));
    [...dots.children].forEach((dot, i) => {
      dot.classList.toggle('kn-dot-done', i < index);
      dot.classList.toggle('kn-dot-now', i === index);
    });
    phaseLabel.textContent = sc.phase?.label ?? '';
    beatLabel.textContent = `beat ${sc.beat} of ${sc.beatsTotal}`;
    beatLabel.setAttribute('aria-label', `Beat ${sc.beat} of ${sc.beatsTotal}, phase ${index + 1} of ${count}`);
    progress.style.width = `${sc.beatsTotal ? Math.min(100, (sc.beat / sc.beatsTotal) * 100) : 0}%`;
  }

  function renderFacesToggle() {
    const all = faces.classList.contains('kn-faces-all');
    const overflow = faces.scrollHeight > faces.clientHeight + 2;
    moreFaces.hidden = !all && !overflow;
    moreFaces.textContent = all ? 'Less' : `All ${view?.scenario?.present?.length ?? ''}`;
  }

  function drunkWord(n) {
    if (n >= 70) return 'wasted';
    if (n >= 45) return 'drunk';
    if (n >= 20) return 'tipsy';
    return 'sober';
  }

  function renderFaces() {
    const map = castMap(view);
    const present = (view.scenario.present ?? []).map((id) => map.get(id) ?? personOf(view, id));
    const sig = present.map((p) => `${p.id}:${p.drunk}:${p.mood}`).join(',');
    if (faces.dataset.sig === sig) return;
    faces.dataset.sig = sig;
    hereLabel.textContent = `Here (${present.length})`;
    faces.replaceChildren(...present.map((p) => {
      const drunk = Math.max(0, Math.min(100, Number(p.drunk) || 0));
      const label = `${p.isPlayer ? 'You' : p.displayName}${p.isPet ? '' : ` · ${drunkWord(drunk)}`}${p.mood ? ` · ${moodEmoji(p.mood)} ${p.mood}` : ''}`;
      if (p.isPlayer) {
        return h('span', { class: ['kn-face', drunk >= 70 ? 'kn-face-wasted' : ''], style: { '--kn-drunk': `${drunk}%` }, attrs: { title: label, role: 'img', 'aria-label': label } },
          avatar(p, { size: 30, title: false }));
      }
      return h('button', {
        type: 'button',
        class: ['kn-face', 'kn-face-clickable', drunk >= 70 ? 'kn-face-wasted' : ''],
        style: { '--kn-drunk': `${drunk}%` },
        data: { personId: p.id },
        attrs: { title: `${label} — Click to interact`, 'aria-label': label },
        on: { click: (ev) => onPersonClick?.(p.id, ev) },
      }, avatar(p, { size: 30, title: false }));
    }));
    requestAnimationFrame(renderFacesToggle);
  }

  function renderDock() {
    const sc = view.scenario;
    const c = sc.choice;
    const sig = c ? `${c.beatId}|${c.prompt}|${c.options.map((o) => o.id).join(',')}` : '';
    if (sig !== choiceSig) {
      choiceSig = sig;
      keepFocus(choiceBox, () => {
        choiceBox.replaceChildren(c ? h('div', { class: 'kn-choice', attrs: { role: 'group', 'aria-label': 'Your call' } },
          h('p', { class: 'kn-choice-prompt' }, c.prompt),
          h('div', { class: 'kn-options' }, c.options.map((o, i) => h('button', {
            class: 'kn-option', type: 'button', data: { key: `opt:${o.id}` },
            on: { click: () => choose(o) },
          },
          i < 9 ? h('span', { class: 'ks-kbd', attrs: { 'aria-hidden': 'true' } }, String(i + 1)) : null,
          h('span', { class: 'kn-option-label' }, o.label),
          o.tone ? h('span', { class: `kn-tone kn-tone-${TONE_FAMILY[o.tone] ?? 'plain'}` }, o.tone) : null)))) : '');
      });
      if (c) {
        requestAnimationFrame(() => {
          const promptEl = choiceBox.querySelector('.kn-choice-prompt');
          if (promptEl && choiceBox.offsetHeight > logWrap.clientHeight * 0.6) promptEl.scrollIntoView({ block: 'start', behavior: 'instant' });
          else scrollToEnd(true);
        });
      }
    }
    const minis = sc.minis ?? [];
    const home = atTheHouse(sc);
    const msig = `${home ? 'house' : 'out'}|${minis.map((m) => `${m.game}:${(m.with ?? []).join('.')}`).join('|')}`;
    if (msig !== minisSig) {
      minisSig = msig;
      keepFocus(minisBox, () => {
        // At the house the garage table and the aux console are always there (the Garage / Aux pair);
        // an offer from the night lights its button up and brings the people it names. Elsewhere only
        // the night's own offers show.
        const offers = home ? minis.filter((m) => !HOUSE_MINIS.some((x) => x.game === m.game)) : minis;
        const fixed = home ? HOUSE_MINIS.map((x) => houseMiniButton(x, minis.find((m) => m.game === x.game))) : [];
        minisBox.replaceChildren(...fixed, ...offers.map((m) => {
          const info = MINI_NAMES[m.game] ?? { label: prettyId(m.game), icon: '\u{1F3AE}' };
          const people = (m.with ?? []).map((id) => personOf(view, id));
          return h('button', {
            class: 'ks-btn ks-btn-small', type: 'button', data: { key: `mini:${m.game}` },
            title: people.length ? `${info.label} with ${people.map((p) => p.displayName).join(', ')}` : info.label,
            on: { click: () => launchMini(m.game, m.with ?? []) },
          }, h('span', { attrs: { 'aria-hidden': 'true' } }, info.icon), info.action ?? `Play ${info.label.toLowerCase()}`, people.length ? avatarStack(people, { size: 20, max: 4, ring: 'var(--kh-panel-2)' }) : null);
        }));
      });
    }
    renderBusy();
  }

  function houseMiniButton(x, offer) {
    const people = (offer?.with ?? []).map((id) => personOf(view, id)).filter((p) => !p.isPlayer);
    const label = offer
      ? `${x.place}: ${x.offerLabel}${people.length ? ` with ${people.map((p) => p.displayName).join(', ')}` : ''}`
      : `${x.place}: ${x.idleLabel}`;
    return h('button', {
      class: ['ks-btn', 'ks-btn-small', 'kn-house-mini', offer ? 'kn-house-mini-live' : ''], type: 'button', data: { key: `mini:${x.game}` },
      title: label, attrs: { 'aria-label': label },
      on: { click: () => launchMini(x.game, offer?.with ?? []) },
    },
    h('span', { attrs: { 'aria-hidden': 'true' } }, x.icon),
    h('span', null, x.place),
    offer ? h('span', { class: 'kn-house-mini-tag' }, x.offerTag) : null,
    people.length ? avatarStack(people, { size: 20, max: 3, ring: 'var(--kh-panel-2)' }) : null);
  }

  function renderBusy() {
    const sc = view?.scenario;
    const waiting = Boolean(sc?.choice);
    nextBtn.disabled = !sc || waiting || busy;
    nextBtn.setAttribute('aria-busy', busy ? 'true' : 'false');
    nextLabel.replaceChildren(...(waiting ? [h('span', { class: 'kn-long' }, 'Pick an option above'), h('span', { class: 'kn-short' }, 'Choose above')] : ['Next']));
    endBtn.disabled = !sc || busy;
    for (const b of choiceBox.querySelectorAll('button')) b.disabled = busy;
  }

  function renderNight(outputs) {
    renderVenue();
    const world = view.world ?? {};
    METERS.forEach((m, i) => nightMeters[i].set(world[m.key]));
    if (quickHeatBtn) {
      const hot = Number(world.houseHeat ?? 0) >= 30 || Number(world.drama ?? 0) >= 45;
      quickHeatBtn.hidden = !hot;
    }
    renderFaces();
    syncLog(outputs);
    renderDock();
  }

  // ======================================================================================= actions

  async function next() {
    if (!view?.scenario || view.scenario.choice || busy) return false;
    await run('advance', () => client.advance());
    return true;
  }

  async function choose(option) {
    if (!view?.scenario?.choice || busy) return;
    const beforeLen = entries.length;
    const answer = await run('choose', () => client.choose(option.id));
    if (answer) {
      // Only the tab whose choice succeeded shows the 'you' bubble, inserted before this choice's outputs.
      const insertAt = Math.min(beforeLen, entries.length);
      entries.splice(insertAt, 0, { kind: 'you', text: option.label });
      log.replaceChildren();
      rendered = 0;
      renderLog({ animate: false });
    }
  }

  function chooseIndex(i) {
    const option = view?.scenario?.choice?.options?.[i];
    if (option) choose(option);
    return Boolean(option);
  }

  function endNight(e) {
    if (!view?.scenario || busy) return;
    if (!endArmed) {
      endBtn.classList.add('ks-armed');
      endLong.textContent = 'Sure? End it now';
      endShort.textContent = 'Sure?';
      endArmed = later(disarm, 3200);
      return;
    }
    if (e?.detail > 1) return;
    disarm();
    run('end', () => client.end());
  }

  function disarm() {
    if (endArmed) clearTimeout(endArmed);
    timers.delete(endArmed);
    endArmed = null;
    endBtn.classList.remove('ks-armed');
    endLong.textContent = 'End the night';
    endShort.textContent = 'End';
  }

  // ======================================================================================== update

  function setMode(next) {
    if (mode === next) return;
    mode = next;
    disarm();
    if (next === 'day') {
      el.replaceChildren(dayScroll);
      el.style.removeProperty('--kn-a');
      el.style.removeProperty('--kn-b');
      dayScroll.scrollTop = 0;
      for (const m of dayMeters) m.reset();
    } else {
      el.replaceChildren(venue, statusBox, logWrap, dock);
      for (const m of nightMeters) m.reset();
      faces.classList.remove('kn-faces-all');
      faces.dataset.sig = '';
      choiceSig = null;
      minisSig = null;
    }
  }

  function update(v, outputs = []) {
    if (destroyed || !v) return;
    view = v;
    if (v.scenario) {
      dayNotes = [];
      setMode('night');
      renderNight(outputs);
    } else {
      const narrs = (outputs ?? []).filter((o) => o?.type === 'narration' && o.text).map((o) => o.text);
      if (narrs.length) dayNotes = [...dayNotes, ...narrs].slice(-4);
      setMode('day');
      nightId = null;
      entries = [];
      rendered = 0;
      renderDay();
    }
  }

  function destroy() {
    destroyed = true;
    for (const t of timers) clearTimeout(t);
    timers.clear();
    el.remove();
  }

  return {
    el,
    update,
    next,
    chooseIndex,
    destroy,
    get running() { return Boolean(view?.scenario); },
    get waiting() { return Boolean(view?.scenario?.choice); },
    get busy() { return busy; },
  };
}
