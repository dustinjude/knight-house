import test from 'node:test';
import assert from 'node:assert/strict';
import { castRoles, canKeep, touchPair, setStatus, recallMemory, addMemory } from '../director-core.mjs';
import { makeDirector, inRun, HUMANS, RESIDENTS } from './fixtures.mjs';

const open = makeDirector({ edit: (content, cast) => { cast.playerSelection.eligible = 'all_humans'; } });
const AT_PARTY = ['olive', 'biscuit', 'pax', 'remy', 'juno', 'theo', 'dex', 'milo', 'sam_home', 'wren', 'sam_dex'];
const NOT_THERE = ['nico', 'ivy', 'lark', 'kit'];

function night(playerId = 'remy', present = AT_PARTY, seed = 13) {
  const state = open.newGame({ playerId, seed });
  open.startScenario(state, 'house_party', { present });
  return state;
}
const homeDay = (playerId = 'remy', seed = 13) => open.newGame({ playerId, seed });

// Casts `roles` many times and returns, per slot, the sorted set of people who were picked.
function castMany(state, roles, times = 150) {
  const seen = {};
  let failures = 0;
  inRun(open, state, (run) => {
    for (let i = 0; i < times; i++) {
      const cast = castRoles(run, { roles });
      if (!cast) failures += 1;
      else for (const [slot, id] of Object.entries(cast)) (seen[slot] ??= new Set()).add(id);
    }
  });
  return { failures, ...Object.fromEntries(Object.entries(seen).map(([slot, ids]) => [slot, [...ids].sort()])) };
}
const sorted = (ids) => [...ids].sort();
const setPair = (state, a, b, values) => inRun(open, state, (run) => Object.assign(touchPair(run, a, b), values));

test('who: present is the humans at the scenario, never the player, never the pet', () => {
  const state = night('remy');
  assert.deepEqual(castMany(state, { a: {} }).a, sorted(AT_PARTY.filter((id) => id !== 'remy' && id !== 'biscuit')));
  assert.deepEqual(castMany(state, { a: { who: 'present' } }).a, sorted(AT_PARTY.filter((id) => id !== 'remy' && id !== 'biscuit')));
});

test('who: player is the player and nobody else', () => {
  assert.deepEqual(castMany(night('juno'), { p: { who: 'player' } }).p, ['juno']);
});

test('who: absent is the humans who are not there', () => {
  assert.deepEqual(castMany(night('remy'), { a: { who: 'absent' } }).a, sorted(NOT_THERE));
});

test('who: anyone is every human but the player, there or not', () => {
  assert.deepEqual(castMany(night('remy'), { a: { who: 'anyone' } }, 400).a, sorted(HUMANS.filter((id) => id !== 'remy')));
});

test('who: resident is the residents who are there, not the player', () => {
  assert.deepEqual(castMany(night('remy'), { a: { who: 'resident' } }).a, sorted(RESIDENTS.filter((id) => id !== 'remy')));
  const few = night('remy', ['remy', 'juno', 'dex']);
  assert.deepEqual(castMany(few, { a: { who: 'resident' } }).a, ['juno']);
});

test('who: host is the owner, or the owner\'s partner when the player is the owner', () => {
  assert.deepEqual(castMany(night('remy'), { h: { who: 'host' } }).h, ['olive']);
  assert.deepEqual(castMany(night('olive'), { h: { who: 'host' } }).h, ['pax']);
});

test('who: owner and bridge cannot be cast when they are the player', () => {
  assert.deepEqual(castMany(night('remy'), { o: { who: 'owner' }, b: { who: 'bridge' } }), { failures: 0, o: ['olive'], b: ['dex'] });
  assert.equal(castMany(night('olive'), { o: { who: 'owner' } }, 5).failures, 5);
  assert.equal(castMany(night('dex'), { b: { who: 'bridge' } }, 5).failures, 5);
});

test('who: pet is the pet, only when it is there', () => {
  assert.deepEqual(castMany(night('remy'), { d: { who: 'pet' } }).d, ['biscuit']);
  assert.equal(castMany(night('remy', ['remy', 'juno']), { d: { who: 'pet' } }, 5).failures, 5);
});

test('who: group:<id> is the members of that group who are there', () => {
  const state = night('remy');
  assert.deepEqual(castMany(state, { a: { who: 'group:dex_crew' } }).a, ['sam_dex', 'wren']);
  assert.deepEqual(castMany(state, { a: { who: 'group:home_crew' } }).a, sorted(['olive', 'pax', 'juno', 'theo', 'dex', 'milo', 'sam_home']));
});

test('who: namesake is the people there who share a first name', () => {
  assert.deepEqual(castMany(night('remy'), { a: { who: 'namesake' } }).a, ['sam_dex', 'sam_home']);
  assert.equal(castMany(night('remy', ['remy', 'juno', 'ivy']), { a: { who: 'namesake' } }, 5).failures, 5);
});

test('outside a night everyone is around, and nobody is absent', () => {
  const state = homeDay('remy');
  assert.deepEqual(castMany(state, { a: {} }, 400).a, sorted(HUMANS.filter((id) => id !== 'remy')));
  assert.deepEqual(castMany(state, { d: { who: 'pet' } }, 5).d, ['biscuit']);
  assert.equal(castMany(state, { a: { who: 'absent' } }, 5).failures, 5);
});

test('all roles in a beat are different people', () => {
  const state = night('remy', ['remy', 'juno', 'ivy', 'kit']);
  inRun(open, state, (run) => {
    for (let i = 0; i < 50; i++) {
      const cast = castRoles(run, { roles: { a: {}, b: {}, c: {} } });
      assert.equal(new Set(Object.values(cast)).size, 3);
    }
  });
  assert.equal(castMany(state, { a: {}, b: {}, c: {}, d: {} }, 5).failures, 5, 'only three other people are here');
});

test('where: tag, tagsAny and notTag', () => {
  const state = homeDay('olive');
  assert.deepEqual(castMany(state, { a: { where: { tag: 'stoner' } } }).a, ['remy']);
  assert.deepEqual(castMany(state, { a: { where: { tagsAny: ['hippie', 'raver', 'nobody_has_this'] } } }).a, ['juno', 'milo']);
  assert.deepEqual(castMany(state, { a: { who: 'resident', where: { notTag: 'gamer' } } }).a, ['juno', 'pax', 'theo']);
  assert.equal(castMany(state, { a: { where: { tag: 'climber' } } }, 5).failures, 5, 'a tag nobody has never matches');
});

test('where: trait, drunk, energy and mood', () => {
  const state = homeDay('olive');
  assert.deepEqual(castMany(state, { a: { where: { trait: { reckless: [80, 80], chatty: [85, 100] } } } }).a, ['remy']);
  Object.assign(state.chars.ivy, { drunk: 90, energy: 10, mood: 'wasted' });
  Object.assign(state.chars.kit, { drunk: 40, energy: 10, mood: 'salty' });
  assert.deepEqual(castMany(state, { a: { where: { drunk: [80, 100] } } }).a, ['ivy']);
  assert.deepEqual(castMany(state, { a: { where: { energy: [0, 20] } } }).a, ['ivy', 'kit']);
  assert.deepEqual(castMany(state, { a: { where: { mood: ['wasted', 'salty'] } } }).a, ['ivy', 'kit']);
  assert.deepEqual(castMany(state, { a: { where: { mood: 'salty', drunk: [0, 50] } } }).a, ['kit']);
});

test('where: resident, group, single, protected, not and present', () => {
  const state = night('remy');
  assert.deepEqual(castMany(state, { a: { where: { resident: false, group: 'home_crew' } } }).a, ['dex', 'milo', 'sam_home']);
  assert.deepEqual(castMany(state, { a: { where: { protected: true } } }).a, ['olive', 'pax']);
  assert.deepEqual(castMany(state, { a: { where: { single: false } } }).a, ['olive', 'pax']);
  assert.ok(!castMany(state, { a: { where: { single: true } } }).a.includes('olive'));
  assert.deepEqual(castMany(state, { a: { who: 'resident', where: { not: 'owner' } } }).a, ['juno', 'pax', 'theo']);
  assert.ok(!castMany(state, { a: { where: { not: 'bridge' } } }).a.includes('dex'));
  assert.ok(!castMany(night('olive'), { a: { where: { not: 'host' } } }).a.includes('pax'));
  assert.deepEqual(castMany(state, { a: { who: 'anyone', where: { present: false } } }).a, sorted(NOT_THERE));
  assert.equal(castMany(state, { o: { who: 'owner', where: { present: false } } }, 5).failures, 5);
  inRun(open, state, (run) => setStatus(run, 'milo', 'wren', 'dating'));
  assert.deepEqual(castMany(state, { a: { where: { single: false, protected: false } } }).a, ['milo', 'wren']);
});

test('where: wasThere is everyone who was at last night at any point, early leavers and late arrivals included', () => {
  const state = homeDay('remy');
  assert.deepEqual(castMany(state, { a: { who: 'anyone', where: { wasThere: true } } }, 5).failures, 5, 'no last night yet');
  state.lastNight = { scenarioId: 'house_party', day: state.clock.day, present: ['remy', 'juno', 'dex'], attended: ['remy', 'juno', 'dex', 'kit', 'theo'] };
  assert.deepEqual(castMany(state, { a: { who: 'anyone', where: { wasThere: true } } }).a, ['dex', 'juno', 'kit', 'theo']);
  const away = castMany(state, { a: { who: 'anyone', where: { wasThere: false } } }).a;
  assert.ok(away.length > 0 && away.every((id) => !['dex', 'juno', 'kit', 'theo', 'remy'].includes(id)), away.join(','));
});

// `chatty` is how much someone talks and texts: a role drawn at random that sends a chat line favours the talkative.
test('pick: a role that sends a chat line is drawn by weight 10 + chatty; one that does not is drawn evenly', () => {
  const state = night('remy', ['olive', 'pax', 'remy', 'juno']);
  Object.assign(state.chars.juno.traits, { chatty: 100 });
  Object.assign(state.chars.olive.traits, { chatty: 0 });
  Object.assign(state.chars.pax.traits, { chatty: 0 });
  const tally = (beat) => {
    const counts = {};
    inRun(open, state, (run) => {
      for (let i = 0; i < 600; i++) {
        const id = castRoles(run, beat).a;
        counts[id] = (counts[id] ?? 0) + 1;
      }
    });
    return counts;
  };
  const texts = tally({ roles: { a: {} }, chat: [{ thread: 'event', from: 'a', text: 'who is up' }] });
  assert.ok(texts.juno > 600 * 0.7, `the talker texts most: ${JSON.stringify(texts)}`); // 110 of 130 expected
  const replies = tally({ roles: { a: {}, p: { who: 'player' } }, chat: [{ thread: 'dm:a', from: 'a', text: 'hey', replies: [{ id: 'ok', label: 'ok', tone: 'chill', then: [{ thread: 'dm:a', from: 'a', text: 'cool' }] }] }] });
  assert.ok(replies.juno > 600 * 0.7, 'a sender in a reply counts too');
  const quiet = tally({ roles: { a: {} }, narration: ['{a} is here.'] });
  assert.ok(quiet.juno < 600 * 0.45 && quiet.olive > 600 * 0.2, `narration alone draws evenly: ${JSON.stringify(quiet)}`);
  const ranked = tally({ roles: { a: { pick: { by: 'trait.chatty', order: 'min' } } }, chat: [{ thread: 'event', from: 'a', text: 'hm' }] });
  assert.ok((ranked.juno ?? 0) < 600 * 0.45, `a role with its own pick keeps it (one of the top three, evenly): ${JSON.stringify(ranked)}`);
});

test('rel: trust, tension, attraction and attractionBack against an earlier role', () => {
  const state = night('remy');
  for (const id of AT_PARTY) if (!['olive', 'juno', 'biscuit'].includes(id)) setPair(state, 'juno', id, { trust: 10, tension: 0, attr: { juno: 0, [id]: 0 } });
  setPair(state, 'juno', 'theo', { trust: 95, tension: 50, attr: { juno: 80, theo: 10 } });
  const roles = (cond) => ({ a: { who: 'resident', where: { tag: 'hippie' } }, b: { rel: [{ with: 'a', ...cond }] } });
  assert.deepEqual(castMany(state, roles({ trust: [90, 100] })).b, ['theo']);
  assert.deepEqual(castMany(state, roles({ tension: [40, 100] })).b, ['theo']);
  assert.deepEqual(castMany(state, roles({ attractionBack: [70, 100] })).b, ['theo'], 'attractionBack is the earlier role toward this one');
  assert.equal(castMany(state, roles({ attraction: [70, 100] }), 5).failures, 5, 'attraction is this role toward the earlier one');
  setPair(state, 'juno', 'theo', { attr: { juno: 10, theo: 80 } });
  assert.deepEqual(castMany(state, roles({ attraction: [70, 100] })).b, ['theo']);
  assert.deepEqual(castMany(state, roles({ trust: [90, 100], tension: [40, 100] })).b, ['theo'], 'every condition has to hold');
});

test('rel: status, sameGroup, family, bond, canRomance and namesakeOf', () => {
  const state = night('remy', [...AT_PARTY, 'lark']);
  const after = (first, cond) => ({ a: { where: first }, b: { rel: [{ with: 'a', ...cond }] } });
  setPair(state, 'milo', 'theo', { status: 'exes' });
  assert.deepEqual(castMany(state, after({ tag: 'raver' }, { status: ['exes', 'beef'] })).b, ['theo']);
  assert.deepEqual(castMany(state, after({ group: 'dex_crew' }, { sameGroup: true })).b, ['lark', 'sam_dex', 'wren']);
  assert.ok(castMany(state, after({ group: 'dex_crew' }, { sameGroup: false })).b.every((id) => !['lark', 'sam_dex', 'wren'].includes(id)));
  assert.deepEqual(castMany(state, after({ group: 'dex_crew' }, { family: true })).b, ['lark', 'wren']);
  assert.deepEqual(castMany(state, after({ tag: 'shot_maker' }, { bond: true })).b, ['milo'], 'a seed friend link, from either side');
  assert.deepEqual(castMany(state, after({ tag: 'raver' }, { bond: true })).b, ['dex']);
  assert.deepEqual(castMany(state, after({ tag: 'hippie' }, { namesakeOf: true }), 5).failures, 5);
  assert.deepEqual(castMany(state, { a: { who: 'namesake' }, b: { rel: [{ with: 'a', namesakeOf: true }] } }).b, ['sam_dex', 'sam_home']);
  const romance = castMany(state, after({ tag: 'hippie' }, { canRomance: true })).b;
  assert.ok(!romance.includes('olive') && !romance.includes('pax'), 'not with someone in the protected couple');
  assert.ok(romance.includes('theo') && romance.includes('milo'));
  inRun(open, state, (run) => setStatus(run, 'milo', 'wren', 'dating'));
  assert.ok(!castMany(state, after({ tag: 'hippie' }, { canRomance: true })).b.includes('milo'), 'not with someone dating a third person');
  assert.deepEqual(castMany(state, after({ group: 'dex_crew' }, { family: true, canRomance: true }), 5).failures, 5, 'family is never romance');
});

test('rel: with may name the player, the host, the owner or the bridge directly', () => {
  const state = night('remy');
  for (const id of AT_PARTY) if (!['remy', 'biscuit'].includes(id)) setPair(state, 'remy', id, { trust: 20 });
  setPair(state, 'remy', 'theo', { trust: 95 });
  assert.deepEqual(castMany(state, { a: { rel: [{ with: 'player', trust: [90, 100] }] } }).a, ['theo']);
  assert.deepEqual(castMany(state, { a: { rel: [{ with: 'owner', status: ['dating'] }] } }).a, ['pax']);
  assert.deepEqual(castMany(state, { a: { rel: [{ with: 'bridge', bond: true }] } }).a, ['milo']);
});

test('pick: by a stat chooses among the top three', () => {
  const state = night('remy');
  const order = ['olive', 'pax', 'juno', 'theo', 'dex', 'milo', 'sam_home', 'wren', 'sam_dex'];
  order.forEach((id, i) => {
    state.chars[id].drunk = 90 - i * 10;
    state.chars[id].traits.petty = 10 + i * 10;
    setPair(state, 'remy', id, { trust: 10 + i * 5, tension: 50 - i * 5, attr: { remy: 0, [id]: i * 5 } });
  });
  assert.deepEqual(castMany(state, { a: { pick: { by: 'drunk', order: 'max' } } }).a, ['juno', 'olive', 'pax']);
  assert.deepEqual(castMany(state, { a: { pick: { by: 'drunk', order: 'min' } } }).a, ['sam_dex', 'sam_home', 'wren']);
  assert.deepEqual(castMany(state, { a: { pick: { by: 'drunk' } } }).a, ['juno', 'olive', 'pax'], 'max is the default');
  assert.deepEqual(castMany(state, { a: { pick: { by: 'trait.petty', order: 'max' } } }).a, ['sam_dex', 'sam_home', 'wren']);
  assert.deepEqual(castMany(state, { p: { who: 'player' }, a: { pick: { by: 'trust:p', order: 'max' } } }).a, ['sam_dex', 'sam_home', 'wren']);
  assert.deepEqual(castMany(state, { p: { who: 'player' }, a: { pick: { by: 'tension:p', order: 'max' } } }).a, ['juno', 'olive', 'pax']);
  assert.deepEqual(castMany(state, { p: { who: 'player' }, a: { where: { protected: false }, pick: { by: 'attraction:p', order: 'max' } } }).a, ['sam_dex', 'sam_home', 'wren']);
  assert.deepEqual(castMany(state, { a: { where: { group: 'dex_crew' }, pick: { by: 'drunk', order: 'max' } } }).a, ['sam_dex', 'wren'], 'fewer than three is fine');
  assert.equal(castMany(state, { a: { pick: 'random' } }).a.length, 9);
});

test('retry: when a later role cannot be filled, the cast is reshuffled', () => {
  // b has to be family of a. With one try that works 2 times in 13; with twelve tries, nearly always.
  const state = night('remy', HUMANS);
  const { failures, a, b } = castMany(state, { a: {}, b: { rel: [{ with: 'a', family: true }] } }, 300);
  assert.deepEqual(a, ['lark', 'wren']);
  assert.deepEqual(b, ['lark', 'wren']);
  assert.ok(failures < 300 * 0.3, `${failures} of 300 failed`);
  assert.ok(failures > 0, 'and after twelve tries it gives up on the beat');
});

test('retry: a cast that can never work gives up at once and costs no roll', () => {
  const state = night('remy');
  const before = state.rng;
  assert.equal(castMany(state, { a: { where: { tag: 'climber' } }, b: {} }, 3).failures, 3);
  assert.equal(castMany(state, { a: { who: 'pet' }, b: { who: 'pet' } }, 3).failures, 3);
  assert.equal(state.rng, before);
  assert.equal(castMany(state, { a: {}, b: { where: { tag: 'climber' } } }, 3).failures, 3);
});

test('the pet is never cast as a human and the player never fills another role', () => {
  for (const playerId of ['remy', 'olive', 'kit']) {
    const state = night(playerId, [...HUMANS, 'biscuit']);
    for (const who of ['present', 'anyone', 'resident', 'namesake', 'group:home_crew', 'group:dex_crew', 'host', 'owner', 'bridge']) {
      const picked = castMany(state, { a: { who } }, 200).a ?? [];
      assert.ok(!picked.includes('biscuit'), `${who} cast the pet`);
      assert.ok(!picked.includes(playerId), `${who} cast the player`);
    }
    assert.equal(castMany(state, { p: { who: 'player' }, a: { who: 'anyone' } }, 200).a.includes(playerId), false);
  }
});

test('recall: role, tags and minAgeDays filter the memory; heavier ones come back more', () => {
  const state = homeDay('remy');
  state.clock.day = 10;
  inRun(open, state, (run) => {
    addMemory(run, { text: 'Ivy fell in the pool', who: ['ivy'], tags: ['embarrassing'], weight: 3 });
    addMemory(run, { text: 'Ivy and Kit won at pong', who: ['ivy', 'kit'], tags: ['proud'], weight: 1 });
    addMemory(run, { text: 'Kit lost the keys', who: ['kit'], tags: ['embarrassing'], weight: 1 });
  });
  state.memories[0].day = 2;
  state.memories[1].day = 8;
  const recall = (spec, roles = { a: 'ivy' }) => inRun(open, state, (run) => recallMemory(run, spec, roles)).result?.text ?? null;
  assert.equal(recall({ role: 'a', tags: ['embarrassing'] }), 'Ivy fell in the pool');
  assert.equal(recall({ role: 'a', tags: ['proud'] }), 'Ivy and Kit won at pong');
  assert.equal(recall({ role: 'a', minAgeDays: 5 }), 'Ivy fell in the pool');
  assert.equal(recall({ role: 'a', tags: ['proud'], minAgeDays: 5 }), null);
  assert.equal(recall({ tags: ['embarrassing'], minAgeDays: 1 }), 'Ivy fell in the pool');
  assert.equal(recall({ role: 'a' }, { a: 'theo' }), null);
  const counts = {};
  for (let i = 0; i < 400; i++) {
    const text = recall({ role: 'a' });
    counts[text] = (counts[text] ?? 0) + 1;
  }
  assert.ok(counts['Ivy fell in the pool'] > counts['Ivy and Kit won at pong'] * 2);
});

test('recall: maxAgeDays keeps it to recent memories (0 is today, 1 is last night)', () => {
  const state = homeDay('remy');
  state.clock.day = 10;
  inRun(open, state, (run) => {
    addMemory(run, { text: 'Kit lost the keys', who: ['kit'], tags: ['party'], weight: 3 });
    addMemory(run, { text: 'Ivy fell in the pool', who: ['ivy'], tags: ['party'], weight: 1 });
  });
  state.memories[0].day = 3;
  state.memories[1].day = 9;
  const recall = (spec) => inRun(open, state, (run) => recallMemory(run, spec, {})).result?.text ?? null;
  for (let i = 0; i < 20; i++) assert.equal(recall({ tags: ['party'], maxAgeDays: 1 }), 'Ivy fell in the pool');
  assert.equal(recall({ tags: ['party'], maxAgeDays: 0 }), null);
  assert.equal(recall({ tags: ['party'], minAgeDays: 2, maxAgeDays: 9 }), 'Kit lost the keys');
});

// --- kept people (a queued follow-up, the two a ripple is about) ------------------------------------

const keepMany = (state, roles, prebound, times = 60) => {
  const seen = { a: new Set(), b: new Set() };
  const issues = [];
  const watched = makeDirector({ edit: (content, cast) => { cast.playerSelection.eligible = 'all_humans'; }, onIssue: (issue) => issues.push(issue) });
  inRun(watched, state, (run) => {
    for (let i = 0; i < times; i++) {
      const cast = castRoles(run, { roles }, prebound);
      for (const slot of ['a', 'b']) if (cast?.[slot]) seen[slot].add(cast[slot]);
    }
  });
  return { a: sorted(seen.a), b: sorted(seen.b), issues };
};

test('kept people keep their role while they fit it', () => {
  const state = night('remy');
  const kept = keepMany(state, { a: { where: { resident: true } }, b: { rel: [{ with: 'a', sameGroup: false }] } }, { a: 'juno', b: 'wren' });
  assert.deepEqual([kept.a, kept.b], [['juno'], ['wren']]);
});

test('a kept person who fails `where` is replaced by a fresh cast', () => {
  const state = night('remy');
  const kept = keepMany(state, { a: { where: { resident: true } }, b: {} }, { a: 'dex', b: 'wren' });
  assert.ok(kept.a.length > 0 && !kept.a.includes('dex'), 'dex does not live at the house');
  assert.ok(kept.a.every((id) => RESIDENTS.includes(id)));
  assert.deepEqual(kept.b, ['wren'], 'the other kept person stays');
});

test('a kept person who fails `rel` is replaced by a fresh cast', () => {
  const state = night('remy');
  const roles = { a: {}, b: { rel: [{ with: 'a', sameGroup: false }] } };
  const kept = keepMany(state, roles, { a: 'juno', b: 'theo' });
  assert.deepEqual(kept.a, ['juno']);
  assert.deepEqual(kept.b, ['sam_dex', 'wren'], 'theo is in the same group as juno: someone from the other crew takes the role');
  setPair(state, 'juno', 'wren', { tension: 40 });
  const tense = { a: {}, b: { rel: [{ with: 'a', tension: [30, 100] }] } };
  assert.deepEqual(keepMany(state, tense, { a: 'juno', b: 'theo' }).b, ['wren']);
  assert.deepEqual(keepMany(state, tense, { a: 'juno', b: 'wren' }).b, ['wren']);
});

test('a kept person who is not in the `who` pool, or is already cast, is replaced', () => {
  const state = night('remy');
  assert.ok(!keepMany(state, { a: {}, b: {} }, { a: 'nico', b: 'wren' }).a.includes('nico'), 'nico is not at the party');
  const twice = keepMany(state, { a: {}, b: {} }, { a: 'juno', b: 'juno' });
  assert.deepEqual(twice.a, ['juno']);
  assert.ok(twice.b.length > 0 && !twice.b.includes('juno'), 'one person cannot hold two roles');
});

test('canKeep: says whether everyone bound would be kept, without rolling or reporting', () => {
  const state = night('remy');
  const issues = [];
  const watched = makeDirector({ edit: (content, cast) => { cast.playerSelection.eligible = 'all_humans'; }, onIssue: (issue) => issues.push(issue) });
  const keeps = (roles, bound) => inRun(watched, state, (run) => canKeep(run, { roles }, bound)).result;
  const clash = { a: {}, b: { rel: [{ with: 'a', sameGroup: false }] }, p: { who: 'player' } };
  const rng = state.rng;
  assert.equal(keeps(clash, { a: 'juno', b: 'wren' }), true);
  assert.equal(keeps(clash, { a: 'juno', b: 'theo' }), false);
  assert.equal(keeps(clash, { a: 'nico', b: 'wren' }), false, 'not at the party');
  assert.equal(keeps(clash, { a: 'juno', b: 'juno' }), false);
  assert.equal(keeps({ a: {} }, { a: 'juno', b: 'wren' }), false, 'the beat has no role b');
  // A `rel` against a role that comes later, or is not bound, cannot be judged yet.
  assert.equal(keeps({ w: {}, a: { rel: [{ with: 'w', trust: [99, 100] }] } }, { a: 'juno' }), true);
  // The player role is known without being bound.
  assert.equal(keeps({ p: { who: 'player' }, a: { rel: [{ with: 'p', sameGroup: true }] } }, { a: 'juno' }), true);
  assert.equal(keeps({ p: { who: 'player' }, a: { rel: [{ with: 'p', sameGroup: true }] } }, { a: 'wren' }), false);
  assert.equal(state.rng, rng, 'no dice');
  assert.deepEqual(issues, []);
});
