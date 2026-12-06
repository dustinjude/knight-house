// director.view(state): every documented key, nothing extra, and never a change to the save.
import test from 'node:test';
import assert from 'node:assert/strict';
import { WORLD_STATS, addRumor, changePair, hearRumor, pairKey, setStatus } from '../director-core.mjs';
import { EVERYONE, HUMANS, clone, hostedNight, inRun, makeDirector, partyPlan, play, playNight } from './fixtures.mjs';

const TODAY = '2025-08-18';

// One save taken through a whole day, with the view read at four points: a new game, a party planned
// and posted, the middle of that party (a choice pending, mini-games on offer, a gossip DM waiting),
// and the morning after.
function dayInTheLife() {
  const director = makeDirector();
  const state = director.newGame({ playerId: 'remy', seed: 3 });
  const views = { fresh: director.view(state) };
  const saves = { fresh: clone(state) };
  const snap = (name) => {
    saves[name] = clone(state);
    views[name] = director.view(state);
  };

  director.party.send(state, partyPlan({ date: TODAY, extras: ['beer_pong', 'dj'], openness: 'posted' }));
  const post = state.feed.find((item) => item.from === 'remy');
  director.feedLike(state, post.id);
  director.feedComment(state, post.id, { text: 'bring ice' });
  snap('planned');

  director.party.start(state);
  play(director, state, 'hp_aux_war');
  play(director, state, 'hp_pool_shoe');
  inRun(director, state, (run) => {
    const rumor = addRumor(run, { text: 'Dex and Milo skipped out on the tab', about: ['dex', 'milo'], valence: -0.4, juicy: 2, witnesses: ['juno'] });
    hearRumor(run, rumor, 'juno', 'remy');
    addRumor(run, { text: 'Theo fell asleep on the roof', about: ['theo'], valence: 0, juicy: 1, witnesses: ['remy', 'olive'] });
  });
  play(director, state, 'hp_backup');
  snap('party');

  director.choose(state, 'back_a');
  director.sendChat(state, { threadId: 'dm:juno', replyId: 'keep_quiet' });
  playNight(director, state);
  snap('morning');
  return { director, state, views, saves };
}

const life = dayInTheLife();
const everyView = Object.values(life.views);
const each = (pick) => everyView.flatMap((view) => pick(view) ?? []);
const feedItems = (view) => [...view.feed.stories, ...view.feed.posts];
const messages = (view) => view.threads.flatMap((thread) => thread.messages);

// [what, where to find them in a view, the keys every one has, keys that may also be there]
const SHAPES = [
  ['view', (v) => [v], ['player', 'date', 'world', 'cast', 'scenario', 'tonight', 'threads', 'feed', 'party', 'couples', 'rumors', 'lastNight', 'calendar', 'log']],
  ['player', (v) => [v.player], ['id', 'name']],
  ['date', (v) => [v.date], ['iso', 'weekday', 'label', 'minutes', 'time', 'slot', 'dayIndex', 'tags', 'special']],
  ['world', (v) => [v.world], WORLD_STATS],
  ['cast[]', (v) => v.cast, ['id', 'name', 'displayName', 'group', 'isResident', 'isPet', 'mood', 'drunk', 'present', 'isPlayer', 'rel']],
  ['cast[].rel', (v) => v.cast.map((c) => c.rel).filter(Boolean), ['trust', 'tension', 'status', 'likesYou']],
  ['scenario', (v) => (v.scenario ? [v.scenario] : []), ['id', 'title', 'kind', 'hosted', 'venue', 'phase', 'beat', 'beatsTotal', 'present', 'choice', 'minis', 'flags']],
  ['scenario.venue', (v) => (v.scenario ? [v.scenario.venue] : []), ['id', 'name', 'emoji', 'palette']],
  ['scenario.phase', (v) => (v.scenario ? [v.scenario.phase] : []), ['id', 'label', 'index', 'count']],
  ['scenario.choice', (v) => (v.scenario?.choice ? [v.scenario.choice] : []), ['beatId', 'prompt', 'options']],
  ['scenario.choice.options[]', (v) => v.scenario?.choice?.options, ['id', 'label', 'tone']],
  ['scenario.minis[]', (v) => v.scenario?.minis, ['game', 'with']],
  ['tonight[]', (v) => v.tonight, ['scenarioId', 'title', 'blurb', 'venue', 'kind', 'hosted', 'special', 'label', 'going']],
  ['tonight[].venue', (v) => v.tonight.map((offer) => offer.venue), ['id', 'name']],
  ['threads[]', (v) => v.threads, ['id', 'name', 'kind', 'members', 'unread', 'last', 'messages']],
  ['threads[].last', (v) => v.threads.map((thread) => thread.last).filter(Boolean), ['from', 'text', 't']],
  ['threads[].messages[]', messages, ['id', 'from', 'text', 't'], ['system', 'replies', 'answered']],
  ['threads[].messages[].t', (v) => messages(v).map((message) => message.t), ['day', 'minutes']],
  ['threads[].messages[].replies[]', (v) => messages(v).flatMap((message) => message.replies ?? []), ['id', 'label', 'tone']],
  ['feed', (v) => [v.feed], ['stories', 'posts', 'moments', 'quickComments']],
  ['feed.stories[]', (v) => v.feed.stories, ['id', 'from', 'caption', 'scene', 'with', 't', 'seen']],
  ['feed.posts[]', (v) => v.feed.posts, ['id', 'from', 'caption', 'scene', 'with', 't', 'likes', 'liked', 'comments']],
  ['feed.posts[].comments[]', (v) => v.feed.posts.flatMap((item) => item.comments), ['from', 'text']],
  ['feed item scene', (v) => feedItems(v).map((item) => item.scene), ['venueId', 'emoji', 'palette', 'tags']],
  ['feed.moments[]', (v) => v.feed.moments, ['id', 'caption', 'about', 'risk']],
  ['feed.quickComments[]', (v) => v.feed.quickComments, ['id', 'label']],
  ['party', (v) => (v.party ? [v.party] : []), ['id', 'plan', 'status', 'approval', 'rsvps', 'forecast']],
  ['party.plan', (v) => (v.party ? [v.party.plan] : []), ['scenarioId', 'date', 'invited', 'openness', 'extras', 'supplies', 'neighborsWarned']],
  ['party.approval', (v) => (v.party?.approval ? [v.party.approval] : []), ['answer', 'text']],
  ['party.rsvps[]', (v) => v.party?.rsvps, ['id', 'answer', 'reason']],
  ['party.forecast', (v) => (v.party ? [v.party.forecast] : []), ['expected', 'yes', 'maybe', 'no', 'vibe', 'dramaRisk', 'heatRisk', 'conflicts', 'ownerMood', 'notes']],
  ['party.forecast.conflicts[]', (v) => v.party?.forecast.conflicts, ['a', 'b', 'kind', 'text']],
  ['couples[]', (v) => v.couples, ['a', 'b', 'status']],
  ['rumors[]', (v) => v.rumors, ['id', 'text', 'about', 'heardFrom', 'day']],
  ['lastNight', (v) => (v.lastNight ? [v.lastNight] : []), ['scenarioId', 'title', 'highlights', 'statusChanges', 'rumorIds', 'world'], ['kind', 'hosted', 'day', 'present', 'attended', 'deltas', 'energyPeak']],
  ['calendar[]', (v) => v.calendar, ['iso', 'label', 'tags', 'scenarioIds']],
  ['log[]', (v) => v.log, ['day', 'minutes', 'kind', 'text']],
];

for (const [what, pick, required, optional = []] of SHAPES) {
  test(`view shape: ${what} has exactly the documented keys`, () => {
    const found = each(pick);
    assert.ok(found.length > 0, `the test save shows no ${what}: the shape is not being checked`);
    for (const entry of found) {
      const keys = Object.keys(entry);
      for (const key of required) assert.ok(keys.includes(key), `${what} is missing "${key}": ${JSON.stringify(entry)}`);
      for (const key of keys) assert.ok(required.includes(key) || optional.includes(key), `${what} has an undocumented key "${key}"`);
    }
  });
}

test('view shape: the optional message keys all turn up somewhere in the day', () => {
  const all = each(messages);
  for (const key of ['system', 'replies', 'answered']) assert.ok(all.some((message) => key in message), `no message with ${key}`);
});

test('view: reading never changes the save, at any point in the day', () => {
  const { director, saves } = life;
  for (const [name, save] of Object.entries(saves)) {
    const before = clone(save);
    const first = director.view(save);
    const second = director.view(save);
    assert.deepEqual(save, before, `view() changed the save (${name})`);
    assert.deepEqual(second, first, `two reads of the same save differ (${name})`);
  }
});

test('view: the same save through JSON gives the same view, and the view is plain JSON itself', () => {
  const { director, saves, views } = life;
  for (const [name, save] of Object.entries(saves)) {
    assert.deepEqual(director.view(JSON.parse(JSON.stringify(save))), views[name], name);
    assert.deepEqual(clone(views[name]), views[name], name);
  }
});

test('view: it is a copy, so nothing a UI does to it reaches the save or the next read', () => {
  const { director, saves } = life;
  const save = clone(saves.planned);
  const before = clone(save);
  const clean = director.view(save);
  const dirty = director.view(save);
  dirty.world.houseHeat = 99;
  dirty.cast.length = 0;
  dirty.threads.forEach((thread) => { thread.messages.length = 0; thread.members.push('nobody'); });
  dirty.party.plan.invited.push('nobody');
  dirty.party.rsvps.length = 0;
  dirty.party.forecast.yes.push('nobody');
  dirty.feed.posts[0].scene.palette.push('#000000');
  dirty.tonight.forEach((offer) => offer.going.push('nobody'));
  dirty.calendar.forEach((entry) => entry.tags.push('nope'));
  dirty.log.length = 0;
  assert.deepEqual(save, before);
  assert.deepEqual(director.view(save), clean);
});

test('view: a save that is not a save is refused', () => {
  const director = makeDirector();
  assert.throws(() => director.view({}), { code: 'bad_state' });
});

test('view: player, date and world are the save, resolved', () => {
  const { views, saves } = life;
  assert.deepEqual(views.fresh.player, { id: 'remy', name: 'Remy' });
  assert.equal(views.fresh.date.iso, TODAY);
  assert.equal(views.fresh.date.slot, 'morning');
  assert.equal(views.fresh.date.special, 'Welcome Week');
  assert.equal(views.morning.date.iso, '2025-08-19');
  for (const name of Object.keys(views)) assert.deepEqual(views[name].world, saves[name].world, name);
});

test('view: the cast is everyone in cast order, each with how they stand with the player', () => {
  const { views, saves } = life;
  const { cast } = views.party;
  assert.deepEqual(cast.map((c) => c.id), EVERYONE);
  for (const c of cast) {
    assert.equal(c.isPlayer, c.id === 'remy');
    assert.equal(c.rel === null, c.id === 'remy', `${c.id}: rel is null for the player only`);
    assert.equal(c.present, saves.party.scenario.present.includes(c.id), `${c.id}: present`);
    assert.equal(c.mood, saves.party.chars[c.id].mood);
    assert.equal(c.drunk, saves.party.chars[c.id].drunk);
    if (c.rel) {
      assert.ok(Number.isInteger(c.rel.trust) && c.rel.trust >= 0 && c.rel.trust <= 100);
      assert.ok(Number.isInteger(c.rel.tension) && c.rel.tension >= 0);
      assert.ok(['no', 'maybe', 'yes'].includes(c.rel.likesYou));
    }
  }
  const pet = cast.find((c) => c.isPet);
  assert.equal(pet.id, 'biscuit');
  assert.deepEqual([pet.rel.tension, pet.rel.status, pet.rel.likesYou], [0, 'none', 'no']);
  assert.equal(cast.find((c) => c.id === 'sam_dex').displayName, "Sam (Dex's crew)");
  assert.equal(cast.find((c) => c.id === 'sam_dex').name, 'Sam');
  // Nobody is "present" when no night is running.
  assert.ok(views.fresh.cast.every((c) => c.present === false));
  assert.ok(views.morning.cast.every((c) => c.present === false));
});

test('view: likesYou is their attraction to the player, in three buckets', () => {
  const director = makeDirector();
  const state = director.newGame({ playerId: 'remy', seed: 5 });
  const key = pairKey('remy', 'nico');
  inRun(director, state, (run) => changePair(run, 'remy', 'nico', { trust: 1 }));
  const likes = (attraction) => {
    state.pairs[key].attr.nico = attraction;
    return director.view(state).cast.find((c) => c.id === 'nico').rel.likesYou;
  };
  assert.deepEqual([0, 39, 40, 59, 60, 100].map(likes), ['no', 'no', 'maybe', 'maybe', 'yes', 'yes']);
  // The player's own attraction is not what it reports.
  state.pairs[key].attr.nico = 10;
  state.pairs[key].attr.remy = 95;
  assert.equal(director.view(state).cast.find((c) => c.id === 'nico').rel.likesYou, 'no');
});

test('view: the scenario block follows the night', () => {
  const { views, saves } = life;
  assert.equal(views.fresh.scenario, null);
  assert.equal(views.planned.scenario, null);
  assert.equal(views.morning.scenario, null);
  const sc = views.party.scenario;
  assert.equal(sc.id, 'house_party');
  assert.equal(sc.hosted, true);
  assert.deepEqual(sc.venue, { id: 'home', name: 'the house', emoji: '🏠', palette: ['#ff3d9a', '#2de2e6'] });
  assert.deepEqual(sc.phase, { id: 'pregame', label: 'Pregame', index: 0, count: 3 });
  assert.deepEqual(sc.present, saves.party.scenario.present);
  assert.equal(sc.beat, saves.party.scenario.beatCount);
  assert.equal(sc.beatsTotal, saves.party.scenario.phaseBeats.reduce((sum, n) => sum + n, 0));
  assert.ok(sc.beatsTotal >= 7 && sc.beatsTotal <= 8, 'the fixture night has 7 or 8 beats');
  assert.equal(sc.choice.beatId, 'hp_backup');
  assert.deepEqual(sc.choice.options.map((option) => option.id), ['back_a', 'stay_out']);
  assert.deepEqual(sc.minis, [{ game: 'beer_pong', with: [] }, { game: 'dj_booth', with: [] }]);
  assert.deepEqual(sc.flags, ['extra_beer_pong', 'extra_dj', 'posted']);
});

test('view: tonight is what director.tonight returns', () => {
  const { director, saves, views } = life;
  for (const [name, save] of Object.entries(saves)) assert.deepEqual(views[name].tonight, director.tonight(save), name);
});

test('view: threads come newest first, with the last message and no more than 60 of them', () => {
  const { views, saves } = life;
  const number = (message) => Number(message.id.slice(3));
  for (const [name, view] of Object.entries(views)) {
    assert.deepEqual(view.threads.map((thread) => thread.id).sort(), Object.keys(saves[name].threads).sort(), name);
    const recency = view.threads.map((thread) => (thread.messages.length ? number(thread.messages.at(-1)) : -1));
    assert.deepEqual(recency, [...recency].sort((x, y) => y - x), `${name}: newest thread first`);
    for (const thread of view.threads) {
      const stored = saves[name].threads[thread.id];
      assert.equal(thread.unread, stored.unread);
      assert.deepEqual(thread.members, stored.members);
      assert.ok(['group', 'event', 'dm', 'plan'].includes(thread.kind));
      const last = stored.messages.at(-1);
      assert.deepEqual(thread.last, last ? { from: last.from, text: last.text, t: last.t } : null);
    }
  }
  assert.equal(views.fresh.threads.every((thread) => thread.last === null && thread.messages.length === 0), true);

  const director = makeDirector();
  const state = director.newGame({ playerId: 'remy', seed: 2 });
  for (let n = 1; n <= 70; n++) director.sendChat(state, { threadId: 'dm:juno', text: `message ${n}` });
  const dm = director.view(state).threads[0];
  assert.equal(dm.id, 'dm:juno');
  assert.equal(dm.messages.length, 60);
  assert.equal(dm.messages[0].text, 'message 41', 'the sixty newest: thirty of the player\'s lines and their answers');
  assert.equal(dm.messages.at(-1).from, 'juno');
  assert.deepEqual(dm.last, { from: 'juno', text: dm.messages.at(-1).text, t: dm.messages.at(-1).t });
});

test('view: a question keeps its replies but never their effects, and shows the answer once given', () => {
  const { views, saves } = life;
  const asked = views.party.threads.find((thread) => thread.id === 'dm:juno').messages.find((message) => message.replies);
  assert.deepEqual(asked.replies.map((reply) => reply.id), ['keep_quiet', 'pass_it_on', 'tell_them']);
  assert.equal('answered' in asked, false);
  const stored = saves.party.threads['dm:juno'].messages.find((message) => message.id === asked.id);
  assert.ok(stored.gossip && stored.ctx, 'the save keeps what the reply needs');
  const after = views.morning.threads.find((thread) => thread.id === 'dm:juno').messages.find((message) => message.id === asked.id);
  assert.equal(after.answered, 'keep_quiet');
  const text = JSON.stringify(everyView.map((view) => view.threads));
  for (const hidden of ['"effects"', '"then"', '"ctx"', '"gossip"']) assert.equal(text.includes(hidden), false, `${hidden} leaked into the view`);
});

test('view: stories are the last 24 hours, posts stay, and both come newest first', () => {
  const { director, saves, views } = life;
  assert.deepEqual(views.party.feed.stories.map((item) => item.caption), ['taking requests (no)']);
  assert.equal(views.party.feed.stories[0].seen, false);
  const save = clone(saves.party);
  const storyIds = save.feed.filter((item) => item.kind === 'story').map((item) => item.id);
  const postIds = save.feed.filter((item) => item.kind === 'post').map((item) => item.id);
  assert.deepEqual(views.party.feed.stories.map((item) => item.id), storyIds.reverse());
  assert.deepEqual(views.party.feed.posts.map((item) => item.id), postIds.reverse());

  director.choose(save, 'stay_out');
  playNight(director, save);
  const morning = director.view(save).feed;
  assert.ok(morning.stories.some((item) => item.caption === 'taking requests (no)'), 'still up the next morning');
  director.nextDay(save);
  director.nextDay(save);
  const later = director.view(save).feed;
  assert.equal(later.stories.some((item) => item.caption === 'taking requests (no)'), false, 'gone two days on');
  assert.ok(later.posts.some((item) => item.caption.startsWith('House party at the house')), 'a post stays');
});

test('view: a post shows its like count, whether the player liked it, and its comments in order', () => {
  const { views, saves } = life;
  const post = views.planned.feed.posts[0];
  const stored = saves.planned.feed.find((item) => item.id === post.id);
  assert.equal(post.from, 'remy');
  assert.equal(post.liked, true);
  assert.equal(post.likes, stored.likes.length);
  assert.deepEqual(post.comments, stored.comments.map(({ from, text }) => ({ from, text })));
  assert.deepEqual(post.comments.find((comment) => comment.from === 'remy'), { from: 'remy', text: 'bring ice' });
});

test('view: moments are the ones not posted yet, and the quick comments come from the line table', () => {
  const { director, saves, views } = life;
  assert.deepEqual(views.fresh.feed.moments, []);
  assert.equal(views.party.feed.moments.length, 1);
  const [moment] = views.party.feed.moments;
  assert.equal(moment.risk, 'embarrassing');
  assert.match(moment.caption, / vs the pool$/);
  const save = clone(saves.party);
  director.postMoment(save, moment.id, { kind: 'post' });
  assert.deepEqual(director.view(save).feed.moments, []);
  assert.deepEqual(views.fresh.feed.quickComments, [
    { id: 'hype', label: '🔥🔥🔥' }, { id: 'tease', label: 'who let you post this' }, { id: 'support', label: 'love this' },
  ]);
});

test('view: the party block is the plan, the owner\'s answer, the RSVPs so far and a live forecast', () => {
  const { director, saves, views } = life;
  assert.equal(views.fresh.party, null);
  assert.equal(views.party.party, null, 'the plan is used up once the night starts');
  const party = views.planned.party;
  const stored = saves.planned.party;
  assert.equal(party.id, stored.id);
  assert.equal(party.status, 'planned');
  assert.deepEqual(party.plan, stored.plan);
  assert.deepEqual(party.approval, { answer: stored.approval.answer, text: stored.approval.text });
  assert.deepEqual(party.rsvps, Object.entries(stored.rsvps).map(([id, rsvp]) => ({ id, answer: rsvp.answer, reason: rsvp.reason })));
  assert.ok(party.rsvps.length > 0 && party.rsvps.length < stored.plan.invited.length, 'some answers are in, not all');
  // Answers that are in stand in the forecast as given; the rest are still the forecast's guess.
  for (const { id, answer } of party.rsvps) assert.ok(party.forecast[answer].includes(id), `${id} said ${answer}`);
  assert.deepEqual([...party.forecast.yes, ...party.forecast.maybe, ...party.forecast.no].sort(), [...stored.plan.invited].sort());
  assert.deepEqual(party.forecast, director.party.preview(saves.planned, stored.plan), 'same plan, same save: the preview agrees');
});

test('view: a plan the owner refused shows as refused, with the answer', () => {
  const director = makeDirector();
  const state = director.newGame({ playerId: 'remy', seed: 3 });
  Object.assign(state.world, { houseHeat: 90, mess: 90 });
  director.party.send(state, partyPlan());
  const { party } = director.view(state);
  assert.equal(party.status, 'refused');
  assert.equal(party.approval.answer, 'no');
  assert.deepEqual(party.rsvps, []);
  assert.equal(party.forecast.ownerMood, 'no');
});

// --- couples ---------------------------------------------------------------------------------------

const couplesOf = (director, state) => director.view(state).couples;
const has = (couples, a, b, status) => couples.some((c) => pairKey(c.a, c.b) === pairKey(a, b) && c.status === status);
const beef = (director, state, a, b) => inRun(director, state, (run) => changePair(run, a, b, { tension: 90 }, { limit: 100 }));

test('couples: the seed couple is common knowledge', () => {
  const director = makeDirector();
  const state = director.newGame({ playerId: 'remy', seed: 1 });
  assert.deepEqual(couplesOf(director, state), [{ a: 'olive', b: 'pax', status: 'dating' }]);
});

test('couples: anything the player is part of is listed', () => {
  const director = makeDirector();
  const state = director.newGame({ playerId: 'remy', seed: 1 });
  beef(director, state, 'remy', 'ivy');
  inRun(director, state, (run) => setStatus(run, 'remy', 'nico', 'talking', { byPlayer: true }));
  const couples = couplesOf(director, state);
  assert.ok(has(couples, 'remy', 'ivy', 'beef'));
  assert.ok(has(couples, 'remy', 'nico', 'talking'));
});

test('couples: what happens out of sight stays out of the list until the player hears about it', () => {
  const director = makeDirector();
  const state = director.newGame({ playerId: 'remy', seed: 1 });
  beef(director, state, 'wren', 'kit');
  inRun(director, state, (run) => setStatus(run, 'nico', 'ivy', 'dating'));
  assert.equal(state.pairs[pairKey('wren', 'kit')].status, 'beef');
  assert.equal(state.pairs[pairKey('nico', 'ivy')].status, 'dating');
  assert.deepEqual(couplesOf(director, state), [{ a: 'olive', b: 'pax', status: 'dating' }], 'neither is known yet');

  inRun(director, state, (run) => {
    const rumor = addRumor(run, { text: 'Nico and Ivy are a thing now', about: ['nico', 'ivy'], valence: 0.2, juicy: 2, witnesses: ['juno'] });
    hearRumor(run, rumor, 'juno', 'remy');
  });
  const couples = couplesOf(director, state);
  assert.ok(has(couples, 'nico', 'ivy', 'dating'), 'the player heard about these two');
  assert.equal(has(couples, 'wren', 'kit', 'beef'), false, 'and still knows nothing about the other two');
});

test('couples: a change at the night the player is at was seen, and is listed from then on', () => {
  const director = makeDirector();
  const state = hostedNight(director, { present: [...HUMANS, 'biscuit'] });
  beef(director, state, 'wren', 'kit');
  assert.equal(state.pairs[pairKey('wren', 'kit')].seen, true);
  assert.ok(has(couplesOf(director, state), 'wren', 'kit', 'beef'));
  playNight(director, state);
  assert.ok(has(couplesOf(director, state), 'wren', 'kit', 'beef'), 'still known the morning after');
});

test('couples: a change between two people who are not both there is not seen', () => {
  const director = makeDirector();
  const state = hostedNight(director, { present: ['remy', 'olive', 'pax', 'juno', 'wren'] });
  beef(director, state, 'wren', 'kit');
  assert.equal('seen' in state.pairs[pairKey('wren', 'kit')], false);
  assert.equal(has(couplesOf(director, state), 'wren', 'kit', 'beef'), false);
});

test('couples: only talking, dating, exes and beef are listed', () => {
  const director = makeDirector();
  const state = director.newGame({ playerId: 'remy', seed: 1 });
  inRun(director, state, (run) => changePair(run, 'nico', 'remy', { attraction: 70 }, { limit: 100 }));
  assert.equal(state.pairs[pairKey('nico', 'remy')].status, 'crush');
  assert.equal(couplesOf(director, state).some((c) => c.status === 'crush'), false);
});

// --- rumours, last night, calendar, log ------------------------------------------------------------

test('rumours: only what the player has heard, newest first, with who told them', () => {
  const { views, saves } = life;
  assert.deepEqual(views.fresh.rumors, []);
  const heard = views.party.rumors;
  assert.deepEqual(heard.map((rumor) => rumor.text), ['Theo fell asleep on the roof', 'Dex and Milo skipped out on the tab']);
  assert.equal(heard[0].heardFrom, null, 'seen first-hand');
  assert.equal(heard[1].heardFrom, 'juno');
  assert.deepEqual(heard[1].about, ['dex', 'milo']);
  assert.equal(heard[1].day, 0);
  const known = saves.morning.rumors.filter((rumor) => rumor.knownBy.remy).map((rumor) => rumor.id);
  assert.deepEqual(views.morning.rumors.map((rumor) => rumor.id), known.reverse());
  const unheard = saves.morning.rumors.filter((rumor) => !rumor.knownBy.remy);
  for (const rumor of unheard) assert.equal(views.morning.rumors.some((entry) => entry.id === rumor.id), false);
});

test('last night: null until a night has ended, then the recap from the save', () => {
  const { views, saves } = life;
  assert.equal(views.fresh.lastNight, null);
  assert.equal(views.party.lastNight, null);
  assert.deepEqual(views.morning.lastNight, saves.morning.lastNight);
  assert.equal(views.morning.lastNight.scenarioId, 'house_party');
});

test('calendar: the named days ahead, each with the nights that could happen on it', () => {
  const { views } = life;
  assert.deepEqual(views.fresh.calendar, [
    { iso: '2025-08-18', label: 'Welcome Week', tags: ['welcome_week'], scenarioIds: ['house_party'] },
    { iso: '2025-10-31', label: 'Halloween', tags: ['halloween'], scenarioIds: ['house_party'] },
  ]);
  // A labelled range that has begun is listed from today; unlabelled ranges (the term) never are.
  assert.equal(views.morning.calendar[0].iso, '2025-08-19');
  assert.equal(views.morning.calendar[0].label, 'Welcome Week');

  const director = makeDirector();
  const state = director.newGame({ playerId: 'remy', seed: 1 });
  director.jumpTo(state, '2025-08-25');
  assert.deepEqual(director.view(state).calendar.map((entry) => entry.label), ['Halloween'], 'Welcome Week is over');
  director.jumpTo(state, '2025-11-01');
  assert.deepEqual(director.view(state).calendar, []);
});

test('calendar: at most twelve entries, in date order', () => {
  const director = makeDirector({
    edit: (content) => {
      for (let n = 1; n <= 20; n++) content.calendar.dates.push({ date: `2025-09-${String(n).padStart(2, '0')}`, tags: ['halloween'], label: `Day ${n}` });
    },
  });
  const state = director.newGame({ playerId: 'remy', seed: 1 });
  const { calendar } = director.view(state);
  assert.equal(calendar.length, 12);
  assert.deepEqual(calendar.map((entry) => entry.iso), calendar.map((entry) => entry.iso).sort());
  assert.equal(calendar[0].label, 'Welcome Week');
  assert.equal(calendar[1].label, 'Day 1');
});

test('log: the last sixty lines of the save\'s log', () => {
  const { views, saves } = life;
  for (const [name, view] of Object.entries(views)) assert.deepEqual(view.log, saves[name].log.slice(-60), name);
  const director = makeDirector();
  const state = director.newGame({ playerId: 'remy', seed: 1 });
  for (let n = 0; n < 100; n++) state.log.push({ day: 0, minutes: 600, kind: 'test', text: `line ${n}` });
  const { log } = director.view(state);
  assert.equal(log.length, 60);
  assert.equal(log.at(-1).text, 'line 99');
});

test('view: works for every resident as the player, pet and all', () => {
  const director = makeDirector();
  for (const playerId of ['olive', 'pax', 'remy', 'juno', 'theo']) {
    const state = director.newGame({ playerId, seed: 9 });
    const before = clone(state);
    const view = director.view(state);
    assert.deepEqual(state, before);
    assert.equal(view.player.id, playerId);
    assert.equal(view.cast.filter((c) => c.isPlayer).length, 1);
    assert.equal(view.cast.filter((c) => c.rel === null).length, 1);
  }
});
