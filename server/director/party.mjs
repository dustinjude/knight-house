// The party planner: a forecast for a plan, the owner's say, invites, RSVPs, and the night it turns into.
import { DirectorError } from './errors.mjs';
import { LIMITS, PARTY_EXTRAS, PARTY_OPENNESS, PARTY_SUPPLIES, RSVP_ANSWERS } from './constants.mjs';
import { chance, hashFloat, randInt, shuffle } from './rng.mjs';
import { clamp100, isObject, sortedBy } from './util.mjs';
import { emit, logLine, nextId } from './run.mjs';
import { dayIndexOf, dayInfo } from './calendar.mjs';
import { changePair, pairNames, partnerOf, statusOf, tensionOf, trustOf } from './relations.mjs';
import { hostId } from './people.mjs';
import { changeChar, changeWorld } from './effects.mjs';
import { dmThread, postFeed, postMessage } from './social.mjs';
import { startScenario } from './scenario.mjs';
import { sayLine } from './lines.mjs';

// The share of invitees who have answered: as the invite lands, then after each slot of the day.
const ANSWERED_BY = [0.45, 0.75, 0.92, 1];
const CONFLICTS_SHOWN = 10;
const CONFLICT_ORDER = ['beef', 'exes', 'cross_group', 'namesakes'];
const EXTRA_VIBE = { dj: 8, beer_pong: 6, pool: 6, firepit: 4, movie_room: 2 };
const EXTRA_HEAT = { dj: 8, beer_pong: 2, pool: 4, firepit: 2, movie_room: 0 };
const SUPPLY_VIBE = { byob: 0, chip_in: 2, host_covers: 5 };
const SUPPLY_PULL = { byob: 0, chip_in: -0.04, host_covers: 0.06 };

const bad = (message) => new DirectorError('bad_plan', message);
const dayOf = (run, plan) => dayIndexOf(run.eng, plan.date);
const packOf = (run, plan) => run.eng.index.scenarios[plan.scenarioId].pack;
// A day the calendar names on its own date (Halloween, a home game): a labelled week or break does not count.
const namedDay = (run, plan) => dayInfo(run.eng, dayOf(run, plan)).specials.find((special) => special.at !== undefined)?.label ?? null;
// What {date} says for the party: "Halloween" when the day itself has a name, else "Friday".
const whenWord = (run, plan) => namedDay(run, plan) ?? dayInfo(run.eng, dayOf(run, plan)).weekday;

// --- the plan ---------------------------------------------------------------------------------------

// A plan as the engine keeps it: checked, with defaults filled in and the guest list in cast order.
export function checkedPlan(run, plan) {
  const { state, eng } = run;
  const { cast } = eng;
  if (!isObject(plan)) throw bad('a plan is an object: { scenarioId, date, invited, openness, extras, supplies, neighborsWarned }');
  const info = typeof plan.scenarioId === 'string' && Object.hasOwn(eng.index.scenarios, plan.scenarioId) ? eng.index.scenarios[plan.scenarioId] : null;
  if (!info) throw new DirectorError('unknown_scenario', `no scenario "${plan.scenarioId}"`);
  if (info.pack.hosted !== true) throw bad(`"${plan.scenarioId}" is not something the house hosts`);
  const day = dayIndexOf(eng, plan.date);
  if (day === null) throw new DirectorError('bad_date', `"${plan.date}" is not a YYYY-MM-DD date`);
  if (day < state.clock.day) throw new DirectorError('bad_date', `${plan.date} is in the past`);
  const invited = plan.invited ?? [];
  if (!Array.isArray(invited)) throw bad('invited must be a list of character ids');
  const unknown = invited.find((id) => !cast.has(id));
  if (unknown !== undefined) throw new DirectorError('unknown_character', `no character "${unknown}"`);
  const pick = (value, allowed, name) => {
    if (value === undefined || value === null) return allowed[0];
    if (!allowed.includes(value)) throw bad(`${name} must be one of: ${allowed.join(', ')}`);
    return value;
  };
  const extras = plan.extras ?? [];
  if (!Array.isArray(extras) || extras.some((extra) => !PARTY_EXTRAS.includes(extra))) throw bad(`extras must be a list of: ${PARTY_EXTRAS.join(', ')}`);
  return {
    scenarioId: plan.scenarioId, date: plan.date,
    invited: cast.humanIds.filter((id) => id !== state.playerId && invited.includes(id)),
    openness: pick(plan.openness, PARTY_OPENNESS, 'openness'),
    extras: PARTY_EXTRAS.filter((extra) => extras.includes(extra)),
    supplies: pick(plan.supplies, PARTY_SUPPLIES, 'supplies'),
    neighborsWarned: plan.neighborsWarned === true,
  };
}

// --- who comes --------------------------------------------------------------------------------------

// One invitee's answer: a score from how they stand with the player and the host, how social they
// are, the date, and who else is on the list. The wobble is a hash of the plan and the person, so
// the same plan in the same save always gets the same answer.
function rsvpOf(run, plan, id, bridgeIn) {
  const { state, eng } = run;
  const { cast } = eng;
  const player = state.playerId;
  const others = plan.invited.filter((other) => other !== id);
  const host = hostId(run);
  const partner = partnerOf(run, id);
  const withPartner = others.includes(partner) ? partner : null;
  const family = others.find((other) => cast.isFamily(id, other)) ?? null;
  const close = others.filter((other) => other !== partner && !cast.isFamily(id, other) && (cast.isBond(id, other) || trustOf(run, id, other) >= 75));
  const friend = sortedBy(close, (other) => trustOf(run, id, other))[0] ?? null;
  const rival = sortedBy(others.filter((other) => statusOf(run, id, other) === 'beef'), (other) => tensionOf(run, id, other))[0] ?? null;
  const ex = others.find((other) => statusOf(run, id, other) === 'exes') ?? null;
  const special = namedDay(run, plan) !== null;
  const outsider = cast.groupOf(id) !== cast.primaryGroupId;

  let score = 0.45;
  score += ((trustOf(run, player, id) - 50) / 100) * 0.6;
  if (host && host !== id) score += ((trustOf(run, host, id) - 50) / 100) * 0.3;
  score += ((state.chars[id].traits.social - 50) / 100) * 0.5;
  if (cast.isResident(id)) score += 0.25;
  if (special) score += 0.25;
  if (withPartner || partner === player) score += 0.3;
  if (family || cast.isFamily(id, player)) score += 0.2;
  if (friend) score += 0.12;
  if (rival) score -= 0.45;
  if (ex) score -= 0.3;
  if (outsider) score -= bridgeIn ? 0.04 : 0.34;
  score += SUPPLY_PULL[plan.supplies];
  score += (hashFloat(state.seed, 'rsvp', plan.scenarioId, plan.date, id) - 0.5) * 0.5;

  if (score >= 0.6) {
    // Whatever pulled them in may be the reason they give, or they just say yes: a hash picks, so a
    // whole guest list does not answer in chorus.
    const why = [[null, null, 2]];
    if (withPartner) why.push(['partner', withPartner, 4]);
    if (family) why.push(['family', family, 3]);
    if (friend) why.push(['friend', friend, 2]);
    if (special) why.push(['special', null, 2]);
    let roll = hashFloat(state.seed, 'rsvp_why', plan.scenarioId, plan.date, id) * why.reduce((sum, [, , weight]) => sum + weight, 0);
    const [reason, about] = why.find(([, , weight]) => (roll -= weight) < 0) ?? why[0];
    return { answer: 'yes', reason, about };
  }
  if (score >= 0.42) return { answer: 'maybe', reason: null, about: null };
  if (rival) return { answer: 'no', reason: 'beef', about: rival };
  if (ex) return { answer: 'no', reason: 'exes', about: ex };
  if (outsider && !bridgeIn) return { answer: 'no', reason: 'otherGroup', about: null };
  return { answer: 'no', reason: 'busy', about: null };
}

// The other crew comes when the bridge does. `known` are answers already in.
function bridgeComing(run, plan, known) {
  const bridge = run.eng.cast.bridgeId;
  if (!bridge || bridge === run.state.playerId) return true;
  if (!plan.invited.includes(bridge)) return false;
  return (known[bridge] ?? rsvpOf(run, plan, bridge, true)).answer !== 'no';
}

// --- the forecast -----------------------------------------------------------------------------------

// party.preview(state, plan): what the plan would get. Reads the save, never changes it, never rolls.
export function previewParty(run, plan) {
  return forecastFor(run, checkedPlan(run, plan));
}

// The same for a plan already sent: answers that are in stand as given.
export const partyForecast = (run, party) => forecastFor(run, party.plan, party.rsvps);

function forecastFor(run, plan, known = {}) {
  const { state, eng } = run;
  const { cast } = eng;
  const bridgeIn = bridgeComing(run, plan, known);
  const answers = Object.fromEntries(plan.invited.map((id) => [id, known[id] ?? rsvpOf(run, plan, id, bridgeIn)]));
  const [yes, maybe, no] = RSVP_ANSWERS.map((answer) => plan.invited.filter((id) => answers[id].answer === answer));
  const walkIns = plan.openness === 'invite_only' ? 0 : Math.round(yes.length * 0.25) + (plan.openness === 'posted' ? 3 : 0);
  const expected = yes.length + Math.round(maybe.length / 2) + walkIns;
  const found = conflictsOf(run, plan);
  const count = (kind) => found.filter((conflict) => conflict.kind === kind).length;
  const mood = ownerMood(run, plan);
  const special = namedDay(run, plan) !== null;
  const social = yes.length ? yes.reduce((sum, id) => sum + state.chars[id].traits.social, 0) / yes.length : 50;
  const sum = (table) => plan.extras.reduce((total, extra) => total + table[extra], 0);
  const open = { invite_only: 0, plus_ones: 1, posted: 2 }[plan.openness];

  const vibe = 28 + Math.min(expected, 20) * 1.6 + (social - 50) * 0.3 + sum(EXTRA_VIBE) + SUPPLY_VIBE[plan.supplies]
    + (special ? 10 : 0) - count('beef') * 4 - count('exes') * 2;
  const dramaRisk = state.world.drama * 0.5 + count('beef') * 15 + count('exes') * 10 + count('cross_group') * 6 + count('namesakes') * 4
    + open * 4 + (expected > 15 ? 5 : 0) - (plan.extras.includes('movie_room') ? 3 : 0);
  const heatRisk = state.world.houseHeat * 0.7 + expected * 1.5 + sum(EXTRA_HEAT) + [0, 5, 15][open]
    + (mood === 'wary' ? 6 : 0) - (plan.neighborsWarned ? 15 : 0);

  const outsiders = plan.invited.some((id) => cast.groupOf(id) !== cast.primaryGroupId);
  const heat = clamp100(heatRisk);
  return {
    expected, yes, maybe, no,
    vibe: clamp100(vibe), dramaRisk: clamp100(dramaRisk), heatRisk: heat,
    conflicts: found.slice(0, CONFLICTS_SHOWN),
    ownerMood: mood,
    notes: notesFor(run, plan, { mood, special, heat, missingBridge: outsiders && !bridgeIn }),
  };
}

// Pairs on the list (the player included) who are trouble in the same room.
function conflictsOf(run, plan) {
  const people = [run.state.playerId, ...plan.invited];
  const found = [];
  for (let i = 0; i < people.length; i++) {
    for (let j = i + 1; j < people.length; j++) {
      const [a, b] = [people[i], people[j]];
      const kind = conflictKind(run, a, b);
      if (kind) found.push({ a, b, kind, text: conflictText(run, kind, a, b) });
    }
  }
  return sortedBy(found, (conflict) => CONFLICT_ORDER.indexOf(conflict.kind), 'min');
}

function conflictKind(run, a, b) {
  const { cast } = run.eng;
  const status = statusOf(run, a, b);
  if (status === 'beef' || status === 'exes') return status;
  if (!cast.sameGroup(a, b) && tensionOf(run, a, b) >= 25) return 'cross_group';
  return cast.namesakesOf(a).includes(b) ? 'namesakes' : null;
}

function conflictText(run, kind, a, b) {
  const us = pairNames(run, a, b);
  if (kind === 'beef') return `${us} have beef`;
  if (kind === 'exes') return `${us} are exes`;
  if (kind === 'cross_group') return `${us} do not get along`;
  return `two people called ${run.eng.cast.firstName(a)} are on the list`;
}

// How the owner takes it: the state of the house, and how far they trust the player. No dice.
function ownerMood(run, plan) {
  const { state, eng: { cast } } = run;
  if (cast.ownerId === state.playerId) return 'fine';
  const { houseHeat, mess } = state.world;
  const strain = houseHeat * 0.6 + mess * 0.4 - (trustOf(run, cast.ownerId, state.playerId) - 50) * 0.5
    + (plan.openness === 'posted' ? 8 : 0) + (plan.invited.length > 18 ? 5 : 0) - (plan.neighborsWarned ? 6 : 0);
  return strain >= 60 ? 'no' : strain >= 32 ? 'wary' : 'fine';
}

function notesFor(run, plan, { mood, special, heat, missingBridge }) {
  const { state, eng: { cast } } = run;
  const owner = cast.firstName(cast.ownerId);
  const notes = [];
  if (!plan.invited.length) notes.push('Nobody is on the list yet.');
  if (mood === 'no') notes.push(`${owner} is going to say no: the house needs to cool off first.`);
  if (mood === 'wary') notes.push(`${owner} will allow it, but one warning from next door and it is over.`);
  if (special) notes.push(`It is ${whenWord(run, plan)}: people make the effort.`);
  if (missingBridge && cast.bridgeId && cast.bridgeId !== state.playerId) notes.push(`Without ${cast.firstName(cast.bridgeId)} the other crew mostly stays home.`);
  if (plan.openness === 'posted') notes.push('Posted publicly: expect people nobody invited, and more noise.');
  if (plan.openness === 'plus_ones') notes.push('Plus-ones are welcome: a few extra faces.');
  if (plan.neighborsWarned) notes.push('The neighbors have been warned, which buys some patience.');
  else if (heat >= 60) notes.push('Nobody has warned the neighbors.');
  return notes;
}

// --- sending ----------------------------------------------------------------------------------------

// party.send(state, plan): the owner is asked first (unless the player owns the house). A no stops it
// there. Otherwise the invites go out as a thread and the first answers come straight back.
export function sendParty(run, rawPlan) {
  const { state, eng } = run;
  const { cast } = eng;
  if (state.party && state.party.status !== 'refused') throw new DirectorError('party_exists', 'a party is already planned: cancel it first');
  const plan = checkedPlan(run, rawPlan);
  const pack = packOf(run, plan);
  const party = { id: nextId(state, 'party'), plan, rsvps: {}, approval: null, status: 'planned', slots: 0, threadId: null };
  state.party = party;
  logLine(run, 'party', `${pack.title} planned for ${whenWord(run, plan)}`);
  if (askOwner(run, party) === 'no') {
    party.status = 'refused';
    emit(run, { type: 'toast', text: `${cast.firstName(cast.ownerId)} said no. No invites went out.` });
    return;
  }
  sendInvites(run, party);
  collectRsvps(run, party);
}

function askOwner(run, party) {
  const { state, eng } = run;
  const { cast } = eng;
  if (cast.ownerId === state.playerId) return 'fine';
  const answer = ownerMood(run, party.plan);
  const ctx = { roles: {}, venueId: packOf(run, party.plan).venue, extra: { date: whenWord(run, party.plan) } };
  const text = sayLine(run, eng.content.lines.owner[answer], ctx, cast.ownerId) ?? '';
  postMessage(run, dmThread(run, cast.ownerId).id, { from: cast.ownerId, text });
  // Wary comes with a condition: the night starts on thin ice (see startParty).
  party.approval = { answer, text, conditions: answer === 'wary' ? ['one_warning'] : [] };
  return answer;
}

function sendInvites(run, party) {
  const { state, eng } = run;
  const { plan } = party;
  const pack = packOf(run, plan);
  const venue = eng.index.venues[pack.venue];
  const headline = `${pack.title} at ${venue.name}, ${whenWord(run, plan)}`;
  const id = `plan:${party.id}`;
  const members = eng.cast.humanIds.filter((member) => member === state.playerId || plan.invited.includes(member));
  state.threads[id] = { id, name: `${pack.title} · ${whenWord(run, plan)}`, kind: 'plan', members, messages: [], unread: 0 };
  const plans = Object.keys(state.threads).filter((key) => state.threads[key].kind === 'plan');
  for (const old of plans.slice(0, Math.max(0, plans.length - LIMITS.planThreads))) delete state.threads[old];
  party.threadId = id;
  postMessage(run, id, { from: state.playerId, text: headline, system: true });
  if (plan.openness === 'posted') postFeed(run, { from: state.playerId, kind: 'post', caption: headline, tags: ['party'], venueId: venue.id }).seen = true;
}

// Whoever is due answers now. Called as the invites go out and at the end of every slot of the day.
function collectRsvps(run, party, everyone = false) {
  const { state } = run;
  const { invited } = party.plan;
  const share = ANSWERED_BY[Math.min(party.slots, ANSWERED_BY.length - 1)];
  const due = invited.filter((id) => !party.rsvps[id] && (everyone || hashFloat(state.seed, 'rsvp_when', party.id, id) < share));
  for (const id of due) rsvpArrives(run, party, id);
  if (!due.length || invited.some((id) => !party.rsvps[id])) return;
  const count = (answer) => invited.filter((id) => party.rsvps[id].answer === answer).length;
  emit(run, { type: 'toast', text: `Everyone has answered: ${count('yes')} yes, ${count('maybe')} maybe, ${count('no')} no.` });
}

function rsvpArrives(run, party, id) {
  const { state, eng } = run;
  const { plan } = party;
  const rsvp = rsvpOf(run, plan, id, bridgeComing(run, plan, party.rsvps));
  party.rsvps[id] = rsvp;
  emit(run, { type: 'rsvp', charId: id, answer: rsvp.answer, reason: rsvp.reason });
  if (!state.threads[party.threadId]) return;
  const lines = eng.content.lines.rsvp;
  const table = !rsvp.reason ? lines[rsvp.answer] : rsvp.answer === 'yes' ? lines.yesBecause[rsvp.reason] : lines.noBecause[rsvp.reason];
  const ctx = { roles: rsvp.about ? { a: rsvp.about } : {}, venueId: packOf(run, plan).venue, extra: { date: whenWord(run, plan) } };
  const text = sayLine(run, table, ctx, id, { context: { threadId: party.threadId } });
  if (text) postMessage(run, party.threadId, { from: id, text });
}

// engine.hooks.slot: one more slot of the day has gone by, and more answers are in.
export function partySlot(run) {
  const { party } = run.state;
  if (!party || party.status !== 'planned') return;
  party.slots += 1;
  collectRsvps(run, party);
}

// A plan whose date has gone by is dropped. Runs at the end of every call that can pass time.
export function dropStaleParty(run) {
  const { state } = run;
  const { party } = state;
  if (!party || dayOf(run, party.plan) >= state.clock.day) return;
  state.party = null;
  if (party.status !== 'planned') return; // a plan the owner refused just lapses
  emit(run, { type: 'toast', text: `${packOf(run, party.plan).title}: ${whenWord(run, party.plan)} came and went, and the plan with it.` });
}

// --- cancelling and starting ------------------------------------------------------------------------

function plannedParty(run) {
  const { party } = run.state;
  if (!party) throw new DirectorError('no_party', 'no party is planned');
  return party;
}

// party.cancel(state): it is off. Whoever had said yes is a little annoyed.
export function cancelParty(run) {
  const { state } = run;
  const party = plannedParty(run);
  const { title } = packOf(run, party.plan);
  for (const [id, rsvp] of Object.entries(party.rsvps)) {
    if (rsvp.answer !== 'yes') continue;
    changePair(run, state.playerId, id, { trust: -2 });
    if (['chill', 'happy', 'hyped'].includes(state.chars[id].mood)) changeChar(run, id, { mood: 'annoyed' });
  }
  if (state.threads[party.threadId]) postMessage(run, party.threadId, { from: state.playerId, text: `${title} is off`, system: true });
  state.party = null;
  logLine(run, 'party', `${title} cancelled`);
  emit(run, { type: 'toast', text: `${title} is cancelled.` });
}

// party.start(state): on the day, the planned night begins with whoever said yes, some of the maybes,
// plus-ones when they were welcome and crashers when it was posted. Refused if the owner said no.
export function startParty(run) {
  const { state, eng } = run;
  const party = plannedParty(run);
  const { plan } = party;
  if (party.status === 'refused') throw new DirectorError('party_refused', `${eng.cast.firstName(eng.cast.ownerId)} said no to this one`);
  if (state.scenario) throw new DirectorError('scenario_running', 'a night out is already running');
  const day = dayOf(run, plan);
  if (day !== state.clock.day) throw new DirectorError('bad_date', day > state.clock.day ? `the party is planned for ${plan.date}` : `${plan.date} has passed`);
  collectRsvps(run, party, true);
  const pack = packOf(run, plan);
  const present = guestList(run, party, pack);
  state.party = null;
  logLine(run, 'party', `${pack.title}: the party the player planned`);
  startScenario(run, plan.scenarioId, { present, playerHost: true });
  setTheScene(run, party);
}

function guestList(run, party, pack) {
  const { state, eng: { cast } } = run;
  const { plan, rsvps } = party;
  const coming = new Set([state.playerId]);
  for (const id of plan.invited) {
    const { answer } = rsvps[id];
    if (answer === 'yes' || (answer === 'maybe' && chance(state, 0.5))) coming.add(id);
  }
  if (plan.openness !== 'invite_only') {
    for (const id of [...coming]) {
      const guest = plusOne(run, party, id, coming);
      if (guest && chance(state, 0.3)) coming.add(guest);
    }
  }
  if (plan.openness === 'posted') for (const id of crashers(run, plan, coming)) coming.add(id);
  if (pack.cast?.pet && cast.petId) coming.add(cast.petId);
  return cast.ids.filter((id) => coming.has(id));
}

// Who a guest would bring: their partner, else their closest friend. Never someone who turned the invite down.
function plusOne(run, party, id, coming) {
  const { state, eng: { cast } } = run;
  if (id === state.playerId) return null;
  const free = (other) => Boolean(other) && cast.isHuman(other) && !coming.has(other) && party.rsvps[other]?.answer !== 'no';
  const partner = partnerOf(run, id);
  if (free(partner)) return partner;
  const friends = cast.humanIds.filter((other) => other !== id && free(other) && trustOf(run, id, other) >= 60);
  return sortedBy(friends, (other) => trustOf(run, id, other))[0] ?? null;
}

// Posted publicly: two to five of the most sociable people nobody invited.
function crashers(run, plan, coming) {
  const { state, eng: { cast } } = run;
  const uninvited = cast.humanIds.filter((id) => !coming.has(id) && !plan.invited.includes(id));
  const keen = sortedBy(uninvited, (id) => state.chars[id].traits.social).slice(0, 8);
  return shuffle(state, keen).slice(0, randInt(state, 2, 5));
}

// What the plan does to the night once it has started. Every choice is also a flag content can read.
function setTheScene(run, party) {
  const { state } = run;
  const sc = state.scenario;
  const { plan, approval } = party;
  const offer = (game) => {
    const mini = { game, with: [] };
    sc.minis.push(mini);
    emit(run, { type: 'mini', ...mini });
  };
  for (const extra of plan.extras) sc.flags[`extra_${extra}`] = true;
  if (plan.neighborsWarned) sc.flags.neighbors_warned = true; // halves every rise in houseHeat tonight (changeWorld)
  sc.flags[plan.openness] = true; // invite_only, plus_ones or posted: who may turn up tonight
  if (plan.openness === 'posted') changeWorld(run, 'houseHeat', 6);
  // Wary is on one condition (approval.conditions: one_warning): the first Event.KelseyHouseWarning
  // of the night shuts the party down once its scene has played (scenario.mjs).
  if (approval?.answer === 'wary') {
    sc.flags.owner_wary = true;
    changeWorld(run, 'houseHeat', 5);
  }
  if (plan.extras.includes('beer_pong')) offer('beer_pong');
  if (plan.extras.includes('dj')) offer('dj_booth');
  if (plan.extras.includes('pool')) {
    changeWorld(run, 'mess', 4);
    changeWorld(run, 'partyEnergy', 4);
  }
  if (plan.extras.includes('firepit')) {
    changeWorld(run, 'mess', 2);
    changeWorld(run, 'partyEnergy', 3);
  }
  if (plan.extras.includes('movie_room')) changeWorld(run, 'drama', -2);
  if (plan.supplies === 'host_covers') changeWorld(run, 'partyEnergy', 5);
  if (plan.supplies === 'byob') changeWorld(run, 'mess', 2);
  sc.energyPeak = Math.max(sc.energyPeak, state.world.partyEnergy);
}
