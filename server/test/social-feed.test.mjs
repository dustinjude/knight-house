// The feed: liking, commenting, posting moments, and what everyone else does to a post on their own.
import test from 'node:test';
import assert from 'node:assert/strict';
import { addMoment, growFeed, pairKey, postFeed, touchPair } from '../director-core.mjs';
import { HUMANS, clone, fixtureContent, hostedNight, inRun, makeDirector, ofType, play, playNight, styledAll } from './fixtures.mjs';

const lines = fixtureContent().lines;
const pair = (state, a, b) => state.pairs[pairKey(a, b)];

// Sets where two people stand, exactly.
function setPair(director, state, a, b, values) {
  inRun(director, state, (run) => Object.assign(touchPair(run, a, b), values));
}

// A post by `from` that has just gone up, with the first likes already under it.
function posted(director, state, { from = 'theo', kind = 'post', caption = 'garage at 2am', withIds = [] } = {}) {
  return inRun(director, state, (run) => {
    const item = postFeed(run, { from, kind, caption, tags: ['test'], with: withIds, venueId: 'home' });
    growFeed(run);
    return item;
  }).result;
}

function freshPost(options = {}) {
  const director = makeDirector();
  const state = director.newGame({ playerId: 'remy', seed: options.seed ?? 1 });
  const item = posted(director, state, options);
  setPair(director, state, 'remy', item.from, { trust: 55, tension: 0 }); // neutral toward the player
  return { director, state, item };
}

// A moment the player could post.
const momentOf = (director, state, risk, about = ['juno', 'theo']) =>
  inRun(director, state, (run) => addMoment(run, { caption: `the ${risk} one`, about, risk })).result;

// --- liking ----------------------------------------------------------------------------------------

test('feedLike: once per item, trust +1 with whoever posted it, and one feed_update', () => {
  const { director, state, item } = freshPost();
  const likes = item.likes.length;
  const out = director.feedLike(state, item.id);
  assert.deepEqual(out, [{ type: 'feed_update', itemId: item.id, likes: item.likes.length, liked: true, comments: [] }]);
  assert.ok(item.likes.includes('remy'));
  assert.ok(item.likes.length >= likes + 1);
  assert.equal(item.seen, true);
  assert.equal(pair(state, 'remy', 'theo').trust, 56);

  const before = clone(state);
  assert.deepEqual(director.feedLike(state, item.id), [], 'a second like does nothing');
  assert.deepEqual(state, before);
});

test('feedLike: liking your own post moves nothing', () => {
  const { director, state, item } = freshPost({ from: 'remy' });
  const pairs = clone(state.pairs);
  const [update] = director.feedLike(state, item.id);
  assert.equal(update.liked, true);
  assert.deepEqual(state.pairs, pairs);
});

test('feedLike and feedComment: an item that does not exist is refused, with nothing changed', () => {
  const { director, state } = freshPost();
  const before = clone(state);
  assert.throws(() => director.feedLike(state, 'f999'), { name: 'DirectorError', code: 'unknown_item' });
  assert.throws(() => director.feedLike(state), { code: 'unknown_item' });
  assert.throws(() => director.feedComment(state, 'f999', { quickId: 'hype' }), { code: 'unknown_item' });
  assert.deepEqual(state, before);
});

// --- commenting ------------------------------------------------------------------------------------

const QUICK = [
  ['hype', { trust: 1, tension: 0 }],
  ['support', { trust: 2, tension: 0 }],
  ['tease', { trust: 0, tension: 0 }], // neutral: a tease is just a tease
];

for (const [quickId, moved] of QUICK) {
  test(`feedComment: the quick comment "${quickId}" goes up, the poster answers it, and it counts once`, () => {
    const { director, state, item } = freshPost();
    const out = director.feedComment(state, item.id, { quickId });
    const [update] = ofType(out, 'feed_update');
    assert.deepEqual(Object.keys(update), ['type', 'itemId', 'likes', 'liked', 'comments']);
    assert.equal(update.itemId, item.id);
    const mine = update.comments.filter((comment) => comment.from === 'remy');
    assert.deepEqual(mine, [{ from: 'remy', text: lines.feed.comments[quickId].label }]);
    const at = update.comments.findIndex((comment) => comment.from === 'remy');
    const answer = update.comments[at + 1];
    assert.equal(answer.from, 'theo', 'the poster answers straight after');
    assert.ok(styledAll(director, state, 'theo', lines.feed.comments[quickId].says, { roles: { a: 'remy' } }).includes(answer.text), answer.text);
    assert.equal(item.seen, true);
    assert.deepEqual([pair(state, 'remy', 'theo').trust, pair(state, 'remy', 'theo').tension], [55 + moved.trust, moved.tension]);

    // The same comment again: it is posted and answered, but nothing moves a second time.
    director.feedComment(state, item.id, { quickId });
    assert.equal(item.comments.filter((comment) => comment.from === 'remy').length, 2);
    assert.deepEqual([pair(state, 'remy', 'theo').trust, pair(state, 'remy', 'theo').tension], [55 + moved.trust, moved.tension]);
    // Nor does a different one.
    director.feedComment(state, item.id, { quickId: 'support' });
    assert.equal(pair(state, 'remy', 'theo').trust, 55 + moved.trust);
  });
}

test('feedComment: a tease lands with a friend and stings someone who already has a problem with the player', () => {
  const warm = freshPost();
  setPair(warm.director, warm.state, 'remy', 'theo', { trust: 80, tension: 0 });
  warm.director.feedComment(warm.state, warm.item.id, { quickId: 'tease' });
  assert.deepEqual([pair(warm.state, 'remy', 'theo').trust, pair(warm.state, 'remy', 'theo').tension], [81, 0]);

  const cold = freshPost();
  setPair(cold.director, cold.state, 'remy', 'theo', { trust: 40, tension: 30 });
  cold.director.feedComment(cold.state, cold.item.id, { quickId: 'tease' });
  assert.deepEqual([pair(cold.state, 'remy', 'theo').trust, pair(cold.state, 'remy', 'theo').tension], [40, 32]);
});

test('feedComment: a quick comment that is not in the line table is refused', () => {
  const { director, state, item } = freshPost();
  const before = clone(state);
  for (const quickId of ['nope', 'toString', '', 7]) {
    assert.throws(() => director.feedComment(state, item.id, { quickId }), { code: 'unknown_comment' }, String(quickId));
  }
  assert.deepEqual(state, before);
});

test('feedComment: free text goes up as typed (280 at most), moves nothing, and the poster answers some of the time', () => {
  let answered = 0;
  for (let seed = 1; seed <= 200; seed++) {
    const { director, state, item } = freshPost({ seed });
    const pairs = clone(state.pairs);
    const world = clone(state.world);
    const [update] = ofType(director.feedComment(state, item.id, { text: `  love this ${'x'.repeat(400)}  ` }), 'feed_update');
    const mine = update.comments.find((comment) => comment.from === 'remy');
    assert.equal(mine.text.length, 280);
    assert.ok(mine.text.startsWith('love this x'));
    assert.deepEqual(state.pairs, pairs);
    assert.deepEqual(state.world, world);
    const after = update.comments.slice(update.comments.indexOf(mine) + 1);
    assert.ok(after.length <= 1);
    if (after.length) {
      answered += 1;
      assert.equal(after[0].from, 'theo');
      assert.ok(styledAll(director, state, 'theo', lines.freeText.positive, { roles: {} }).includes(after[0].text), after[0].text);
    }
  }
  // 35% plus up to another 42% for the talkative: somewhere between a third and four in five.
  assert.ok(answered > 80 && answered < 160, `the poster answered ${answered} of 200 times`);
});

test('feedComment: the 280 are characters, so an emoji on the cut is never halved', () => {
  const { director, state, item } = freshPost({ seed: 4 });
  const post = (text) => ofType(director.feedComment(state, item.id, { text }), 'feed_update')[0].comments.filter((c) => c.from === 'remy').at(-1).text;
  assert.equal(post(`${'x'.repeat(279)}😭`), `${'x'.repeat(279)}😭`, '280 characters, all of them');
  assert.equal(post(`${'x'.repeat(279)}😭😭😭`), `${'x'.repeat(279)}😭`);
  assert.equal(post(`${'x'.repeat(280)}😭`), 'x'.repeat(280));
  assert.ok(state.feed.flatMap((f) => f.comments).every((c) => c.text.isWellFormed()), 'no lone surrogate in the save');
});

for (const [what, text] of [['nothing', undefined], ['an empty string', ''], ['only spaces', '  '], ['a number', 3]]) {
  test(`feedComment: ${what} is refused with empty_message`, () => {
    const { director, state, item } = freshPost();
    const before = clone(state);
    assert.throws(() => director.feedComment(state, item.id, { text }), { code: 'empty_message' });
    assert.throws(() => director.feedComment(state, item.id), { code: 'empty_message' });
    assert.deepEqual(state, before);
  });
}

test('feedComment: nobody answers the player commenting on their own post', () => {
  const { director, state, item } = freshPost({ from: 'remy' });
  const pairs = clone(state.pairs);
  director.feedComment(state, item.id, { quickId: 'hype' });
  director.feedComment(state, item.id, { text: 'what a night' });
  assert.deepEqual(item.comments.filter((comment) => comment.from === 'remy').map((comment) => comment.text), ['🔥🔥🔥', 'what a night']);
  assert.deepEqual(state.pairs, pairs);
});

// --- posting a moment ------------------------------------------------------------------------------

test('postMoment: the moment goes up as the player\'s story by default, or as a post', () => {
  for (const [options, kind] of [[undefined, 'story'], [{}, 'story'], [{ kind: 'story' }, 'story'], [{ kind: 'post' }, 'post']]) {
    const director = makeDirector();
    const state = hostedNight(director);
    const moment = momentOf(director, state, 'wholesome', ['juno', 'remy', 'biscuit']);
    const out = director.postMoment(state, moment.id, options);
    const [feed] = ofType(out, 'feed');
    assert.deepEqual([feed.item.from, feed.item.kind, feed.item.caption], ['remy', kind, 'the wholesome one']);
    assert.deepEqual(feed.item.with, ['juno', 'biscuit'], 'the people in it, the player aside');
    assert.deepEqual(feed.item.scene.tags, ['wholesome']);
    assert.equal(feed.item.scene.venueId, 'home');
    assert.equal(state.moments.find((entry) => entry.id === moment.id).posted, true);
    assert.equal(state.feed.at(-1).seen, true);
    assert.equal(state.log.at(-1).kind, 'post');
  }
});

test('postMoment: unknown moments, bad kinds and posting twice are refused, with nothing changed', () => {
  const director = makeDirector();
  const state = hostedNight(director);
  const moment = momentOf(director, state, 'hype');
  const before = clone(state);
  assert.throws(() => director.postMoment(state, 'mo999'), { name: 'DirectorError', code: 'unknown_moment' });
  assert.throws(() => director.postMoment(state), { code: 'unknown_moment' });
  assert.throws(() => director.postMoment(state, moment.id, { kind: 'reel' }), { code: 'bad_kind' });
  assert.deepEqual(state, before);
  director.postMoment(state, moment.id);
  const after = clone(state);
  assert.throws(() => director.postMoment(state, moment.id), { code: 'already_posted' });
  assert.deepEqual(state, after);
});

test('postMoment hype: campusRep goes up; at a party at the house so does houseHeat, and people may turn up', () => {
  const director = makeDirector();
  let arrivedIn = 0;
  for (let seed = 1; seed <= 80; seed++) {
    const state = hostedNight(director, { seed, present: ['remy', 'olive', 'pax', 'juno', 'theo'] });
    const moment = momentOf(director, state, 'hype');
    const { campusRep, houseHeat } = state.world;
    const here = [...state.scenario.present];
    const pairs = clone(state.pairs);
    const out = director.postMoment(state, moment.id);
    assert.equal(state.world.campusRep, campusRep + 2);
    assert.equal(state.world.houseHeat, houseHeat + 3);
    assert.deepEqual(ofType(out, 'world')[0].deltas, { houseHeat: 3, campusRep: 2 });
    const arrived = state.scenario.present.filter((id) => !here.includes(id));
    assert.ok(arrived.length <= 2);
    for (const id of arrived) assert.ok(HUMANS.includes(id) && state.threads[state.scenario.threadId].members.includes(id));
    if (arrived.length) arrivedIn += 1;
    assert.deepEqual(state.pairs, pairs, 'a hype post costs nobody anything');
    assert.equal(state.rumors.length, 0);
  }
  assert.ok(arrivedIn > 22 && arrivedIn < 58, `people turned up after ${arrivedIn} of 80 posts`);
});

test('postMoment hype: away from the house it is campusRep and nothing else', () => {
  const director = makeDirector();
  const state = director.newGame({ playerId: 'remy', seed: 3 });
  director.startScenario(state, 'pub_night', { present: ['remy', 'juno', 'theo'] });
  const moment = momentOf(director, state, 'hype');
  const here = [...state.scenario.present];
  const out = director.postMoment(state, moment.id);
  assert.deepEqual(ofType(out, 'world')[0].deltas, { campusRep: 2 });
  assert.deepEqual(state.scenario.present, here);
  assert.equal(ofType(out, 'feed')[0].item.scene.venueId, 'pub');
});

test('postMoment hype: posted the morning after, it still counts, and still shows where it was taken', () => {
  const director = makeDirector();
  const state = hostedNight(director, { seed: 6 });
  const moment = momentOf(director, state, 'hype');
  playNight(director, state);
  assert.equal(state.scenario, null);
  const { campusRep, houseHeat } = state.world;
  const out = director.postMoment(state, moment.id, { kind: 'post' });
  assert.equal(state.world.campusRep, campusRep + 2);
  assert.equal(state.world.houseHeat, houseHeat);
  assert.equal(ofType(out, 'feed')[0].item.scene.venueId, 'home');
});

test('postMoment wholesome: trust +3 with everyone in it, and nothing else', () => {
  const director = makeDirector();
  const state = hostedNight(director);
  setPair(director, state, 'remy', 'juno', { trust: 60 });
  setPair(director, state, 'remy', 'theo', { trust: 50 });
  const moment = momentOf(director, state, 'wholesome', ['juno', 'theo']);
  const world = clone(state.world);
  const tension = [pair(state, 'remy', 'juno').tension, pair(state, 'remy', 'theo').tension];
  const out = director.postMoment(state, moment.id);
  assert.deepEqual([pair(state, 'remy', 'juno').trust, pair(state, 'remy', 'theo').trust], [63, 53]);
  assert.deepEqual([pair(state, 'remy', 'juno').tension, pair(state, 'remy', 'theo').tension], tension);
  assert.deepEqual(state.world, world);
  assert.equal(state.rumors.length, 0);
  assert.deepEqual(ofType(out, 'world'), []);
});

test('postMoment embarrassing: tension with the people in it, and a rumour about them is born', () => {
  const director = makeDirector();
  const state = hostedNight(director);
  setPair(director, state, 'remy', 'juno', { trust: 60, tension: 5 });
  setPair(director, state, 'remy', 'theo', { trust: 50, tension: 0 });
  const moment = momentOf(director, state, 'embarrassing', ['juno', 'theo', 'biscuit']);
  const drama = state.world.drama;
  director.postMoment(state, moment.id, { kind: 'post' });

  assert.deepEqual([pair(state, 'remy', 'juno').tension, pair(state, 'remy', 'theo').tension], [9, 4]);
  assert.deepEqual([pair(state, 'remy', 'juno').trust, pair(state, 'remy', 'theo').trust], [60, 50]);
  assert.equal(state.rumors.length, 1);
  const [rumor] = state.rumors;
  assert.equal(rumor.text, 'Remy posted "the embarrassing one" for everyone to see');
  assert.deepEqual(rumor.about, ['juno', 'theo'], 'about the people in it, not the dog');
  assert.ok(rumor.valence < 0);
  assert.equal(rumor.juicy, 2);
  assert.deepEqual(rumor.knownBy.remy, { from: null, day: 0 });
  const item = state.feed.at(-1);
  for (const id of Object.keys(rumor.knownBy)) assert.ok(id === 'remy' || item.likes.includes(id), `${id} saw it go up`);
  assert.equal(Object.keys(rumor.knownBy).some((id) => rumor.about.includes(id)), false);
  assert.ok(state.world.drama >= drama + 2, 'a rumour is drama');
  assert.equal(director.view(state).rumors[0].id, rumor.id);
});

test('postMoment embarrassing: it gets more likes than the same post would have otherwise', () => {
  const director = makeDirector();
  const likesFor = (risk, seed) => {
    const state = hostedNight(director, { seed });
    const moment = momentOf(director, state, risk);
    director.postMoment(state, moment.id, { kind: 'post' });
    const item = state.feed.at(-1);
    playNight(director, state);
    director.nextDay(state);
    return item.likes.length;
  };
  let [embarrassing, wholesome] = [0, 0];
  for (let seed = 1; seed <= 30; seed++) {
    const [more, fewer] = [likesFor('embarrassing', seed), likesFor('wholesome', seed)];
    assert.ok(more >= fewer, `seed ${seed}: ${more} vs ${fewer}`);
    embarrassing += more;
    wholesome += fewer;
  }
  assert.ok(embarrassing > wholesome * 1.2, `${embarrassing} likes against ${wholesome}`);
});

test('postMoment embarrassing: a moment with only the dog in it starts no rumour', () => {
  const director = makeDirector();
  const state = hostedNight(director);
  const moment = momentOf(director, state, 'embarrassing', ['biscuit']);
  director.postMoment(state, moment.id);
  assert.equal(state.rumors.length, 0);
});

test('postMoment: a moment a beat handed out can be posted, and then it is gone from the view', () => {
  const director = makeDirector();
  const state = hostedNight(director);
  const [{ moment }] = ofType(play(director, state, 'hp_pool_shoe'), 'moment');
  assert.equal(director.view(state).feed.moments.length, 1);
  const out = director.postMoment(state, moment.id);
  assert.equal(ofType(out, 'feed')[0].item.caption, moment.caption);
  assert.deepEqual(ofType(out, 'feed')[0].item.with, moment.about);
  assert.deepEqual(director.view(state).feed.moments, []);
  assert.ok(director.view(state).feed.stories.some((item) => item.caption === moment.caption));
});

// --- everyone else ---------------------------------------------------------------------------------

// A post that went up this morning: what is under it at once, and after each slot of the next three days.
function watched(seed, options = {}) {
  const director = makeDirector();
  const state = director.newGame({ playerId: 'remy', seed });
  const item = posted(director, state, options);
  const sizes = [];
  const outputs = [];
  const note = () => sizes.push({ likes: [...item.likes], comments: item.comments.map((comment) => ({ ...comment })) });
  outputs.push(...inRun(director, state, (run) => growFeed(run)).out);
  note();
  for (let n = 0; n < 12; n++) {
    outputs.push(...director.passTime(state));
    note();
  }
  return { director, state, item, sizes, outputs };
}

test('the feed on its own: likes and comments arrive with time, never leave, and stop after two days', () => {
  let grew = 0;
  for (let seed = 1; seed <= 25; seed++) {
    const { sizes } = watched(seed);
    for (let n = 1; n < sizes.length; n++) {
      assert.deepEqual(sizes[n].likes.slice(0, sizes[n - 1].likes.length), sizes[n - 1].likes, `seed ${seed}: likes only ever get added`);
      assert.deepEqual(sizes[n].comments.slice(0, sizes[n - 1].comments.length), sizes[n - 1].comments, `seed ${seed}: comments only ever get added`);
    }
    if (sizes.at(-1).likes.length > sizes[0].likes.length) grew += 1;
    // By the next morning everything that was coming has come.
    assert.deepEqual(sizes.at(-1), sizes[4], `seed ${seed}: nothing new after the first day`);
    assert.ok(sizes.at(-1).likes.length > 0, `seed ${seed}: somebody likes it`);
  }
  assert.ok(grew > 17, `likes kept arriving after the first moment in ${grew} of 25 saves`);
});

test('the feed on its own: it is silent, and the player and the poster are never among the likes', () => {
  for (let seed = 1; seed <= 25; seed++) {
    const { item, outputs, state } = watched(seed);
    assert.deepEqual(ofType(outputs, 'feed_update'), []);
    assert.equal(item.likes.includes('remy'), false, 'the player only likes what the player likes');
    assert.equal(item.likes.includes(item.from), false);
    assert.equal(new Set(item.likes).size, item.likes.length);
    assert.equal(item.comments.some((comment) => comment.from === 'remy' || comment.from === item.from), false);
    assert.equal(item.seen, false, 'and nobody has looked at it for the player');
    assert.ok(item.likes.every((id) => HUMANS.includes(id)));
    assert.equal(state.feed.includes(item), true);
  }
});

test('the feed on its own: at most three comments from other people, each a line from the table, no two alike', () => {
  let commented = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const { director, state, item } = watched(seed, { withIds: ['juno', 'milo', 'nico', 'ivy', 'dex'] });
    assert.ok(item.comments.length <= 3, `seed ${seed}: ${item.comments.length} comments`);
    assert.equal(new Set(item.comments.map((comment) => comment.from)).size, item.comments.length, 'one each');
    for (const comment of item.comments) {
      assert.deepEqual(Object.keys(comment), ['from', 'text']);
      assert.ok(styledAll(director, state, comment.from, lines.feed.npc, { roles: { a: item.from } }).includes(comment.text), comment.text);
    }
    const which = item.comments.map((comment) => styledAll(director, state, comment.from, lines.feed.npc).indexOf(comment.text));
    assert.equal(new Set(which).size, which.length, `seed ${seed}: the same line twice under one post`);
    if (item.comments.length) commented += 1;
  }
  assert.ok(commented > 30, `somebody commented in ${commented} of 60 saves`);
});

test('the feed on its own: the poster\'s own crowd likes it more than the other crew does', () => {
  const tally = { near: 0, far: 0 };
  const crowd = { near: ['olive', 'pax', 'juno', 'dex', 'milo', 'sam_home', 'nico', 'ivy'], far: ['wren', 'lark', 'sam_dex', 'kit'] };
  for (let seed = 1; seed <= 60; seed++) {
    const { item } = watched(seed);
    for (const side of ['near', 'far']) tally[side] += crowd[side].filter((id) => item.likes.includes(id)).length / crowd[side].length;
  }
  assert.ok(tally.near > tally.far * 1.3, `home crew ${tally.near.toFixed(1)} against the other crew ${tally.far.toFixed(1)}`);
});

test('the feed on its own: being in the picture makes a like much more likely', () => {
  let [tagged, untagged] = [0, 0];
  for (let seed = 1; seed <= 80; seed++) {
    tagged += watched(seed, { withIds: ['kit'] }).item.likes.includes('kit') ? 1 : 0;
    untagged += watched(seed).item.likes.includes('kit') ? 1 : 0;
  }
  assert.ok(tagged > untagged + 10, `kit liked ${tagged} posts they were in and ${untagged} they were not`);
});

test('the feed on its own: it does not matter which calls passed the time', () => {
  for (let seed = 1; seed <= 12; seed++) {
    const director = makeDirector();
    const [slow, fast] = [1, 2].map(() => director.newGame({ playerId: 'remy', seed }));
    const items = [slow, fast].map((state) => posted(director, state, { withIds: ['juno', 'kit'] }));
    for (let n = 0; n < 4; n++) director.passTime(slow);
    director.nextDay(fast);
    assert.deepEqual(items[0], items[1], `seed ${seed}`);
    assert.deepEqual(slow, fast, `seed ${seed}: the saves agree`);
  }
});

test('the feed on its own: the dice are not touched, and catching up twice changes nothing', () => {
  const director = makeDirector();
  const state = director.newGame({ playerId: 'remy', seed: 8 });
  const item = posted(director, state);
  const rng = state.rng;
  inRun(director, state, (run) => growFeed(run));
  assert.equal(state.rng, rng);
  assert.ok(item.likes.length > 0, 'the first likes are in at once');
  const once = clone(state);
  const { out } = inRun(director, state, (run) => growFeed(run));
  assert.deepEqual(out, []);
  assert.deepEqual(state, once);
});

test('the feed on its own: what the player does to a post does not change what everyone else does', () => {
  const director = makeDirector();
  const [left, right] = [1, 2].map(() => director.newGame({ playerId: 'remy', seed: 14 }));
  const [a, b] = [left, right].map((state) => posted(director, state));
  director.feedLike(right, b.id);
  director.nextDay(left);
  director.nextDay(right);
  assert.deepEqual(b.likes.filter((id) => id !== 'remy').sort(), [...a.likes].sort());
});

test('the feed on its own: posts made during a night collect likes as the night goes on', () => {
  const director = makeDirector();
  const state = hostedNight(director, { seed: 5 });
  play(director, state, 'hp_aux_war');
  const item = state.feed.at(-1);
  assert.deepEqual(item.likes, [], 'nothing yet: the beat was only just played');
  playNight(director, state);
  assert.ok(item.likes.length > 0);
});

// --- determinism -----------------------------------------------------------------------------------

function feedScript(director, state, viaJson) {
  const outputs = [];
  let save = state;
  const step = (work) => {
    if (viaJson) save = JSON.parse(JSON.stringify(save));
    outputs.push(work(save));
  };
  step((s) => director.startScenario(s, 'house_party', { present: ['remy', 'olive', 'pax', 'juno', 'theo', 'dex', 'biscuit'] }));
  step((s) => play(director, s, 'hp_aux_war'));
  step((s) => play(director, s, 'hp_pool_shoe'));
  step((s) => director.feedLike(s, s.feed.at(-1).id));
  step((s) => director.feedComment(s, s.feed.at(-1).id, { quickId: 'tease' }));
  step((s) => director.feedComment(s, s.feed.at(-1).id, { text: 'i need this on a shirt' }));
  step((s) => director.postMoment(s, s.moments.at(-1).id, { kind: 'post' }));
  for (const risk of ['hype', 'wholesome']) {
    step((s) => inRun(director, s, (run) => addMoment(run, { caption: `the ${risk} one`, about: ['juno'], risk })).out);
    step((s) => director.postMoment(s, s.moments.at(-1).id));
  }
  step((s) => playNight(director, s));
  step((s) => director.passTime(s));
  step((s) => director.markRead(s, 'feed'));
  step((s) => director.nextDay(s));
  return { outputs, save };
}

test('feed: the same seed and the same taps give the same feed', () => {
  const director = makeDirector();
  const one = feedScript(director, director.newGame({ playerId: 'remy', seed: 31 }), false);
  const two = feedScript(director, director.newGame({ playerId: 'remy', seed: 31 }), false);
  assert.deepEqual(two.outputs, one.outputs);
  assert.deepEqual(two.save, one.save);
  assert.ok(one.save.feed.some((item) => item.likes.length > 0));
  const other = feedScript(director, director.newGame({ playerId: 'remy', seed: 32 }), false);
  assert.notDeepEqual(other.save.feed, one.save.feed);
});

test('feed: a save sent through JSON between every call behaves the same', () => {
  const director = makeDirector();
  const plain = feedScript(director, director.newGame({ playerId: 'remy', seed: 31 }), false);
  const json = feedScript(director, director.newGame({ playerId: 'remy', seed: 31 }), true);
  assert.deepEqual(json.outputs, plain.outputs);
  assert.deepEqual(json.save, plain.save);
});
