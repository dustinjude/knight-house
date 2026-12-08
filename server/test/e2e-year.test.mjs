// A school year on the real data, played the way a person would play it: every morning the view
// and tonight's offers, a night out whenever there is one, the phone during and after, the party
// planner every few weeks.
//
// After every call into the director: every output and everything the call added to the save is read
// (no brace, "undefined", "NaN" or gendered word), every number is in range, every pair obeys the
// romance guards, nobody is dating two people, the player's own attraction and romance only moved in
// a call where the player picked something, every message is from a member of its thread, every
// rumour is about and known by real people, and every ripple raised got a beat for its answer.
//
// The whole-save checks cost a few hundredths of a second each on a save this size: the save equals
// its JSON copy, view() and tonight() leave it alone and give a copy, and every value in it is plain.
// They run after every FULL_EVERY-th call, and from then on the year is played on the copy.
// One test plays the same weeks twice, the second time on a save that goes through JSON after every call.
//
// The default run is three residents and two seeds each. KH_SOAK=long plays every eligible resident
// with four seeds, runs the whole-save checks ten times as often, and in the twice-played test after
// every single call of a whole year. It takes many minutes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadAllSync } from '../content-loader.mjs';
import * as engine from '../director-core.mjs';

const LONG = process.env.KH_SOAK === 'long';
const FULL_EVERY = LONG ? 10 : 100;
const { cast, content } = loadAllSync();
const { DirectorError } = engine;

// Which ripple each answering beat answers.
const ANSWERS = new Map(content.packs.flatMap((pack) => (pack.beats ?? []).filter((beat) => beat.ripple).map((beat) => [beat.id, beat.ripple])));

// The calls in which the player picks something that can move a relationship (ground rule 3).
const PICKED = new Set(['choose', 'sendChat', 'postMoment']);
const ROMANCE = ['talking', 'dating', 'exes'];
const PARTY_STARTS = 5;

const GENDERED = new RegExp(`\\b(${engine.GENDERED_WORDS.join('|')})\\b`, 'i');
const BAD_TEXT = [[/[{}]/, 'a brace'], [/undefined/i, '"undefined"'], [/\bNaN\b/, '"NaN"'], [/\[object /, '"[object"'], [GENDERED, 'a gendered word']];
const badText = (text) => BAD_TEXT.find(([pattern]) => pattern.test(text))?.[1] ?? null;

// What the six saves saw between them, checked at the end of the file.
const seen = { outputs: new Set(), risks: new Set(), minis: new Set(), ripples: new Set(), rsvps: new Set(), gossip: new Set(), statuses: new Set(), ownerMoods: new Set(), reactions: new Set() };
const totals = { saves: 0, calls: 0, nights: 0, specials: 0, parties: 0, automatic: 0, fullChecks: 0 };

// Every value in `node` is plain JSON (no undefined, NaN, Infinity, function or class instance), and
// `onText` sees every string. `trail` is only turned into a path when something is wrong.
function walkPlain(node, onText, trail = []) {
  if (node === null || typeof node === 'boolean') return;
  if (typeof node === 'string') { onText(node, trail); return; }
  if (typeof node === 'number') { if (!Number.isFinite(node)) assert.fail(`${trail.join('.')} is ${node}`); return; }
  if (typeof node !== 'object') assert.fail(`${trail.join('.')} is ${typeof node}`);
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i += 1) { trail.push(i); walkPlain(node[i], onText, trail); trail.pop(); }
    return;
  }
  if (Object.getPrototypeOf(node) !== Object.prototype) assert.fail(`${trail.join('.')} is not a plain object`);
  for (const key in node) { trail.push(key); walkPlain(node[key], onText, trail); trail.pop(); }
}

const cleanText = (text, trail) => {
  const bad = badText(text);
  if (bad) assert.fail(`${trail.join('.')} has ${bad}: ${JSON.stringify(text)}`);
};

// Text kept in the save. The one place a template is stored on purpose is under a question's replies:
// their `then` lines and effects are rendered when the player answers (DIRECTOR.md, "Engine notes").
const storedText = (text, trail) => {
  const reply = trail.indexOf('replies');
  if (reply >= 0 && (trail.includes('then', reply) || trail.includes('effects', reply))) return;
  cleanText(text, trail);
};

// The lists checkStored() reads item by item; the whole-save check reads everything else.
const STORED = ['threads', 'memories', 'moments', 'log', 'feed', 'rumors'];

class Year {
  // swap: when the save is replaced by its JSON copy. 'sample' with every whole-save check, 'call' with a
  // whole-save check after every call, 'copy' after every call without the checks, 'never'.
  constructor({ playerId, seed, swap = 'sample', digest = false }) {
    this.issues = [];
    this.director = engine.createDirector({ cast, content, onIssue: (issue) => this.issues.push(issue) });
    this.people = this.director.engine.cast;
    this.playerId = playerId;
    this.state = this.director.newGame({ playerId, seed });
    this.r = engine.hash32('e2e', playerId, seed);
    this.swap = swap;
    this.checked = new WeakSet(); // stored messages, memories, feed items... already read
    this.commentsRead = new WeakMap();
    this.knowersRead = new WeakMap();
    this.feedSeen = new Set();
    this.refusals = {};
    this.waiting = []; // ripples raised and not answered yet
    this.calls = {};
    this.count = 0;
    this.digest = digest ? 0 : null; // a running hash of every output, to compare two runs
    this.stats = { nights: 0, specials: 0, partiesStarted: 0, partiesRefused: 0, partiesCancelled: 0, partiesLapsed: 0, plans: 0, automatic: 0, views: 0, fullChecks: 0 };
    this.lastDay = this.director.engine.index.calendar.end - this.director.engine.index.calendar.start;
    this.nextPlanDay = 3;
    const { people } = this;
    this.humans = new Set(people.humanIds);
    this.others = people.humanIds.filter((id) => id !== playerId);
    this.withPlayer = this.others.map((id) => engine.pairKey(playerId, id));
    this.baseline = this.others.map((id) => engine.baselinePair(this.director.engine, seed, playerId, id));
    this.pairFacts = new Map(); // what the cast says about a pair key, looked up once
    this.fullCheck();
    this.last = this.snapshot();
  }

  // --- the driver's own dice (never the save's) ------------------------------------------------------

  rand() { const [next, value] = engine.mulberry32(this.r); this.r = next; return value; }
  chance(p) { return this.rand() < p; }
  int(lo, hi) { return lo + Math.floor(this.rand() * (hi - lo + 1)); }
  pick(list) { return list[Math.floor(this.rand() * list.length)]; }
  sample(list, n) {
    const pool = list.slice();
    const out = [];
    while (out.length < n && pool.length) out.push(...pool.splice(Math.floor(this.rand() * pool.length), 1));
    return out;
  }

  // --- one call into the director, and everything that must hold after it -----------------------------

  call(kind, work) {
    const result = work(this.state);
    this.calls[kind] = (this.calls[kind] ?? 0) + 1;
    this.count += 1;
    const outputs = Array.isArray(result) ? result : [];
    this.checkOutputs(kind, outputs);
    const now = this.snapshot();
    this.checkStatusOutputs(this.last.partners, now.partners, outputs);
    this.checkPlayer(kind, this.last, now);
    this.last = now;
    this.checkNumbers();
    this.checkPairs();
    this.checkStored();
    if (this.issues.length) assert.fail(`${kind}: content could not be played as written: ${JSON.stringify(this.issues)}`);
    if (this.swap === 'call' || this.count % FULL_EVERY === 0) this.fullCheck();
    else if (this.swap === 'copy') this.state = JSON.parse(JSON.stringify(this.state));
    return result;
  }

  // The parts of the save nearly everything moves. Enough to see that a call did nothing.
  fingerprint() {
    const { rng, seq, clock, world, log, feed, memories, moments, scenario, party } = this.state;
    return [rng, seq, clock.day, clock.minutes, log.length, feed.length, memories.length, moments.length, scenario?.beatCount ?? -1, party?.status ?? '-', ...engine.WORLD_STATS.map((name) => world[name])].join('|');
  }

  // A call that must be refused, and must leave the save as it was: compared whole the first few times
  // each refusal is seen, by its fingerprint after that.
  refused(code, work) {
    const seenBefore = this.refusals[code] ?? 0;
    this.refusals[code] = seenBefore + 1;
    const whole = LONG || seenBefore < 3;
    const before = whole ? JSON.stringify(this.state) : this.fingerprint();
    assert.throws(() => work(this.state), (error) => error instanceof DirectorError && error.code === code, `expected ${code}`);
    assert.equal(whole ? JSON.stringify(this.state) : this.fingerprint(), before, `a call refused with ${code} changed the save`);
  }

  factsOf(key) {
    let facts = this.pairFacts.get(key);
    if (!facts) {
      const { people } = this;
      const [a, b] = key.split('|');
      assert.ok(people.has(a) && people.has(b) && a < b, `pair key ${key}`);
      facts = { a, b, pet: people.isPet(a) || people.isPet(b), couple: false, family: false, guarded: false };
      if (!facts.pet) Object.assign(facts, { couple: people.isProtectedPair(a, b), family: people.isFamily(a, b), guarded: people.isProtected(a) || people.isProtected(b) });
      this.pairFacts.set(key, facts);
    }
    return facts;
  }

  // Who is dating whom (it fails if anyone is dating two people), and where the player stands with everyone.
  snapshot() {
    const { state, withPlayer, baseline, playerId } = this;
    const partners = {};
    for (const key in state.pairs) {
      if (state.pairs[key].status !== 'dating') continue;
      const { a, b } = this.factsOf(key);
      if (partners[a] !== undefined || partners[b] !== undefined) assert.fail(`${key} are dating while ${partners[a] !== undefined ? `${a} is dating ${partners[a]}` : `${b} is dating ${partners[b]}`}`);
      partners[a] = b;
      partners[b] = a;
    }
    const status = new Array(withPlayer.length);
    const attr = new Array(withPlayer.length);
    for (let i = 0; i < withPlayer.length; i += 1) {
      const pair = state.pairs[withPlayer[i]] ?? baseline[i];
      status[i] = pair.status;
      attr[i] = pair.attr[playerId];
    }
    return { partners, status, attr };
  }

  checkOutputs(kind, outputs) {
    const { state } = this;
    let world = 0;
    const answers = new Map(); // beat id -> the tag it answered in this call
    for (let i = 0; i < outputs.length; i += 1) {
      const output = outputs[i];
      assert.ok(engine.OUTPUT_TYPES.includes(output.type), `${kind}: unknown output type "${output.type}"`);
      seen.outputs.add(output.type);
      walkPlain(output, cleanText, [kind, `out[${i}]`]);
      if (this.digest !== null) this.digest = engine.hash32(this.digest, JSON.stringify(output));
      if (output.type === 'world') { world += 1; assert.equal(i, outputs.length - 1, 'the world output comes last'); }
      if (output.type === 'chat') {
        const thread = state.threads[output.threadId];
        assert.ok(thread, `${kind}: a chat output for thread "${output.threadId}", which is not in the save`);
        assert.ok(thread.members.includes(output.message.from), `${kind}: ${output.message.from} posted in ${output.threadId} without being in it`);
      }
      if (output.type === 'ripple') { assert.ok(engine.RIPPLE_TAGS.includes(output.tag)); seen.ripples.add(output.tag); this.waiting.push(output.tag); }
      if (ANSWERS.has(output.beatId) && !answers.has(output.beatId)) {
        const tag = ANSWERS.get(output.beatId);
        answers.set(output.beatId, tag);
        if (this.waiting.includes(tag)) this.waiting.splice(this.waiting.indexOf(tag), 1);
      }
      if (output.type === 'rsvp') { assert.ok(engine.RSVP_ANSWERS.includes(output.answer)); seen.rsvps.add(output.answer); }
      if (output.type === 'status') seen.statuses.add(output.to);
      if (output.type === 'choice') assert.ok(output.choice.options.length >= 2 && output.choice.options.length <= 4, 'two to four options');
    }
    assert.ok(world <= 1, 'one world output per call at most');
    // Every ripple gets a beat for an answer: during a night each one by a later beat, and with no night
    // running in the same call, where one answer covers every ripple of its tag.
    if (!state.scenario) {
      const told = new Set(answers.values());
      assert.deepEqual(this.waiting.splice(0).filter((tag) => !told.has(tag)), [], `${kind}: a ripple went unanswered`);
    }
  }

  // Ground rule 4 at the moment it matters: nobody starts dating or talking while dating a third person,
  // and nobody's partner changes without a status output saying so.
  checkStatusOutputs(before, after, outputs) {
    const { people } = this;
    let partners = before;
    for (const output of outputs) {
      if (output.type !== 'status') continue;
      const { a, b, from, to } = output;
      if (partners === before) partners = { ...before };
      assert.ok(people.isHuman(a) && people.isHuman(b), `a status change with ${a} and ${b}`);
      assert.ok(!people.isFamily(a, b) || ['beef', 'none'].includes(to), `family ${a} and ${b} became ${to}`);
      if (to === 'talking' || to === 'dating') {
        for (const [id, other] of [[a, b], [b, a]]) assert.ok([undefined, other].includes(partners[id]), `${id} started ${to} with ${other} while dating ${partners[id]}`);
      }
      if (to === 'dating') { partners[a] = b; partners[b] = a; }
      if (from === 'dating') { delete partners[a]; delete partners[b]; }
    }
    assert.deepEqual(after, partners, 'every change of partner was announced by a status output');
  }

  // Ground rule 3: the player's own attraction, and whether the player is talking to, dating or the ex
  // of someone, only ever change inside a call where the player picked it. A crush or beef (and their
  // end) is the automatic half of the status machine: it may come at any time, but only on its numbers.
  checkPlayer(kind, was, now) {
    const { state, others, withPlayer, playerId } = this;
    const picked = PICKED.has(kind);
    for (let i = 0; i < others.length; i += 1) {
      if (now.attr[i] !== was.attr[i] && !picked) assert.fail(`${kind} moved the player's attraction to ${others[i]} (${was.attr[i]} to ${now.attr[i]})`);
      if (now.status[i] === was.status[i]) continue;
      const id = others[i];
      if (ROMANCE.includes(now.status[i]) || ROMANCE.includes(was.status[i])) {
        assert.ok(picked, `${kind} changed the player's status with ${id}: ${was.status[i]} to ${now.status[i]}`);
        continue;
      }
      const pair = state.pairs[withPlayer[i]];
      const attraction = Math.max(pair.attr[playerId], pair.attr[id]);
      if (now.status[i] === 'beef') assert.ok(pair.tension >= 70, `beef with ${id} at tension ${pair.tension}`);
      else if (was.status[i] === 'beef') assert.ok(pair.tension <= 35, `beef with ${id} ended at tension ${pair.tension}`);
      else if (now.status[i] === 'crush') assert.ok(attraction >= 60, `a crush with ${id} at attraction ${attraction}`);
      else assert.ok(attraction < 40, `the crush with ${id} ended at attraction ${attraction}`);
      if (!picked) this.stats.automatic += 1;
    }
  }

  checkNumbers() {
    const { state, people } = this;
    const stat = (value, what) => { if (!(Number.isFinite(value) && value >= 0 && value <= 100)) assert.fail(`${what} is ${value}`); };
    for (const name of engine.WORLD_STATS) stat(state.world[name], `world.${name}`);
    assert.equal(Object.keys(state.world).length, engine.WORLD_STATS.length);
    if (!state.scenario) assert.equal(state.world.partyEnergy, 0, 'partyEnergy is 0 when nothing is running');
    for (const id of people.ids) {
      const c = state.chars[id];
      stat(c.drunk, `${id}.drunk`);
      stat(c.energy, `${id}.energy`);
      for (const trait of engine.TRAITS) stat(c.traits[trait], `${id}.${trait}`);
      if (!engine.MOODS.includes(c.mood)) assert.fail(`${id}.mood is ${c.mood}`);
      if (!engine.TEXT_STYLES.includes(c.textStyle)) assert.fail(`${id}.textStyle is ${c.textStyle}`);
    }
    assert.equal(state.chars[people.petId].drunk, 0, 'the dog does not drink');
    assert.ok(Number.isInteger(state.rng) && Number.isInteger(state.seq));
    assert.ok(Number.isInteger(state.clock.day) && Number.isFinite(state.clock.minutes) && state.clock.minutes >= 0 && state.clock.minutes < 2880);
    const sc = state.scenario;
    if (sc) {
      assert.ok(sc.present.includes(state.playerId), 'the player is at the night they are playing');
      assert.ok(sc.present.every((id) => people.has(id)) && new Set(sc.present).size === sc.present.length);
      assert.ok(state.threads[sc.threadId], 'tonight has its thread');
    }
  }

  // Ground rule 4, on every stored pair.
  checkPairs() {
    const { pairs } = this.state;
    const stat = (value, key, what) => { if (!(Number.isFinite(value) && value >= 0 && value <= 100)) assert.fail(`${key}.${what} is ${value}`); };
    for (const key in pairs) {
      const pair = pairs[key];
      const { a, b, pet, couple, family, guarded } = this.factsOf(key);
      stat(pair.trust, key, 'trust');
      if (pet) {
        if (pair.status !== undefined || pair.attr !== undefined || pair.tension !== undefined) assert.fail(`${key}: a pair with the pet only has trust`);
        continue;
      }
      stat(pair.tension, key, 'tension');
      stat(pair.attr[a], key, 'attr');
      stat(pair.attr[b], key, 'attr');
      if (!engine.STATUSES.includes(pair.status)) assert.fail(`${key}.status is ${pair.status}`);
      if (couple) {
        if (pair.status !== 'dating' || pair.tension > 60) assert.fail(`the protected couple ${key} is ${pair.status} at tension ${pair.tension}`);
        continue;
      }
      if (!family && !guarded) continue;
      if (pair.status === 'crush' || ROMANCE.includes(pair.status) || pair.attr[a] !== 0 || pair.attr[b] !== 0) {
        assert.fail(`${key} is ${family ? 'family' : 'with half of a protected couple'}: ${pair.status}, attraction ${pair.attr[a]}/${pair.attr[b]}`);
      }
    }
    for (const [a, b] of this.people.couples) if (this.people.isProtectedPair(a, b)) assert.equal(pairs[engine.pairKey(a, b)]?.status, 'dating');
  }

  // Everything a call may have added to the save's text: read once, the first time it is seen. After the
  // save was swapped for its copy nothing has been seen, and all of it is read again.
  checkStored() {
    const { state, people, checked, humans } = this;
    const fresh = (list, read) => {
      for (let i = list.length - 1; i >= 0 && !checked.has(list[i]); i -= 1) { read(list[i], i); checked.add(list[i]); }
    };
    const real = (id) => humans.has(id);
    for (const threadId in state.threads) {
      const thread = state.threads[threadId];
      const { members } = thread;
      if (!checked.has(thread)) {
        assert.ok(thread.id === threadId && members.includes(state.playerId) && members.every(real), `${threadId}: members ${members}`);
        assert.equal(new Set(members).size, members.length);
        if (thread.kind === 'dm') assert.equal(members.length, 2);
        cleanText(thread.name, [threadId, 'name']);
        assert.ok(thread.messages.length <= engine.LIMITS.messages);
        checked.add(thread);
      }
      if (!(Number.isInteger(thread.unread) && thread.unread >= 0)) assert.fail(`${threadId}.unread is ${thread.unread}`);
      fresh(thread.messages, (message) => {
        if (!members.includes(message.from)) assert.fail(`${threadId}: a message from ${message.from}, who is not in the thread`);
        walkPlain(message, storedText, [threadId, message.id]);
        if (message.replies) assert.ok(message.replies.length >= 1 && message.from !== state.playerId);
      });
    }
    fresh(state.memories, (memory) => {
      walkPlain(memory, cleanText, ['memory', memory.id]);
      assert.ok(memory.who.every((id) => people.has(id)), `memory ${memory.id}: who ${memory.who}`);
    });
    fresh(state.moments, (moment) => walkPlain(moment, cleanText, ['moment', moment.id]));
    fresh(state.log, (line) => walkPlain(line, cleanText, ['log']));
    for (const item of state.feed) {
      if (!checked.has(item)) {
        walkPlain(item, cleanText, ['feed', item.id]);
        assert.ok(real(item.from) && item.with.every((id) => people.has(id)));
        checked.add(item);
      }
      const read = this.commentsRead.get(item) ?? 0;
      if (read === item.comments.length) continue;
      for (let i = read; i < item.comments.length; i += 1) {
        assert.ok(real(item.comments[i].from));
        cleanText(item.comments[i].text, ['feed', item.id, 'comments', i]);
      }
      this.commentsRead.set(item, item.comments.length);
      assert.ok(item.likes.every(real) && new Set(item.likes).size === item.likes.length, `feed ${item.id}: likes ${item.likes}`);
    }
    // Who knows a rumour only ever grows (an entry is written once), so a rumour is read again whenever
    // it has more knowers than the last time.
    assert.ok(state.rumors.length <= engine.LIMITS.rumors, `${state.rumors.length} rumours kept`);
    const today = state.clock.day;
    for (const rumor of state.rumors) {
      if (!checked.has(rumor)) {
        walkPlain(rumor, cleanText, ['rumor', rumor.id]);
        assert.ok(rumor.about.length > 0 && rumor.about.every(real), `rumour ${rumor.id}: about ${rumor.about}`);
        checked.add(rumor);
      }
      const { knownBy } = rumor;
      const knowers = Object.keys(knownBy).length;
      if (this.knowersRead.get(rumor) === knowers) continue;
      this.knowersRead.set(rumor, knowers);
      for (const id in knownBy) {
        const how = knownBy[id];
        if (!real(id)) assert.fail(`rumour ${rumor.id} is known by "${id}"`);
        if (how.from !== null && !real(how.from)) assert.fail(`rumour ${rumor.id} came from "${how.from}"`);
        if (!(Number.isInteger(how.day) && how.day <= today)) assert.fail(`rumour ${rumor.id} reached ${id} on day ${how.day}`);
      }
    }
    if (state.scenario?.choice) walkPlain(state.scenario.choice, cleanText, ['choice']);
    if (state.scenario) walkPlain(state.scenario.props, cleanText, ['props']);
    if (state.lastNight) walkPlain(state.lastNight.highlights, cleanText, ['lastNight']);
  }

  // The whole save. It equals its JSON copy; view() and tonight() on the copy leave the copy equal to the
  // save, give the same answer twice, and hand out something that can be scribbled on; every value is
  // plain and every string clean. Then play goes on from the copy.
  fullCheck() {
    const { director } = this;
    const copy = JSON.parse(JSON.stringify(this.state));
    const view = director.view(copy);
    const offers = director.tonight(copy);
    assert.deepStrictEqual(director.view(copy), view, 'view() twice gives the same view');
    this.checkView(copy, view, offers);
    view.world.houseHeat = -1;
    view.cast.length = 0;
    view.threads.forEach((thread) => thread.messages.push({ from: 'nobody' }));
    view.tonight.forEach((offer) => offer.going.push('nobody'));
    if (view.lastNight) view.lastNight.highlights.push('scribble');
    assert.deepStrictEqual(copy, this.state, 'the save equals its JSON copy, and reading the copy (or scribbling on what was read) did not change it');
    this.stats.fullChecks += 1;
    if (this.swap === 'never') { walkPlain(this.state, storedText, ['state']); return; }
    for (const key in copy) if (!STORED.includes(key)) walkPlain(copy[key], storedText, [key]);
    this.state = copy;
    this.checkStored();
  }

  // --- reading ----------------------------------------------------------------------------------------

  checkView(state, view, offers) {
    const { director, people } = this;
    assert.deepStrictEqual(view.tonight, offers);
    walkPlain(view, cleanText, ['view']);
    assert.deepEqual([view.player.id, view.cast.length, view.date.dayIndex], [state.playerId, people.ids.length, state.clock.day]);
    assert.deepEqual(view.world, state.world);
    assert.equal(view.scenario === null, state.scenario === null);
    for (const thread of view.threads) {
      assert.ok(thread.messages.length <= 60);
      for (const message of thread.messages) if (!thread.members.includes(message.from)) assert.fail(`view: ${message.from} in ${thread.id}`);
    }
    for (const couple of view.couples) assert.equal(state.pairs[engine.pairKey(couple.a, couple.b)].status, couple.status);
    for (const rumor of view.rumors) assert.ok(state.rumors.find((r) => r.id === rumor.id).knownBy[state.playerId]);
    for (const offer of offers) {
      assert.ok(director.engine.index.scenarios[offer.scenarioId] && offer.going.includes(state.playerId));
      assert.ok(offer.going.every((id) => people.has(id)));
    }
  }

  // view() and tonight(), the way a screen asks for them. That they leave the whole save alone is part of
  // fullCheck(); here the cheap half of it, every time.
  view() {
    const { state, director } = this;
    const before = this.fingerprint();
    const view = director.view(state);
    const offers = director.tonight(state);
    assert.equal(this.fingerprint(), before, 'view() and tonight() do not move the save');
    this.checkView(state, view, offers);
    this.stats.views += 1;
    return { view, offers };
  }

  // --- the phone --------------------------------------------------------------------------------------

  openQuestions() {
    const found = [];
    for (const thread of Object.values(this.state.threads)) {
      for (const message of thread.messages) if (message.replies && !message.answered) found.push({ threadId: thread.id, messageId: message.id });
    }
    return found;
  }

  answerQuestions(p) {
    for (const { threadId, messageId } of this.openQuestions()) {
      if (!this.chance(p)) continue;
      // Read again: an answer sent a moment ago may have closed this one, or pushed it out of its thread.
      const thread = this.state.threads[threadId];
      const message = thread?.messages.find((m) => m.id === messageId);
      if (!message?.replies || message.answered) continue;
      const reply = this.pick(message.replies);
      // A question about a rumour the save has dropped is closed by the engine, so every open one can be answered.
      if (message.gossip) assert.ok(this.state.rumors.some((rumor) => rumor.id === message.gossip.rumorId), `${messageId} asks about a rumour that is gone`);
      // Without a message id the newest open question offering that reply is the one answered.
      const newest = thread.messages.findLast((m) => m.replies && !m.answered && m.replies.some((r) => r.id === reply.id));
      const useId = newest !== message || this.chance(0.5);
      this.call('sendChat', (state) => this.director.sendChat(state, { threadId, replyId: reply.id, ...(useId ? { messageId } : {}) }));
      const after = this.state.threads[threadId]?.messages.find((m) => m.id === messageId);
      if (after) assert.equal(after.answered, reply.id, 'the question is marked with the answer it got');
      if (message.gossip) seen.gossip.add(reply.id);
    }
  }

  freeText() {
    const { state, people } = this;
    const lines = ['who is coming tonight?', 'that was amazing, best night ever', 'this sucks, i hate it here', "let's gooo shots", 'ok', 'the garage smells like a campfire', 'anyone awake'];
    const open = Object.keys(state.threads);
    const stranger = this.pick(people.humanIds.filter((id) => id !== state.playerId));
    const threadId = this.chance(0.25) ? `dm:${stranger}` : this.pick(open);
    const thread = state.threads[threadId];
    const count = thread ? thread.messages.length : 0;
    const out = this.call('sendChat', (s) => this.director.sendChat(s, { threadId, text: `  ${this.pick(lines)}  ` }));
    const chats = out.filter((output) => output.type === 'chat');
    assert.equal(chats[0].message.from, state.playerId);
    assert.equal(chats[0].message.text, chats[0].message.text.trim(), 'free text is trimmed');
    const answers = chats.length - 1;
    if (threadId.startsWith('dm:')) assert.equal(answers, 1, 'a DM is always answered once');
    else assert.ok(answers >= 0 && answers <= 2, 'a group answers with nobody, one or two');
    assert.equal(this.state.threads[threadId].messages.length, Math.min(engine.LIMITS.messages, count + chats.length));
  }

  feed() {
    const { state } = this;
    const quick = Object.keys(content.lines.feed.comments);
    for (const { id } of state.feed.slice(-12)) {
      if (this.feedSeen.has(id)) continue;
      this.feedSeen.add(id);
      if (this.chance(0.45)) {
        const liked = this.state.feed.find((item) => item.id === id).likes.includes(state.playerId);
        const out = this.call('feedLike', (s) => this.director.feedLike(s, id));
        assert.equal(out.filter((output) => output.type === 'feed_update').length, liked ? 0 : 1);
        assert.ok(this.state.feed.find((item) => item.id === id).likes.includes(state.playerId));
      }
      if (this.chance(0.3)) this.call('feedComment', (s) => this.director.feedComment(s, id, this.chance(0.7) ? { quickId: this.pick(quick) } : { text: 'ok this is the best one yet' }));
    }
    if (this.chance(0.3)) this.call('markRead', (s) => this.director.markRead(s, 'feed'));
  }

  moments(p) {
    for (const moment of this.state.moments.filter((m) => !m.posted)) {
      if (!this.chance(p)) continue;
      const here = this.state.scenario ? this.state.scenario.present.length : 0;
      this.call('postMoment', (s) => this.director.postMoment(s, moment.id, this.chance(0.5) ? { kind: 'post' } : undefined));
      seen.risks.add(moment.risk);
      assert.equal(this.state.moments.find((m) => m.id === moment.id).posted, true);
      if (this.state.scenario) assert.ok(this.state.scenario.present.length >= here);
      this.refused('already_posted', (s) => this.director.postMoment(s, moment.id));
    }
  }

  react() {
    const { state, people } = this;
    const types = Object.keys(content.reactions.events).filter((type) => !type.startsWith('_'));
    const type = this.pick(types);
    const around = (state.scenario ? state.scenario.present : people.residentIds).filter((id) => id !== state.playerId && people.isHuman(id));
    const event = { type, intensity: this.int(1, 3), ...(this.chance(0.6) && around.length ? { targetId: this.pick(around) } : {}) };
    const reaction = this.call('react', (s) => this.director.react(s, event));
    assert.deepEqual(Object.keys(reaction).sort(), ['bystanderId', 'bystanderReaction', 'campusRepDelta', 'dialogue', 'dramaDelta', 'houseHeatDelta', 'internalThought', 'loyaltyDelta', 'newMood', 'partyEnergyDelta', 'rippleEvent', 'speakerId', 'trustDelta']);
    walkPlain(reaction, cleanText, ['reaction', type]);
    assert.notEqual(reaction.speakerId, state.playerId, 'the player never answers their own event');
    if (reaction.rippleEvent) seen.ripples.add(reaction.rippleEvent);
    seen.reactions.add(type);
  }

  miniGames() {
    const sc = this.state.scenario;
    if (!sc?.minis.length) return;
    const mini = sc.minis[0];
    const others = sc.present.filter((id) => id !== this.state.playerId && this.people.isHuman(id));
    const offers = sc.minis.length;
    if (mini.game === 'beer_pong') {
      const [partnerId, ...opponentIds] = this.sample(others, 3);
      const won = this.chance(0.5);
      const event = { game: 'beer_pong', type: 'result', won, cupsLeft: this.int(0, 6), partnerId, opponentIds, highlights: { bounces: this.int(0, 3), ballsBack: this.int(0, 2), redemption: this.chance(0.2), streak: this.int(0, 4) } };
      this.call('miniGame', (s) => this.director.miniGame(s, event));
    } else {
      for (let i = this.int(2, 5); i > 0; i -= 1) this.call('miniGame', (s) => this.director.miniGame(s, { game: 'dj_booth', type: 'tick', energy: this.int(10, 100), noiseDb: this.int(70, 105) }));
      for (const kind of this.sample(['drop_hit', 'trainwreck', 'request_played', 'request_ignored', 'floor_cleared', 'peak'], this.int(1, 3))) {
        this.call('miniGame', (s) => this.director.miniGame(s, { game: 'dj_booth', type: 'moment', kind, ...(this.chance(0.5) && others.length ? { requesterId: this.pick(others) } : {}) }));
      }
      if (!this.state.scenario) return;
      this.call('miniGame', (s) => this.director.miniGame(s, { game: 'dj_booth', type: 'set_end', avgEnergy: this.int(10, 95), peakEnergy: this.int(50, 100), trainwrecks: this.int(0, 4) }));
    }
    seen.minis.add(mini.game);
    if (this.state.scenario) assert.equal(this.state.scenario.minis.length, offers - 1, 'a played mini-game uses up its offer');
  }

  // --- a night ----------------------------------------------------------------------------------------

  playNight(special) {
    const { director } = this;
    const startDay = this.state.clock.day;
    this.refused('scenario_running', (s) => director.passTime(s));
    this.refused('scenario_running', (s) => director.startScenario(s, this.state.scenario.id));
    for (let guard = 0; this.state.scenario; guard += 1) {
      assert.ok(guard < 500, 'a night that never ends');
      const sc = this.state.scenario;
      if (sc.choice) {
        if (this.chance(0.1)) {
          const again = this.fingerprint();
          const out = this.call('advance', (s) => director.advance(s));
          assert.deepEqual(out, [{ type: 'choice', choice: { beatId: sc.choice.beatId, prompt: sc.choice.prompt, options: sc.choice.options } }]);
          assert.equal(this.fingerprint(), again, 'advance waits for the choice');
        }
        this.call('choose', (s) => director.choose(s, this.pick(sc.choice.options).id));
      } else {
        const out = this.call('advance', (s) => director.advance(s));
        assert.ok(out.length > 0, 'advance always has something to show');
      }
      if (!this.state.scenario) break;
      if (this.chance(0.5)) this.miniGames();
      if (!this.state.scenario) break;
      this.answerQuestions(0.7);
      if (this.chance(0.12)) this.freeText();
      this.moments(0.5);
      if (this.chance(0.3)) this.feed();
      if (this.chance(0.2)) this.react();
      if (this.chance(0.08)) this.view();
    }
    const { lastNight, clock } = this.state;
    assert.ok(clock.day > startDay && clock.minutes === 600, 'the night ends on a later morning');
    assert.equal(lastNight.day, clock.day);
    this.refused('no_scenario', (s) => director.advance(s));
    this.refused('no_choice', (s) => director.choose(s, 'anything'));
    this.stats.nights += 1;
    if (special) this.stats.specials += 1;
  }

  // --- the party planner ------------------------------------------------------------------------------

  // preview, send, wait for the answers. The night itself starts from the day loop, on the plan's date.
  plan(daysAhead) {
    const { state, director, people } = this;
    const hosted = content.packs.filter((pack) => pack.hosted === true);
    const others = people.humanIds.filter((id) => id !== state.playerId);
    const iso = director.engine.index.calendar.start + state.clock.day + daysAhead;
    const plan = {
      scenarioId: this.pick(hosted).id,
      date: engine.isoOf(iso),
      invited: this.chance(0.2) ? others : this.sample(others, this.int(5, 24)),
      openness: this.pick(engine.PARTY_OPENNESS),
      extras: this.sample(engine.PARTY_EXTRAS, this.int(0, 5)),
      supplies: this.pick(engine.PARTY_SUPPLIES),
      neighborsWarned: this.chance(0.6),
    };
    const before = JSON.stringify(state);
    const forecast = director.party.preview(state, plan);
    assert.deepStrictEqual(director.party.preview(state, plan), forecast, 'the same plan gets the same forecast');
    assert.equal(JSON.stringify(state), before, 'a preview changes nothing');
    walkPlain(forecast, cleanText, ['forecast']);
    assert.deepEqual([...forecast.yes, ...forecast.maybe, ...forecast.no].sort(), [...plan.invited].sort(), 'every invitee is a yes, a maybe or a no');
    for (const key of ['vibe', 'dramaRisk', 'heatRisk']) assert.ok(forecast[key] >= 0 && forecast[key] <= 100);
    assert.ok(engine.OWNER_MOODS.includes(forecast.ownerMood));
    assert.ok(forecast.conflicts.length <= 10 && forecast.conflicts.every((conflict) => engine.CONFLICT_KINDS.includes(conflict.kind)));
    seen.ownerMoods.add(forecast.ownerMood);

    let outputs = this.call('party.send', (s) => director.party.send(s, plan));
    this.stats.plans += 1;
    if (this.state.party.status === 'refused') {
      assert.equal(forecast.ownerMood, 'no', 'only an owner who says no refuses');
      assert.equal(outputs.filter((output) => output.type === 'rsvp').length, 0, 'no invites go out');
      this.refused('party_refused', (s) => director.party.start(s));
      this.stats.partiesRefused += 1;
      return;
    }
    this.refused('party_exists', (s) => director.party.send(s, plan));
    // "passTime until RSVPs land": everyone has answered by the third slot.
    for (let slot = 0; slot < 3 && Object.keys(this.state.party.rsvps).length < plan.invited.length; slot += 1) {
      outputs = [...outputs, ...this.call('passTime', (s) => director.passTime(s))];
      assert.ok(this.state.party, 'the plan is still there while its date has not passed');
    }
    assert.deepEqual(Object.keys(this.state.party.rsvps).sort(), [...plan.invited].sort(), 'everyone answered within three slots');
    const answers = outputs.filter((output) => output.type === 'rsvp');
    assert.deepEqual(answers.map((output) => output.charId).sort(), [...plan.invited].sort(), 'one rsvp output each');
    const thread = this.state.threads[this.state.party.threadId];
    assert.deepEqual(thread.members.slice().sort(), [state.playerId, ...plan.invited].sort());
    const { party } = this.view().view;
    assert.deepEqual(party.forecast.yes.slice().sort(), plan.invited.filter((id) => this.state.party.rsvps[id].answer === 'yes').sort(), 'the forecast stands on the answers that are in');
  }

  startParty() {
    const { director } = this;
    const { plan, rsvps } = this.state.party;
    const yes = plan.invited.filter((id) => rsvps[id].answer === 'yes');
    const no = plan.invited.filter((id) => rsvps[id].answer === 'no');
    this.call('party.start', (s) => director.party.start(s));
    const sc = this.state.scenario;
    assert.ok(sc && sc.id === plan.scenarioId && sc.playerHost === true && this.state.party === null);
    assert.ok(yes.every((id) => sc.present.includes(id)), 'everyone who said yes is there');
    assert.ok(no.every((id) => !sc.present.includes(id)), 'nobody who said no is there');
    for (const extra of plan.extras) assert.ok(sc.flags[`extra_${extra}`]);
    this.refused('no_party', (s) => director.party.start(s));
    this.stats.partiesStarted += 1;
    this.playNight(false);
  }

  // --- the year ---------------------------------------------------------------------------------------

  // One morning to the next. Returns nothing: the clock in the save says where the year stands.
  day() {
    const { director } = this;
    const today = this.state.clock.day;
    assert.equal(this.state.clock.minutes, 600, 'every day starts at 10:00');
    let { view, offers } = this.view();
    this.answerQuestions(1);
    const afterReplies = director.tonight(this.state);
    for (const o of offers) {
      const match = afterReplies.find((n) => n.scenarioId === o.scenarioId);
      assert.deepEqual(match?.going, o.going, 'morning offers and their going list hold across DM replies');
    }
    offers = afterReplies;
    if (this.chance(0.4)) this.freeText();
    this.feed();
    this.moments(0.8);
    if (this.chance(0.25)) this.react();
    for (const thread of view.threads) if (thread.unread && this.chance(0.6)) this.call('markRead', (s) => director.markRead(s, thread.id));

    // The planner: a plan every few weeks until five nights have started from one, then now and then.
    const party = this.state.party;
    if (!party && today >= this.nextPlanDay && today < this.lastDay - 6) {
      const variant = this.stats.plans % 4; // tonight, later this week, cancelled, left to lapse
      this.plan(variant === 0 ? 0 : this.int(1, 4));
      this.nextPlanDay = today + (this.stats.partiesStarted < PARTY_STARTS ? this.int(6, 12) : this.int(20, 40));
      if (this.state.party?.status === 'planned' && variant === 2) {
        const out = this.call('party.cancel', (s) => director.party.cancel(s));
        assert.ok(out.some((output) => output.type === 'toast') && this.state.party === null);
        this.refused('no_party', (s) => director.party.cancel(s));
        this.stats.partiesCancelled += 1;
      }
    }
    if (this.state.clock.day !== today) return; // waiting for answers ran into the next morning
    const mine = this.state.party;
    const dueToday = mine?.status === 'planned' && engine.dayIndexOf(director.engine, mine.plan.date) === today;
    const lapse = dueToday && this.stats.plans % 4 === 0 && this.stats.partiesStarted >= PARTY_STARTS;
    if (dueToday && !lapse) return this.startParty();
    if (mine?.status === 'planned' && !dueToday) this.refused('bad_date', (s) => director.party.start(s));

    if (offers.length && (offers[0].special || !this.chance(0.15))) {
      for (let i = this.int(0, 2); i > 0 && this.state.clock.minutes < 1260; i -= 1) this.call('passTime', (s) => director.passTime(s));
      const now = director.tonight(this.state);
      assert.deepEqual(now.map((offer) => [offer.scenarioId, offer.going]), offers.map((offer) => [offer.scenarioId, offer.going]), 'the menu and who is going hold all day');
      const offer = offers[0].special ? offers[0] : this.pick(offers);
      this.call('startScenario', (s) => director.startScenario(s, offer.scenarioId));
      assert.deepEqual(this.state.scenario.present, offer.going, 'whoever tonight() said was going is there');
      return this.playNight(offer.special);
    }
    // A quiet day: straight to tomorrow, or slot by slot with the phone in between.
    if (this.chance(0.5)) {
      const out = this.call('nextDay', (s) => director.nextDay(s));
      if (lapse) { assert.ok(out.some((output) => output.type === 'toast') && this.state.party === null, 'a plan whose date has gone is dropped with a toast'); this.stats.partiesLapsed += 1; }
    } else {
      while (this.state.clock.day === today) {
        this.call('passTime', (s) => director.passTime(s));
        if (this.chance(0.5)) this.answerQuestions(0.8);
        if (this.chance(0.2)) this.freeText();
        if (this.chance(0.3)) this.feed();
      }
      if (lapse) { assert.equal(this.state.party, null); this.stats.partiesLapsed += 1; }
    }
    return undefined;
  }

  play(days = this.lastDay + 1) {
    while (this.state.clock.day < days) this.day();
    this.fullCheck();
    return this;
  }
}

// --- who plays ----------------------------------------------------------------------------------------

function players() {
  const people = engine.buildCast(cast);
  const eligible = people.eligiblePlayerIds();
  assert.ok(eligible.every((id) => people.isResident(id)));
  if (LONG) return eligible;
  // The owner, the first resident who is not half of a couple, and the last one.
  const single = eligible.filter((id) => !people.isProtected(id));
  return [...new Set([people.ownerId, single[0], single.at(-1)].filter((id) => eligible.includes(id)))];
}

const SEEDS = LONG ? [11, 23, 37, 59] : [11, 23];

for (const playerId of players()) {
  for (const seed of SEEDS) {
    test(`a school year as ${playerId}, seed ${seed}`, (t) => {
      const year = new Year({ playerId, seed }).play();
      const { stats, state } = year;
      assert.ok(state.clock.day > year.lastDay, 'the calendar was walked to its end');
      assert.equal(state.scenario, null);
      assert.ok(stats.nights >= 60, `${stats.nights} nights out`);
      assert.ok(stats.specials >= 1, `${stats.specials} dated specials`); // a planned party can take the date
      assert.ok(stats.partiesStarted >= PARTY_STARTS, `the planner started ${stats.partiesStarted} parties (${stats.plans} plans, ${stats.partiesRefused} refused)`);
      for (const kind of ['advance', 'choose', 'startScenario', 'passTime', 'nextDay', 'sendChat', 'markRead', 'feedLike', 'feedComment', 'postMoment', 'react', 'miniGame', 'party.send', 'party.start']) {
        assert.ok(year.calls[kind] > 0, `${kind} was never called`);
      }
      assert.ok(state.memories.length > 50 && state.log.length === engine.LIMITS.log);
      totals.saves += 1;
      totals.calls += year.count;
      totals.nights += stats.nights;
      totals.specials += stats.specials;
      totals.parties += stats.partiesStarted;
      totals.automatic += stats.automatic;
      totals.fullChecks += stats.fullChecks;
      t.diagnostic(`${playerId}/${seed}: ${year.count} calls, ${stats.nights} nights (${stats.specials} dated specials), ${stats.plans} plans sent, ${stats.partiesStarted} started, ${stats.partiesRefused} refused, ${stats.partiesCancelled} cancelled, ${stats.partiesLapsed} lapsed, ${stats.fullChecks} whole-save checks, ${stats.automatic} automatic crush/beef changes for the player`);
    });
  }
}

// Long: the whole year, with every whole-save check after every call on the copied side.
test(`a save sent through JSON after every call plays the same ${LONG ? 'year' : 'four weeks'}`, (t) => {
  const [playerId] = players().slice(-1);
  const days = LONG ? undefined : 28;
  const plain = new Year({ playerId, seed: 5, swap: 'never', digest: true }).play(days);
  const copied = new Year({ playerId, seed: 5, swap: LONG ? 'call' : 'copy', digest: true }).play(days);
  assert.ok(plain.count > 500 && plain.stats.nights >= 8, `${plain.count} calls, ${plain.stats.nights} nights`);
  assert.equal(copied.digest, plain.digest, 'the same outputs, in the same order');
  assert.equal(JSON.stringify(copied.state), JSON.stringify(plain.state));
  assert.deepEqual(copied.calls, plain.calls);
  t.diagnostic(`${playerId}/5: ${plain.count} calls each way, ${plain.stats.nights} nights`);
});

test('between them the saves saw every kind of output, every risk, both mini-games and the planner', (t) => {
  t.diagnostic(`${totals.saves} saves, ${totals.calls} calls, ${totals.nights} nights (${totals.specials} dated specials), ${totals.parties} planned parties started, ${totals.fullChecks} whole-save checks, ${totals.automatic} automatic crush/beef changes for a player, ${seen.reactions.size} reaction types, ripples: ${[...seen.ripples].sort().join(' ')}`);
  assert.ok(totals.saves >= 6, 'at least three residents and two seeds each');
  assert.deepEqual([...seen.outputs].sort(), [...engine.OUTPUT_TYPES].sort(), 'every output type');
  assert.deepEqual([...seen.risks].sort(), [...engine.MOMENT_RISKS].sort(), 'a moment of each risk was posted');
  assert.deepEqual([...seen.minis].sort(), [...engine.MINI_GAMES].sort(), 'both mini-games were played');
  assert.deepEqual([...seen.rsvps].sort(), [...engine.RSVP_ANSWERS].sort(), 'invitees said yes, maybe and no');
  assert.deepEqual([...seen.gossip].sort(), Object.keys(engine.GOSSIP_REPLIES).sort(), 'every answer to a gossip DM');
  // Beef takes a grudge that outlives the week (tension 70): the packs have to be able to get a pair there.
  for (const status of engine.STATUSES) assert.ok(seen.statuses.has(status), `no pair ever became "${status}"`);
  assert.ok(seen.ripples.size >= 4, `ripples seen: ${[...seen.ripples].join(', ')}`);
  assert.ok(seen.reactions.size >= 20, `${seen.reactions.size} reaction types`);
  assert.ok(totals.parties >= totals.saves * PARTY_STARTS);
  assert.ok(totals.specials >= totals.saves * 3, `${totals.specials} dated specials over ${totals.saves} saves`);
});
