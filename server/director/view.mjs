// director.view(state): everything a UI needs, resolved and copied. It reads the save and never changes it.
import { dateInfo, isoOf } from './calendar.mjs';
import { readPair } from './relations.mjs';
import { publicChoice } from './beats.mjs';
import { tonight } from './scenario.mjs';
import { publicMessage } from './social.mjs';
import { feedUpdate, quickIds, quickLabel } from './social-feed.mjs';
import { partyForecast } from './party.mjs';
import { clone } from './util.mjs';

const MESSAGES = 60;
const LOG = 60;
const CALENDAR = 12;
const DAY = 1440;
const SHOWN_STATUSES = ['talking', 'dating', 'exes', 'beef'];

export function view(run) {
  const { state, eng: { cast } } = run;
  const model = {
    player: { id: state.playerId, name: cast.firstName(state.playerId) },
    date: dateInfo(run),
    world: state.world,
    cast: cast.ids.map((id) => castEntry(run, id)),
    scenario: scenarioView(run),
    tonight: tonight(run),
    threads: threadsView(state),
    feed: feedView(run),
    party: partyView(run),
    couples: couplesView(run),
    rumors: rumorsView(state),
    lastNight: state.lastNight,
    calendar: calendarView(run),
    log: state.log.slice(-LOG),
  };
  // A copy: nothing a UI does to the view model can reach the save or the engine's caches.
  return clone(model);
}

function castEntry(run, id) {
  const { state, eng: { cast } } = run;
  const c = state.chars[id];
  return {
    id, name: cast.firstName(id), displayName: cast.displayName(id), group: cast.groupOf(id),
    isResident: cast.isResident(id), isPet: cast.isPet(id), mood: c.mood, drunk: c.drunk,
    present: state.scenario ? state.scenario.present.includes(id) : false,
    isPlayer: id === state.playerId,
    rel: id === state.playerId ? null : relToPlayer(run, id),
  };
}

// How this person stands with the player. likesYou is their attraction, bucketed.
function relToPlayer(run, id) {
  const pair = readPair(run, run.state.playerId, id);
  const attraction = pair.attr?.[id] ?? 0;
  return {
    trust: pair.trust, tension: pair.tension ?? 0, status: pair.status ?? 'none',
    likesYou: attraction >= 60 ? 'yes' : attraction >= 40 ? 'maybe' : 'no',
  };
}

function scenarioView(run) {
  const { state, eng: { index } } = run;
  const sc = state.scenario;
  if (!sc) return null;
  const { pack } = index.scenarios[sc.id];
  const venue = index.venues[sc.venueId];
  const phase = pack.phases[sc.phaseIndex];
  return {
    id: sc.id, title: pack.title, kind: pack.kind, hosted: pack.hosted === true,
    venue: { id: venue.id, name: venue.name, emoji: venue.emoji ?? null, palette: venue.palette ?? [] },
    phase: { id: phase.id, label: phase.label, index: sc.phaseIndex, count: pack.phases.length },
    beat: sc.beatCount, beatsTotal: beatsTotal(sc),
    present: sc.present,
    choice: sc.choice ? publicChoice(sc.choice) : null,
    minis: sc.minis.map((mini) => ({ game: mini.game, with: mini.with })),
    flags: Object.keys(sc.flags),
  };
}

// How long the night is as things stand: the beats played, what is left of this phase, and the phases
// still ahead. A shutdown skips phases and an `end` effect skips everything, so neither is counted;
// an encore is a beat played, so the total grows with it. `beat` never passes it.
function beatsTotal(sc) {
  if (sc.ending) return sc.beatCount;
  const ahead = sc.phaseBeats.slice(sc.phaseIndex + 1).reduce((sum, n) => sum + n, 0);
  return sc.beatCount + Math.max(0, sc.beatsLeft) + ahead;
}

// Message ids count up across the whole save, so the id of a thread's last message orders the threads.
const messageNumber = (message) => Number(message.id.slice(3));

function threadsView(state) {
  const threads = Object.values(state.threads).map((thread, order) => {
    const last = thread.messages.at(-1) ?? null;
    return {
      order, recency: last ? messageNumber(last) : -1,
      thread: {
        id: thread.id, name: thread.name, kind: thread.kind, members: thread.members, unread: thread.unread,
        last: last ? { from: last.from, text: last.text, t: last.t } : null,
        messages: thread.messages.slice(-MESSAGES).map(publicMessage),
      },
    };
  });
  return threads.sort((x, y) => y.recency - x.recency || x.order - y.order).map((entry) => entry.thread);
}

const minutesOf = (t) => t.day * DAY + t.minutes;

function feedView(run) {
  const { state, eng } = run;
  const now = minutesOf(state.clock);
  const newestFirst = state.feed.slice().reverse();
  const fresh = (item) => now - minutesOf(item.t) <= DAY;
  return {
    stories: newestFirst.filter((item) => item.kind === 'story' && fresh(item))
      .map(({ id, from, caption, scene, with: withIds, t, seen, photo }) => ({
        id, from, caption, scene, with: withIds, t, seen: seen === true, ...(photo ? { photo } : {}),
      })),
    posts: newestFirst.filter((item) => item.kind !== 'story').map((item) => {
      const { id, from, caption, scene, with: withIds, t, photo } = item;
      const { likes, liked, comments } = feedUpdate(state, item);
      return { id, from, caption, scene, with: withIds, t, likes, liked, comments, ...(photo ? { photo } : {}) };
    }),
    moments: state.moments.filter((moment) => !moment.posted).map(({ id, caption, about, risk }) => ({ id, caption, about, risk })),
    quickComments: quickIds(eng).map((id) => ({ id, label: quickLabel(run, eng.content.lines.feed.comments[id]) })),
  };
}

function partyView(run) {
  const { party } = run.state;
  if (!party) return null;
  return {
    id: party.id, plan: party.plan, status: party.status,
    approval: party.approval ? { answer: party.approval.answer, text: party.approval.text } : null,
    rsvps: Object.entries(party.rsvps).map(([id, rsvp]) => ({ id, answer: rsvp.answer, reason: rsvp.reason })),
    forecast: partyForecast(run, party),
  };
}

// Pairs worth knowing about, that the player would know about: they are in it, it is common knowledge
// (a couple from the seed), it happened in front of them, or they heard a rumour about the two.
function couplesView(run) {
  const { state, eng: { cast } } = run;
  const player = state.playerId;
  const heard = state.rumors.filter((rumor) => rumor.knownBy[player]);
  const couples = [];
  for (const [key, pair] of Object.entries(state.pairs)) {
    if (!SHOWN_STATUSES.includes(pair.status)) continue;
    const [a, b] = key.split('|');
    const known = a === player || b === player || pair.seen === true
      || (pair.status === 'dating' && (cast.isSeedPartner(a, b) || cast.isProtectedPair(a, b)))
      || (pair.status === 'exes' && cast.isSeedExes(a, b))
      || heard.some((rumor) => rumor.about.includes(a) && rumor.about.includes(b));
    if (known) couples.push({ a, b, status: pair.status });
  }
  return couples;
}

// Newest first. heardFrom is null for something the player saw first-hand.
function rumorsView(state) {
  const player = state.playerId;
  return state.rumors.filter((rumor) => rumor.knownBy[player]).reverse()
    .map(({ id, text, about, knownBy }) => ({ id, text, about, heardFrom: knownBy[player].from, day: knownBy[player].day }));
}

// The next named days: each labelled date, and each labelled range once (from today if it has begun).
function calendarView(run) {
  const { state, eng: { index } } = run;
  const cal = index.calendar;
  const today = cal.start + state.clock.day;
  const upcoming = [
    ...cal.dates.filter((d) => d.label && d.at >= today).map((d) => ({ at: d.at, label: d.label, tags: d.tags })),
    ...cal.ranges.filter((r) => r.label && r.to >= today).map((r) => ({ at: Math.max(r.from, today), label: r.label, tags: r.tags })),
  ];
  return upcoming
    .map((entry, order) => ({ ...entry, order }))
    .sort((x, y) => x.at - y.at || x.order - y.order)
    .slice(0, CALENDAR)
    .map(({ at, label, tags }) => ({
      iso: isoOf(at), label, tags,
      scenarioIds: index.scenarioPacks.filter((pack) => pack.offer.tags.some((tag) => tags.includes(tag))).map((pack) => pack.id),
    }));
}
