import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as core from '../director-core.mjs';
import { createDirector, validateContent, DirectorError, RIPPLE_TAGS, TONES, MOODS } from '../director-core.mjs';
import { makeDirector, soloDirector, fixtureCast, fixtureContent } from './fixtures.mjs';

const director = makeDirector();

test('the documented imports exist', () => {
  assert.equal(typeof createDirector, 'function');
  assert.equal(typeof validateContent, 'function');
  assert.equal(RIPPLE_TAGS.length, 5);
  assert.deepEqual(TONES, ['loyal', 'honest', 'chill', 'chaotic', 'petty', 'flirty', 'responsible', 'deflect', 'hype', 'kind']);
  assert.deepEqual(MOODS, ['chill', 'happy', 'hyped', 'flirty', 'proud', 'amused', 'anxious', 'annoyed', 'salty', 'sad', 'wasted', 'tired']);
});

test('a director has every documented call', () => {
  assert.deepEqual(Object.keys(director), [
    'engine', 'newGame', 'view', 'tonight', 'startScenario', 'advance', 'choose', 'endScenario', 'passTime', 'nextDay', 'jumpTo',
    'sendChat', 'markRead', 'feedLike', 'feedComment', 'postMoment', 'postSnap', 'react', 'miniGame', 'party',
  ]);
  assert.deepEqual(Object.keys(director.party), ['preview', 'send', 'cancel', 'start']);
  for (const [name, value] of Object.entries(director)) if (!['engine', 'party'].includes(name)) assert.equal(typeof value, 'function', name);
});

test('the phone and planner surface is built: every call answers, or refuses with a code of its own', () => {
  const state = director.newGame({ playerId: 'remy', seed: 1 });
  const calls = {
    view: () => director.view(state),
    sendChat: () => director.sendChat(state, { threadId: 'house', text: 'hi' }),
    markRead: () => director.markRead(state, 'house'),
    feedLike: () => director.feedLike(state, 'f1'),
    feedComment: () => director.feedComment(state, 'f1', { quickId: 'hype' }),
    postMoment: () => director.postMoment(state, 'mo1', { kind: 'story' }),
    postSnap: () => director.postSnap(state, { kind: 'post', caption: 'hi', photo: 'data:image/jpeg;base64,AA==' }),
    react: () => director.react(state, { type: 'spilled_drink' }),
    miniGame: () => director.miniGame(state, { game: 'beer_pong', type: 'result', won: true }),
    'party.preview': () => director.party.preview(state, {}),
    'party.send': () => director.party.send(state, {}),
    'party.cancel': () => director.party.cancel(state),
    'party.start': () => director.party.start(state),
  };
  for (const [name, call] of Object.entries(calls)) {
    try {
      assert.notEqual(call(), undefined, name);
    } catch (error) {
      assert.ok(error instanceof DirectorError && error.code !== 'not_implemented', `${name}: ${error.message}`);
    }
  }
});

test('the state those calls need already exists in a new save', () => {
  const state = director.newGame({ playerId: 'remy', seed: 1 });
  assert.deepEqual(Object.keys(state.threads), ['house', 'crew']);
  assert.deepEqual([state.feed, state.moments, state.party, state.playerTones, state.offers], [[], [], null, {}, []]);
});

test('every call checks that it was handed a save', () => {
  const bad = (error) => error instanceof DirectorError && error.code === 'bad_state';
  for (const state of [undefined, null, {}, { version: 2 }, 'save']) {
    assert.throws(() => director.advance(state), bad);
    assert.throws(() => director.tonight(state), bad);
    assert.throws(() => director.passTime(state), bad);
  }
});

test('createDirector: options, and what the engine keeps', () => {
  const seen = [];
  const d = createDirector({ cast: fixtureCast(), content: fixtureContent(), rewrite: (kind, text) => text, onIssue: (issue) => seen.push(issue) });
  assert.deepEqual(Object.keys(d.engine), ['cast', 'content', 'index', 'rewrite', 'onIssue', 'hooks', 'dayCache', 'warnings']);
  assert.deepEqual(Object.keys(d.engine.hooks), ['slot'], 'the planner listens for the end of each slot');
  assert.throws(() => createDirector(), (error) => error.code === 'invalid_content');
  assert.throws(() => createDirector({ cast: fixtureCast() }), (error) => error.code === 'invalid_content');
});

test('content and cast are never changed by the engine', () => {
  const cast = fixtureCast();
  const content = fixtureContent();
  const before = JSON.stringify({ cast, content });
  const d = createDirector({ cast, content });
  const state = d.newGame({ playerId: 'remy', seed: 12 });
  for (let night = 0; night < 3; night++) {
    d.startScenario(state, d.tonight(state)[0].scenarioId);
    for (let guard = 0; guard < 500 && state.scenario; guard++) {
      if (state.scenario.choice) d.choose(state, state.scenario.choice.options[0].id);
      else d.advance(state);
    }
    d.nextDay(state);
  }
  assert.equal(JSON.stringify({ cast, content }), before);
});

// The writer seam lets a host post-process outputs before it sends them. Editing an output in place
// must not reach the save (or the content every save shares), so outputs share no object with either,
// and the save shares none with the content.
test('outputs share no object with the save or the content, and the save shares none with the content', () => {
  const objects = (root, into = new Set()) => {
    if (!root || typeof root !== 'object' || into.has(root)) return into;
    into.add(root);
    for (const value of Object.values(root)) objects(value, into);
    return into;
  };
  const shared = (a, b) => [...objects(a)].filter((node) => b.has(node));
  const d = soloDirector([
    {
      id: 't_alias_ask', weight: 50, max: 2,
      roles: { p: { who: 'player' }, a: {} },
      narration: ['{a} waves you over to the {spot}.'],
      choice: {
        prompt: '{a} needs a partner for the next game.',
        options: [
          { id: 'play', label: 'Play with {a}', tone: 'hype',
            effects: [{ op: 'mini', game: 'beer_pong', with: ['a'] }, { op: 'moment', caption: '{player} and {a} at the table', about: ['p', 'a'], risk: 'hype' }] },
          { id: 'watch', label: 'Watch', tone: 'chill' },
        ],
      },
    },
    {
      id: 't_alias_text', weight: 50, max: 3,
      roles: { a: {} },
      chat: [{
        thread: 'event', from: 'a', text: 'who has next',
        replies: [{ id: 'me', label: 'me', tone: 'hype', effects: [{ op: 'pair', a: 'player', b: 'a', trust: 1 }], then: [{ thread: 'event', from: 'a', text: 'bet' }] }],
      }],
      feed: [{ from: 'a', kind: 'post', caption: 'table is open', tags: ['pong'], with: ['a'] }],
      effects: [{ op: 'rumor', text: '{a} has not lost a game all night', about: ['a'], valence: 0.5, juicy: 1 }],
    },
  ]);
  const content = objects(d.engine.content);
  const state = d.newGame({ playerId: 'remy', seed: 5 });
  const seen = new Set();
  const check = (name, outputs) => {
    const save = objects(state);
    for (const output of outputs) {
      seen.add(output.type);
      assert.equal(shared(output, save).length, 0, `${name}: a ${output.type} output shares an object with the save`);
      assert.equal(shared(output, content).length, 0, `${name}: a ${output.type} output shares an object with the content`);
    }
    assert.equal(shared(state, content).length, 0, `${name}: the save shares an object with the content`);
    // Scribbling over every output leaves the save exactly as it was.
    const before = JSON.stringify(state);
    const scribble = (node) => {
      if (!node || typeof node !== 'object') return;
      for (const [key, value] of Object.entries(node)) {
        if (typeof value === 'string' && key !== 'type') node[key] = `${value} ~`;
        else if (Array.isArray(value)) { value.push('~'); value.forEach(scribble); }
        else scribble(value);
      }
    };
    outputs.forEach(scribble);
    assert.equal(JSON.stringify(state), before, `${name}: editing its outputs changed the save`);
  };
  for (let night = 0; night < 4; night++) {
    check('startScenario', d.startScenario(state, 'test_night'));
    for (let guard = 0; guard < 500 && state.scenario; guard++) {
      if (state.scenario.choice) {
        check('advance (pending choice)', d.advance(state));
        check('choose', d.choose(state, state.scenario.choice.options[0].id));
      } else check('advance', d.advance(state));
    }
    const question = Object.values(state.threads).flatMap((t) => t.messages.map((m) => [t.id, m])).find(([, m]) => m.replies && !m.answered);
    if (question) check('sendChat', d.sendChat(state, { threadId: question[0], messageId: question[1].id, replyId: question[1].replies[0].id }));
    const item = state.feed.find((f) => f.from !== state.playerId);
    if (item) check('feedComment', d.feedComment(state, item.id, { quickId: 'hype' }));
    check('nextDay', d.nextDay(state));
  }
  for (const type of ['chat', 'choice', 'feed', 'feed_update', 'mini', 'moment', 'narration', 'scenario', 'world']) {
    assert.ok(seen.has(type), `the run produced a ${type} output`);
  }
});

const HELPERS = [
  // runs
  'beginRun', 'finishRun', 'emit', 'nextId', 'stamp', 'logLine', 'reportIssue', 'recapOf', 'worldDeltas',
  // randomness and numbers
  'hash32', 'hashFloat', 'hashInt', 'hashPick', 'mulberry32', 'rand', 'randInt', 'chance', 'pickOne', 'weightedIndex', 'shuffle',
  'clamp', 'clamp100', 'clampAbs', 'sortedBy',
  // cast and calendar
  'buildCast', 'pairKey', 'dayInfo', 'dayIndexOf', 'dateInfo', 'dateWord', 'timeLabel', 'slotOf', 'todayTags', 'epochDay', 'isoOf',
  // relationships
  'baselinePair', 'readPair', 'touchPair', 'trustOf', 'tensionOf', 'attractionOf', 'statusOf', 'disposition', 'partnerOf', 'isTalking',
  'canRomance', 'changePair', 'setStatus', 'sweepPair', 'sweepAll', 'addMemory', 'bumpDrama', 'dailyDrift', 'pairNames',
  // who is where
  'presentSet', 'humansPresent', 'petPresent', 'venueOf', 'atHouse', 'hostId', 'structural', 'resolveRef', 'resolveRefs', 'playerIs', 'propOf',
  // text
  'renderText', 'renderLine', 'renderChat', 'styleChat', 'finishLine', 'pickLine', 'scrub',
  // the phone
  'dmThread', 'openEventThread', 'routeThread', 'postMessage', 'publicMessage', 'publicOption', 'saveContext', 'postChats', 'systemLine',
  'postFeeds', 'postFeed', 'addMoment', 'bumpTone',
  // effects, gossip, ripples
  'applyEffects', 'applyProps', 'applyRest', 'applyReply', 'changeWorld', 'changeChar', 'leaveScenario', 'arriveAtScenario', 'offerScenario', 'setProp',
  'addRumor', 'gossipRound', 'tellChance', 'hearRumor', 'applyGossipReply', 'raiseRipple', 'raiseOnce',
  // beats and nights
  'castRoles', 'inPool', 'matchesWhere', 'recallMemory', 'whenHolds', 'slotsOk', 'weightOf', 'prepare', 'drawFrom', 'narrate', 'playBeat',
  'playFixed', 'playBeatById', 'playAmbient', 'publicChoice', 'answerPendingRipples',
  'attendance', 'tonight', 'pendingOffers', 'startScenario', 'advance', 'choose', 'endScenario', 'toMorning', 'passTime', 'nextDay', 'jumpTo',
];
const VOCABULARIES = [
  'TRAITS', 'TEXT_STYLES', 'MOODS', 'STATUSES', 'SETTABLE_STATUSES', 'TONES', 'WORLD_STATS', 'TAGS', 'RIPPLE', 'RIPPLE_TAGS', 'VENUE_KINDS',
  'SCENARIO_KINDS', 'PACK_KINDS', 'DRINKING_KINDS', 'CAST_BASES', 'WEEKDAYS', 'SLOT_NAMES', 'SLOT_MINUTES', 'EFFECT_OPS', 'MOMENT_RISKS',
  'MINI_GAMES', 'FEED_KINDS', 'WHO_VALUES', 'WHERE_KEYS', 'WHEN_KEYS', 'OFFER_WHEN_KEYS', 'PLAYER_KEYS', 'GENDERED_WORDS', 'GOSSIP_REPLIES',
  'REACTION_TARGETS', 'DISPOSITIONS', 'REACTION_DELTAS', 'LIMITS', 'START_WORLD',
];

test('the helpers the phone, planner, react and mini-game layers build on are exported', () => {
  for (const name of HELPERS) assert.equal(typeof core[name], 'function', name);
  for (const name of VOCABULARIES) assert.equal(typeof core[name], 'object', name);
  assert.equal(typeof core.DirectorError, 'function');
});

test('the vocabularies match the contract', () => {
  assert.deepEqual(core.TRAITS, ['reckless', 'loyalty', 'social', 'petty', 'romantic', 'chill', 'chatty']);
  assert.deepEqual(core.TEXT_STYLES, ['lower', 'proper', 'caps', 'emoji', 'dry', 'stretch']);
  assert.deepEqual(core.STATUSES, ['none', 'crush', 'talking', 'dating', 'exes', 'beef']);
  assert.deepEqual(core.WORLD_STATS, ['houseHeat', 'partyEnergy', 'campusRep', 'mess', 'drama']);
  assert.deepEqual(core.EFFECT_OPS, ['pair', 'status', 'char', 'world', 'memory', 'rumor', 'flag', 'ripple', 'leave', 'arrive', 'moment', 'mini', 'queue', 'offer', 'prop', 'end']);
  assert.deepEqual(core.PLAYER_KEYS, ['owner', 'host', 'bridge', 'resident', 'single', 'talking', 'dating', 'seeing', 'protected']);
  assert.deepEqual(core.SLOT_MINUTES, { morning: 600, afternoon: 840, evening: 1080, night: 1260 });
  assert.equal(core.TAGS.length, 25);
  assert.deepEqual(core.GENDERED_WORDS, [
    'he', 'she', 'him', 'her', 'his', 'hers', 'himself', 'herself', 'boyfriend', 'girlfriend',
    'boyfriends', 'girlfriends', 'bf', 'gf', 'hes', 'shes', 'wingman', 'wingwoman',
  ]);
  assert.equal(core.LIMITS.planThreads, 3, 'the save keeps the three newest plan threads');
  assert.equal(core.WASTED_AT, 85);
});

// The core has to load in a browser: no node: imports, no clock, no Math.random anywhere in it.
test('the core is a pure ES module', () => {
  const server = fileURLToPath(new URL('..', import.meta.url));
  const files = ['director-core.mjs', ...readdirSync(`${server}director`).filter((name) => name.endsWith('.mjs')).map((name) => `director/${name}`)];
  assert.ok(files.length > 15);
  for (const file of files) {
    const source = readFileSync(`${server}${file}`, 'utf8');
    assert.ok(!/from\s+['"]node:/.test(source) && !/require\(/.test(source), `${file} imports from node`);
    assert.ok(!/Date\.now|new Date\(\)|performance\.now/.test(source), `${file} reads a clock`);
    assert.ok(!/Math\.random/.test(source), `${file} uses Math.random`);
    assert.ok(!/\bprocess\.|\bfetch\(|XMLHttpRequest|WebSocket/.test(source), `${file} reaches outside`);
    for (const [, target] of source.matchAll(/from\s+'([^']+)'/g)) assert.ok(target.startsWith('./'), `${file} imports ${target}`);
  }
});
