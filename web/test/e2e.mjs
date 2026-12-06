#!/usr/bin/env node
// Knight House, end to end: plays the web prototype in Chromium the way a person would, and fails loudly.
//
//   NODE_PATH=$(npm root -g) node web/test/e2e.mjs [--root <content root>] [--shots <dir>] [--headed]
//
// It starts its own server (server/director-server.mjs) on a free port with a temporary saves folder,
// on the content in --root, else $KH_CONTENT_ROOT, else this repo, and then, at 1440 x 900:
//   a new game as a resident who does not own the house; "Throw a party" opens Invites; a party planned
//   in Invites (extras on), RSVPs arriving across pass-time, a banner and a home-screen notification
//   that open the right thread in Chat; quick replies and free text in Chat; People and a person page;
//   the party started from Invites and run by the night panel, Next and options all night long; beer
//   pong (a real throw, then played to a result through its debug handle) and the DJ booth for a short
//   set, with what the night made of each; undo; a reload in the middle of the night; liking,
//   commenting, posting a moment and watching a story in Feed; and a second game as the house owner.
// Then a shorter tour at 1100 x 700 and at 390 x 844 (the phone as a slide-over).
//
// After every step: no console errors or warnings, no failed requests, no "{", "undefined", "NaN" or
// "[object Object]" in the page's text, the page's view equal to the server's, the Chat badge equal to
// the view's unread count (and the phone button's count equal to the badges), and the meters on the
// night panel equal to the view's world. Screenshots of every major screen go to --shots.
// Exit code 0 when everything passed, 1 on any failure, 2 when it could not run at all.

import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, rm, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DEFAULT_SHOTS = path.join(os.tmpdir(), 'kh-e2e-shots');

// ---------------------------------------------------------------------------------------------- args

function parseArgs(argv) {
  const out = { root: null, shots: null, headed: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--root') out.root = argv[++i];
    else if (a === '--shots') out.shots = argv[++i];
    else if (a === '--headed') out.headed = true;
    else if (a === '--help' || a === '-h') {
      console.log('usage: NODE_PATH=$(npm root -g) node web/test/e2e.mjs [--root <content root>] [--shots <dir>] [--headed]');
      process.exit(0);
    } else {
      console.error(`e2e: unknown argument ${a}`);
      process.exit(2);
    }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const contentRoot = path.resolve(args.root ?? process.env.KH_CONTENT_ROOT ?? REPO);
const shotsDir = path.resolve(args.shots ?? DEFAULT_SHOTS);

let chromium;
try {
  ({ chromium } = createRequire(import.meta.url)('playwright'));
} catch {
  console.error('e2e: playwright is not installed where Node can find it. Run it as NODE_PATH=$(npm root -g) node web/test/e2e.mjs');
  process.exit(2);
}

// ------------------------------------------------------------------------------------------ reporting

const failures = [];
let stepName = 'start';
let shotNo = 0;
const t0 = Date.now();

const elapsed = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`;
const log = (...a) => console.log(`[${elapsed()}]`, ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function failSoft(message) {
  const line = `${stepName}: ${message}`;
  failures.push(line);
  console.log(`  ✗ FAIL ${line}`);
}

class E2EError extends Error {}
function expect(condition, message) {
  if (!condition) throw new E2EError(message);
}

// ------------------------------------------------------------------------------------------- server

let server = null;
let savesDir = null;

async function startServer() {
  savesDir = await mkdtemp(path.join(os.tmpdir(), 'kh-e2e-saves-'));
  const script = path.join(REPO, 'server', 'director-server.mjs');
  const child = spawn(process.execPath, [script, '--port', '0', '--saves', savesDir, '--root', contentRoot, '--no-open'], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env },
  });
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  const base = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`the server did not start in 20 s\n${out}${err}`)), 20000);
    const poll = setInterval(() => {
      const m = /(http:\/\/127\.0\.0\.1:\d+)/.exec(out);
      if (m) {
        clearInterval(poll);
        clearTimeout(timer);
        resolve(m[1]);
      }
    }, 50);
    child.on('exit', (code) => {
      clearInterval(poll);
      clearTimeout(timer);
      reject(new Error(`the server exited with code ${code} before it was ready\n${out}${err}`));
    });
  });
  server = { child, base, logs: () => out + err };
  return base;
}

async function stopServer() {
  if (server?.child && server.child.exitCode === null) {
    server.child.kill('SIGTERM');
    await new Promise((r) => {
      const t = setTimeout(() => { server.child.kill('SIGKILL'); r(); }, 3000);
      server.child.once('exit', () => { clearTimeout(t); r(); });
    });
  }
  if (savesDir) await rm(savesDir, { recursive: true, force: true }).catch(() => {});
}

async function api(pathname) {
  const res = await fetch(server.base + pathname, { headers: { Accept: 'application/json' } });
  return res.json();
}

// ------------------------------------------------------------------------------------------ the page

const BAD_TEXT = ['{', 'undefined', 'NaN', '[object Object]'];
const METER_KEYS = { Energy: 'partyEnergy', 'House heat': 'houseHeat', Mess: 'mess', 'Campus rep': 'campusRep', Drama: 'drama' };

function watchPage(page) {
  const w = { problems: [], minigame: [], navigating: false };
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') w.problems.push(`console ${m.type()}: ${m.text()}`);
  });
  page.on('pageerror', (e) => w.problems.push(`uncaught: ${e.message}`));
  page.on('requestfailed', (r) => {
    const why = r.failure()?.errorText ?? 'failed';
    // The event stream is cut on purpose when the page reloads.
    if (why.includes('ERR_ABORTED') && (r.url().endsWith('/api/stream') || w.navigating)) return;
    w.problems.push(`request failed: ${r.method()} ${r.url()} (${why})`);
  });
  page.on('response', (r) => {
    if (r.status() >= 400) w.problems.push(`HTTP ${r.status()} on ${r.request().method()} ${r.url()}`);
  });
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/api/minigame')) {
      try {
        w.minigame.push(JSON.parse(r.postData() ?? '{}').event);
      } catch {
        w.minigame.push(null);
      }
    }
  });
  return w;
}

// What the page shows, read in the page.
function collect() {
  const kh = window.__kh;
  const view = kh?.client?.view ?? null;
  const attrs = [];
  for (const el of document.querySelectorAll('[aria-label], [title], [placeholder], [alt]')) {
    for (const a of ['aria-label', 'title', 'placeholder', 'alt']) {
      const v = el.getAttribute(a);
      if (v) attrs.push(v);
    }
  }
  const badge = (tile) => {
    const b = tile.querySelector('.kp-badge');
    if (!b || b.hidden) return 0;
    return b.textContent === '99+' ? 100 : Number(b.textContent);
  };
  const tiles = [...document.querySelectorAll('.kp-tile')].map((t) => ({ app: t.dataset.app, badge: badge(t) }));
  const count = document.querySelector('.ks-count');
  const meters = [...document.querySelectorAll('.kn [role="meter"]')].map((m) => {
    const b = m.querySelector('.kn-meter-top b');
    return {
      label: m.getAttribute('aria-label'),
      now: Number(m.getAttribute('aria-valuenow')),
      width: m.querySelector('.kn-bar i')?.style.width ?? '',
      shown: b ? b.lastChild?.textContent ?? '' : '',
    };
  });
  return {
    rev: kh?.client?.rev ?? null,
    started: kh?.client?.started ?? false,
    screen: kh?.screen ?? null,
    view,
    text: document.body.innerText,
    attrs,
    tiles,
    count: count ? { hidden: count.hidden, text: count.textContent } : null,
    meters,
    gameVisible: Boolean(document.querySelector('.ks-game') && !document.querySelector('.ks-game').hidden),
  };
}

async function settle(page, { quiet = 450, timeout = 20000 } = {}) {
  const start = Date.now();
  let lastKey = null;
  let since = 0;
  while (Date.now() - start < timeout) {
    const state = await api('/api/state');
    const s = await page.evaluate(() => ({ rev: window.__kh?.client?.rev ?? null, busy: Boolean(window.__kh?.night?.busy) }));
    const key = `${state.rev}|${s.rev}|${s.busy}`;
    if (state.rev === s.rev && !s.busy) {
      if (key !== lastKey) {
        lastKey = key;
        since = Date.now();
      } else if (Date.now() - since >= quiet) {
        return state;
      }
    } else {
      lastKey = null;
    }
    await sleep(90);
  }
  throw new E2EError('the page never caught up with the server (revisions differ or a call never finished)');
}

// The checks after every step. They record failures and carry on, so one bad label does not hide the rest.
async function verify(ctx, label) {
  const { page, watch } = ctx;
  const prev = stepName;
  stepName = label;
  let server;
  try {
    server = await settle(page);
  } catch (error) {
    failSoft(error.message);
    stepName = prev;
    return null;
  }
  const s = await page.evaluate(collect);
  for (const p of watch.problems.splice(0)) failSoft(p);
  for (const bad of BAD_TEXT) {
    const at = s.text.indexOf(bad);
    if (at >= 0) failSoft(`the page shows "${bad}": …${s.text.slice(Math.max(0, at - 60), at + 40).replace(/\s+/g, ' ')}…`);
    const attr = s.attrs.find((a) => a.includes(bad));
    if (attr) failSoft(`an attribute says "${bad}": ${attr.slice(0, 120)}`);
  }
  if (s.started) {
    if (JSON.stringify(s.view) !== JSON.stringify(server.view)) failSoft(`the page's view (rev ${s.rev}) is not the server's (rev ${server.rev})`);
    const view = s.view;
    const unread = (view?.threads ?? []).reduce((n, t) => n + Math.max(0, Number(t.unread) || 0), 0);
    const chat = s.tiles.find((t) => t.app === 'chat');
    if (s.gameVisible && chat && chat.badge !== Math.min(unread, 100)) failSoft(`the Chat badge says ${chat.badge}, the view has ${unread} unread`);
    if (s.gameVisible && s.count) {
      const sum = s.tiles.reduce((n, t) => n + t.badge, 0);
      const shown = s.count.hidden ? 0 : s.count.text === '99+' ? 100 : Number(s.count.text);
      if (shown !== Math.min(sum, 100) && !(sum > 99 && shown === 100)) failSoft(`the phone button says ${shown}, the app badges add up to ${sum}`);
    }
    if (s.gameVisible) {
      if (!s.meters.length) failSoft('no meters on the night panel');
      for (const m of s.meters) {
        const key = METER_KEYS[m.label];
        if (!key) {
          failSoft(`a meter nobody knows: ${m.label}`);
          continue;
        }
        const want = Math.max(0, Math.min(100, Math.round(Number(view.world?.[key]) || 0)));
        if (m.now !== want || m.shown !== String(want) || m.width !== `${want}%`) failSoft(`the ${m.label} meter shows ${m.shown} (${m.now}, ${m.width}), the view says ${want}`);
      }
    }
  }
  stepName = prev;
  console.log(`  ✓ ${label}`);
  return s;
}

async function shot(ctx, name) {
  shotNo += 1;
  const file = path.join(shotsDir, `${String(shotNo).padStart(2, '0')}-${ctx.tag}-${name}.png`);
  await ctx.page.screenshot({ path: file });
  return file;
}

const view = (ctx) => ctx.page.evaluate(() => window.__kh?.client?.view ?? null);
const visible = async (page, selector) => (await page.locator(selector).count()) > 0 && page.locator(selector).first().isVisible();

// ------------------------------------------------------------------------------------- the phone

async function isNarrow(ctx) {
  return ctx.page.evaluate(() => matchMedia('(max-width: 959px)').matches);
}

async function showPhone(ctx) {
  if (await isNarrow(ctx)) {
    const open = await ctx.page.evaluate(() => window.__kh.phoneOpen);
    if (!open) {
      await ctx.page.click('.ks-phone-toggle');
      await ctx.page.waitForSelector('.ks-phone-wrap.ks-open');
      await sleep(350);
    }
  }
}

async function hidePhone(ctx) {
  if (await isNarrow(ctx)) {
    const open = await ctx.page.evaluate(() => window.__kh.phoneOpen);
    if (open) {
      await ctx.page.keyboard.press('Escape');
      await ctx.page.keyboard.press('Escape');
      await ctx.page.keyboard.press('Escape');
      await sleep(350);
      if (await ctx.page.evaluate(() => window.__kh.phoneOpen)) await ctx.page.click('.ks-phone-close, .kp-nav-btn[aria-label="Put the phone away"]');
      await sleep(300);
    }
  }
}

async function phoneHome(ctx) {
  await showPhone(ctx);
  if (await ctx.page.evaluate(() => window.__kh.phone.currentApp !== null)) {
    await ctx.page.click('.kp-pill');
    await sleep(250);
  }
}

async function openApp(ctx, id) {
  await phoneHome(ctx);
  await ctx.page.click(`.kp-tile[data-app="${id}"]`);
  await ctx.page.waitForSelector(`.kp-app-root .kh-${id}`);
  await sleep(300);
  expect(await ctx.page.evaluate(() => window.__kh.phone.currentApp) === id, `the ${id} app did not open`);
}

const chatThreadOnScreen = (ctx) => ctx.page.evaluate(() => {
  const name = document.querySelector('.kh-chat .kc-who-name');
  const input = document.querySelector('.kh-chat .kc-input');
  return input && input.getClientRects().length ? name?.textContent ?? '' : null;
});

// --------------------------------------------------------------------------------------- the night

async function nightState(ctx) {
  return ctx.page.evaluate(() => {
    const v = window.__kh.client.view;
    return v?.scenario ? { beat: v.scenario.beat, total: v.scenario.beatsTotal, choice: v.scenario.choice, minis: v.scenario.minis, hosted: v.scenario.hosted, id: v.scenario.id } : null;
  });
}

// Next, or an option: preferred option ids first, else by click and by number key in turn.
let pickCount = 0;
async function step(ctx, prefer = []) {
  const n = await nightState(ctx);
  if (!n) return false;
  if (n.choice) {
    const opts = n.choice.options;
    let i = opts.findIndex((o) => prefer.includes(o.id));
    if (i < 0) i = pickCount % opts.length === 1 && opts.length > 1 ? 1 : 0;
    pickCount += 1;
    if (pickCount % 2 === 0 && i < 9) {
      await ctx.page.locator('body').focus().catch(() => {});
      await ctx.page.evaluate(() => document.activeElement?.blur?.());
      await ctx.page.keyboard.press(String(i + 1));
    } else {
      await ctx.page.click(`.kn-option[data-key="opt:${opts[i].id}"]`);
    }
  } else if (pickCount % 3 === 2) {
    await ctx.page.evaluate(() => document.activeElement?.blur?.());
    await ctx.page.keyboard.press('Space');
    pickCount += 1;
  } else {
    await ctx.page.click('.kn-next');
    pickCount += 1;
  }
  return true;
}

// ---------------------------------------------------------------------------------------- mini-games

async function playBeerPong(ctx) {
  const { page } = ctx;
  const before = ctx.watch.minigame.length;
  const n = await nightState(ctx);
  const offered = (n.minis ?? []).find((m) => m.game === 'beer_pong');
  await page.click('.kn-house-mini[data-key="mini:beer_pong"]');
  await page.waitForSelector('.kh-mini[data-game="beer_pong"]');
  expect(await page.evaluate(() => [...document.body.children].every((c) => c.classList.contains('kh-mini') || c.inert || c.tagName === 'SCRIPT' || c.tagName === 'NOSCRIPT')), 'the page behind the beer pong overlay is not inert');
  if (await visible(page, '.kh-mini-card')) {
    await sleep(350);
    await shot(ctx, 'beer-pong-lobby');
    await verify(ctx, 'beer pong: the lobby');
    // Doubles when there are enough people, and the start button.
    if (await page.locator('.kh-mini-seg button:has-text("2 v 2")').isEnabled()) await page.click('.kh-mini-seg button:has-text("2 v 2")');
    await page.click('.kh-mini-btn-primary:has-text("Rack")');
  } else {
    expect(offered && offered.with.length >= 3, 'beer pong skipped the lobby without an offer that names everybody');
  }
  await page.waitForSelector('.kh-mini .kh-bp');
  await sleep(700);
  await shot(ctx, 'beer-pong-table');
  // One real throw from the keyboard: hold space, let go.
  await page.focus('.kh-bp');
  await page.keyboard.down('Space');
  await sleep(380);
  await page.keyboard.up('Space');
  await page.waitForFunction(() => (window.__kh.mini?.handle?.getState?.().ui?.shotEvents ?? 0) >= 1, null, { timeout: 8000 });
  await sleep(300);
  // The rest through the debug handle.
  await page.evaluate(() => window.__kh.mini.handle.debug.playToEnd());
  await page.waitForSelector('.kh-bp-end:not([hidden])');
  await sleep(500);
  await shot(ctx, 'beer-pong-result');
  await page.click('.kh-bp-done');
  await page.waitForSelector('.kh-mini-summary');
  await sleep(450);
  await shot(ctx, 'beer-pong-summary');
  const sent = ctx.watch.minigame.slice(before);
  const result = sent.find((e) => e?.game === 'beer_pong' && e.type === 'result');
  expect(result, 'beer pong sent no result to the night');
  expect(typeof result.won === 'boolean' && Number.isInteger(result.cupsLeft) && Array.isArray(result.opponentIds) && result.opponentIds.length >= 1, `beer pong's result is malformed: ${JSON.stringify(result)}`);
  const h = result.highlights ?? {};
  expect(['bounces', 'ballsBack', 'streak'].every((k) => Number.isInteger(h[k])) && typeof h.redemption === 'boolean', `beer pong's highlights are malformed: ${JSON.stringify(h)}`);
  if (offered && offered.with.length >= 3) {
    expect(result.partnerId === offered.with[0] && offered.with.slice(1, 3).every((id) => result.opponentIds.includes(id)), 'beer pong did not play the people the offer named');
  }
  expect(await page.evaluate(() => document.querySelector('.kh-mini-summary h2')?.textContent.length > 5), 'the beer pong summary has no headline');
  await verify(ctx, 'beer pong: what the night made of it');
  await page.click('.kh-mini-btn-primary:has-text("Back to the party")');
  await page.waitForFunction(() => !document.querySelector('.kh-mini') && !window.__kh.mini);
  expect(await page.evaluate(() => ![...document.body.children].some((c) => c.inert)), 'the page stayed inert after beer pong');
  const left = await nightState(ctx);
  if (offered) expect(!(left?.minis ?? []).some((m) => m.game === 'beer_pong'), 'the beer pong offer was not used up');
  await verify(ctx, 'beer pong: back at the party');
}

async function playDj(ctx) {
  const { page } = ctx;
  const before = ctx.watch.minigame.length;
  await page.click('.kn-house-mini[data-key="mini:dj_booth"]');
  await page.waitForSelector('.kh-mini[data-game="dj_booth"] .kh-dj');
  await sleep(500);
  // A short set: a track on deck A, crossfader on A, play, then let the booth run.
  await page.click('.kh-dj [data-track="citrus-circuit"]').catch(() => {});
  await page.evaluate(() => {
    const m = window.__kh.mini.handle.model;
    m.load('A', 'citrus-circuit');
    m.setCrossfader(-1);
    m.play('A');
  });
  await sleep(1200);
  await page.evaluate(() => window.__kh.mini.handle.model.step(11)); // past the booth's ten-second tick
  await sleep(900);
  await page.evaluate(() => window.__kh.mini.handle.model.step(6));
  await sleep(6200); // the bridge holds a second tick for five seconds
  await shot(ctx, 'dj-booth');
  await verify(ctx, 'the DJ booth mid-set');
  await page.keyboard.press('Escape');
  await page.waitForSelector('.kh-mini-summary');
  await sleep(450);
  await shot(ctx, 'dj-summary');
  const sent = ctx.watch.minigame.slice(before);
  const ticks = sent.filter((e) => e?.game === 'dj_booth' && e.type === 'tick');
  const end = sent.find((e) => e?.game === 'dj_booth' && e.type === 'set_end');
  expect(ticks.length >= 1 && ticks.every((t) => Number.isFinite(t.energy) && Number.isFinite(t.noiseDb)), `the DJ booth sent no usable tick: ${JSON.stringify(ticks)}`);
  expect(end && Number.isFinite(end.avgEnergy) && Number.isFinite(end.peakEnergy) && Number.isInteger(end.trainwrecks), `the DJ booth sent no set_end: ${JSON.stringify(sent)}`);
  await verify(ctx, 'the DJ booth: what the night made of it');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('.kh-mini') && !window.__kh.mini);
  await verify(ctx, 'the DJ booth: back at the party');
}

// -------------------------------------------------------------------------------------------- chat

// A quick reply wherever one is waiting; true when one was answered.
async function answerQuickReply(ctx) {
  const v = await view(ctx);
  for (const t of v.threads ?? []) {
    const m = [...(t.messages ?? [])].reverse().find((x) => x.replies?.length && !x.answered && x.from !== v.player.id);
    if (!m) continue;
    await openApp(ctx, 'chat');
    await ctx.page.click(`.kh-chat [data-thread="${t.id}"]`);
    await ctx.page.waitForSelector(`.kh-chat [data-reply][data-message="${m.id}"]`, { timeout: 15000 });
    await sleep(300);
    await shot(ctx, 'chat-quick-reply');
    const reply = m.replies[0];
    await ctx.page.click(`.kh-chat [data-reply="${reply.id}"][data-message="${m.id}"]`);
    await verify(ctx, `chat: quick reply "${reply.label}"`);
    const after = (await view(ctx)).threads.find((x) => x.id === t.id);
    const answered = after?.messages.find((x) => x.id === m.id)?.answered;
    expect(answered === reply.id, `the quick reply did not land (answered: ${answered})`);
    expect(after.messages.some((x) => x.from === v.player.id && x.text === reply.label), 'the quick reply is not in the thread as your message');
    return true;
  }
  return false;
}

async function sendFreeText(ctx, threadId, text) {
  await openApp(ctx, 'chat');
  await ctx.page.click(`.kh-chat [data-thread="${threadId}"]`);
  await ctx.page.waitForSelector('.kh-chat .kc-input');
  await ctx.page.fill('.kh-chat .kc-input', text);
  await ctx.page.keyboard.press('Enter');
  await verify(ctx, `chat: free text in ${threadId}`);
  const v = await view(ctx);
  const t = v.threads.find((x) => x.id === threadId);
  expect(t?.messages.some((m) => m.from === v.player.id && m.text === text), `the free text did not reach ${threadId}`);
  await sleep(2500); // a reply comes in with typing dots
  await shot(ctx, 'chat-thread');
  await verify(ctx, 'chat: after the replies');
}

// --------------------------------------------------------------------------------------------- feed

async function feedRound(ctx) {
  const { page } = ctx;
  await openApp(ctx, 'feed');
  await sleep(500);
  await shot(ctx, 'feed');
  await verify(ctx, 'feed: open');
  let v = await view(ctx);
  const me = v.player.id;
  // Like, quick comment and free comment on someone else's post.
  let post = v.feed.posts.find((p) => !p.liked && p.from !== me);
  for (let i = 0; !post && i < 8; i++) {
    await page.click('.kn [data-key="pass"]');
    await verify(ctx, 'pass time, looking for a post in Feed');
    v = await view(ctx);
    post = v.feed.posts.find((p) => !p.liked && p.from !== me);
  }
  expect(post, 'the feed has no post to like');
  await page.click(`.kh-feed [data-like="${post.id}"]`);
  await verify(ctx, 'feed: like');
  v = await view(ctx);
  expect(v.feed.posts.find((p) => p.id === post.id)?.liked === true, 'the like did not land');
  const quick = v.feed.quickComments[0];
  await page.click(`.kh-feed [data-quick="${quick.id}"][data-item="${post.id}"]`);
  await verify(ctx, `feed: quick comment "${quick.label}"`);
  v = await view(ctx);
  expect(v.feed.posts.find((p) => p.id === post.id)?.comments.some((c) => c.from === me && c.text === quick.label), 'the quick comment did not land');
  const typed = 'this is the most this house has ever been photographed';
  await page.fill(`.kh-feed input[data-item="${post.id}"]`, typed);
  await page.keyboard.press('Enter');
  await verify(ctx, 'feed: free comment');
  v = await view(ctx);
  expect(v.feed.posts.find((p) => p.id === post.id)?.comments.some((c) => c.from === me && c.text === typed), 'the free comment did not land');
  await shot(ctx, 'feed-commented');
  // A moment, posted to the story.
  if (v.feed.moments.length) {
    const moment = v.feed.moments[0];
    await page.click(`.kh-feed [data-moment="${moment.id}"]`);
    await page.waitForSelector('.kh-feed [data-post="story"]');
    await sleep(350);
    await shot(ctx, 'feed-moment-sheet');
    await page.click('.kh-feed [data-post="story"]');
    await verify(ctx, 'feed: post a moment');
    v = await view(ctx);
    expect(!v.feed.moments.some((m) => m.id === moment.id), 'the moment is still waiting after posting it');
    expect(v.feed.stories.some((s) => s.from === me), 'the moment is not on your story');
  } else {
    failSoft('there was no moment to post after a whole house party');
  }
  // Watch a story.
  const story = v.feed.stories.find((s) => s.from !== me) ?? v.feed.stories[0];
  expect(story, 'there is no story to watch');
  await page.click(`.kh-feed [data-story="${story.from}"]`);
  await page.waitForSelector('.kh-feed .kf-viewer');
  await sleep(1600);
  await shot(ctx, 'feed-story');
  await verify(ctx, 'feed: watching a story');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('.kh-feed .kf-viewer'));
  await verify(ctx, 'feed: story closed');
}

// ------------------------------------------------------------------------------------------- invites

async function planParty(ctx, { extras = [] } = {}) {
  const { page } = ctx;
  await page.waitForSelector('.kh-invites [data-key="cta"]');
  await sleep(400);
  await shot(ctx, 'invites-night');
  await verify(ctx, 'invites: the night');
  await page.click('.kh-invites [data-key="step:guests"]');
  await sleep(400);
  await shot(ctx, 'invites-guests');
  await page.click('.kh-invites [data-key="step:setup"]');
  await sleep(300);
  for (const e of extras) {
    const box = page.locator(`.kh-invites [data-key="extra:${e}"]`);
    if (await box.count()) await box.first().click();
  }
  await sleep(300);
  await shot(ctx, 'invites-setup');
  await page.click('.kh-invites [data-key="step:forecast"]');
  await sleep(700);
  await verify(ctx, 'invites: the forecast');
  await shot(ctx, 'invites-forecast');
  const label = await page.locator('.kh-invites [data-key="cta"]').textContent();
  expect(/^Send \d+ invites?$/.test(label.trim()), `the Invites button says "${label}" instead of sending`);
  await page.click('.kh-invites [data-key="cta"]');
  await verify(ctx, 'invites: sent');
  const v = await view(ctx);
  expect(v.party && v.party.status !== 'refused', `the party was not sent: ${JSON.stringify(v.party?.status)}`);
  await page.waitForSelector('.kh-invites [data-key="start"], .kh-invites .ki-counts');
  await sleep(400);
  await shot(ctx, 'invites-status');
  return v.party;
}

async function inviteTilesMatch(ctx) {
  const v = await view(ctx);
  const n = { yes: 0, maybe: 0, no: 0 };
  for (const r of v.party?.rsvps ?? []) n[r.answer] += 1;
  const tiles = await ctx.page.evaluate(() => [...document.querySelectorAll('.kh-invites .ki-tile')].map((t) => t.textContent));
  const nums = tiles.map((t) => Number(/\d+/.exec(t)?.[0] ?? NaN));
  // Going / Maybe / Can't / Waiting
  if (nums.length >= 3 && (nums[0] !== n.yes || nums[1] !== n.maybe || nums[2] !== n.no)) failSoft(`the Invites tiles say ${tiles.join(' | ')}, the view has ${JSON.stringify(n)}`);
  return n;
}

// ----------------------------------------------------------------------------------------- the flow

async function newGame(ctx, playerId, { seed } = {}) {
  const { page } = ctx;
  if (await page.evaluate(() => window.__kh.screen === 'game')) {
    await page.click('.ks-topbar button:has-text("New game")');
  }
  await page.waitForSelector(`.ks-card-pick[data-id="${playerId}"]`);
  await page.click(`.ks-card-pick[data-id="${playerId}"]`);
  if (seed !== undefined) await page.fill('.ks-start-row .ks-input', String(seed));
  await sleep(300); // let the card's selection transition finish before the screenshot
  await shot(ctx, `new-game-${playerId}`);
  const start = page.locator('.ks-start-row .ks-btn-primary');
  await start.click();
  // A game in progress asks for a second click first.
  await page.waitForFunction(() => window.__kh.screen === 'game' || /start over/i.test(document.querySelector('.ks-start-row .ks-btn-primary')?.textContent ?? ''));
  if (await page.evaluate(() => window.__kh.screen !== 'game')) {
    await shot(ctx, `new-game-confirm-${playerId}`);
    await start.click();
  }
  await page.waitForFunction((id) => window.__kh.screen === 'game' && window.__kh.client.view?.player?.id === id, playerId);
  await page.waitForSelector('.kn');
  await sleep(500);
}

async function mainFlow(ctx, ownerId, firstId) {
  const { page } = ctx;
  stepName = 'boot';
  await page.goto(server.base + '/');
  await page.waitForSelector('.ks-card-pick');
  await sleep(300);
  await verify(ctx, 'the new game screen');

  // ---- a new game as a resident
  await newGame(ctx, firstId, { seed: 7 });
  let v = await view(ctx);
  expect(v.player.id === firstId, 'the game did not start as the chosen person');
  await shot(ctx, 'day-1');
  await verify(ctx, `new game as ${v.player.name}`);

  // ---- "Throw a party" opens Invites, and a party gets planned
  await page.click('.kn [data-key="invites"]');
  await page.waitForSelector('.kp-app-root .kh-invites');
  expect(await page.evaluate(() => window.__kh.phone.currentApp) === 'invites', '"Throw a party" did not open Invites');
  const party = await planParty(ctx, { extras: ['beer_pong', 'dj'] });
  log(`party ${party.id} for ${party.plan.date}, ${party.plan.invited.length} invited`);

  // ---- RSVPs across pass-time, a banner that opens the right thread
  let bannerChecked = false;
  let n0 = await inviteTilesMatch(ctx);
  for (let i = 0; i < 3; i++) {
    await page.click('.kn [data-key="pass"]');
    const banner = page.locator('.kp-banners .kp-banner').first();
    let thread = null;
    try {
      await banner.waitFor({ state: 'visible', timeout: 2500 });
      thread = await banner.getAttribute('data-thread');
    } catch { /* no banner this time */ }
    await verify(ctx, `pass time ${i + 1}: RSVPs`);
    const n = await inviteTilesMatch(ctx);
    log(`answers: ${JSON.stringify(n)}`);
    if (i === 0) await shot(ctx, 'rsvps-arriving');
    if (thread && !bannerChecked && (await banner.isVisible().catch(() => false))) {
      await shot(ctx, 'banner');
      await banner.click();
      await page.waitForSelector('.kp-app-root .kh-chat');
      await sleep(600);
      const name = await chatThreadOnScreen(ctx);
      const want = (await view(ctx)).threads.find((t) => t.id === thread)?.name;
      expect(name !== null && name === want, `the banner for ${thread} opened "${name}" instead of "${want}"`);
      await shot(ctx, 'banner-opened-thread');
      await verify(ctx, 'a banner opens its thread');
      bannerChecked = true;
      await openApp(ctx, 'invites');
    }
    n0 = n;
  }
  expect(bannerChecked, 'no banner came in while the RSVPs arrived');
  v = await view(ctx);
  const answered = (v.party?.rsvps ?? []).length;
  expect(answered >= Math.ceil(party.plan.invited.length * 0.5), `only ${answered} of ${party.plan.invited.length} answered after three slots`);

  // ---- a home-screen notification opens its thread
  await phoneHome(ctx);
  await sleep(300);
  await shot(ctx, 'phone-home');
  const note = page.locator('.kp-note').first();
  if (await note.count()) {
    const label = await note.getAttribute('aria-label');
    await note.click();
    await page.waitForSelector('.kp-app-root .kh-chat');
    await sleep(500);
    const name = await chatThreadOnScreen(ctx);
    expect(name && label.startsWith(name), `the notification "${label}" opened "${name}"`);
    await verify(ctx, 'a home notification opens its thread');
  } else {
    failSoft('no notification on the home screen to open');
  }

  // ---- Chat: a quick reply and free text
  let replied = await answerQuickReply(ctx);
  for (let i = 0; !replied && i < 4; i++) {
    await phoneHome(ctx);
    await page.click('.kn [data-key="pass"]');
    await verify(ctx, 'pass time, looking for a question in Chat');
    replied = await answerQuickReply(ctx);
  }
  expect(replied, 'no quick reply turned up in Chat to answer');
  await sendFreeText(ctx, `plan:${party.id}`, "who's bringing ice? not it");
  await phoneHome(ctx);

  // ---- People and a person page
  await openApp(ctx, 'people');
  await sleep(300);
  await shot(ctx, 'people');
  await verify(ctx, 'people: everyone');
  await page.locator('.kh-people [data-key^="p:"]').first().click();
  await page.waitForSelector('.kh-people [data-key="message"]');
  await sleep(300);
  await shot(ctx, 'people-person');
  await verify(ctx, 'people: a person page');
  await page.click('.kh-people [data-key="back"]');
  await phoneHome(ctx);

  // ---- to the party's day, then start it from Invites
  for (let i = 0; i < 10; i++) {
    v = await view(ctx);
    if (v.date.iso >= party.plan.date) break;
    await page.click('.kn [data-key="nextday"]');
    await verify(ctx, `next day (${i + 1})`);
  }
  v = await view(ctx);
  expect(v.date.iso === party.plan.date && v.party?.id === party.id, `it is ${v.date.iso} and the party is ${JSON.stringify(v.party?.status)}`);
  await shot(ctx, 'party-day');
  await openApp(ctx, 'invites');
  await page.waitForSelector('.kh-invites [data-key="start"]');
  await sleep(300);
  await shot(ctx, 'invites-start');
  await page.click('.kh-invites [data-key="start"]');
  await verify(ctx, 'the party starts from Invites');
  v = await view(ctx);
  expect(v.scenario?.hosted, 'Invites did not start the party');
  await page.waitForSelector('.kn-venue-title');
  expect((await page.textContent('.kn-venue-title')).length > 0, 'the night panel is not running the party');
  await phoneHome(ctx);
  await shot(ctx, 'night-start');

  // ---- the whole night
  const done = { chat: false, pong: false, dj: false, undo: false, reload: false, ripple: false };
  for (let guard = 0; guard < 140; guard++) {
    const n = await nightState(ctx);
    if (!n) break;
    const offers = (n.minis ?? []).map((m) => m.game);
    if (!done.pong && (offers.includes('beer_pong') || n.beat >= 5) && !n.choice) {
      await playBeerPong(ctx);
      done.pong = true;
      continue;
    }
    if (!done.dj && (offers.includes('dj_booth') || n.beat >= 7) && !n.choice) {
      await playDj(ctx);
      done.dj = true;
      continue;
    }
    if (!done.chat && n.beat >= 3 && !n.choice) {
      const live = (await view(ctx)).threads.find((t) => t.kind === 'event');
      if (live) {
        await sendFreeText(ctx, live.id, 'who has the aux cord. asking for everyone');
        await answerQuickReply(ctx);
        await phoneHome(ctx);
        done.chat = true;
      }
    }
    if (!done.undo && n.beat >= 4 && !n.choice) {
      const before = n.beat;
      await step(ctx);
      await verify(ctx, 'night: one more beat');
      const mid = await nightState(ctx);
      await page.click('.kn [data-key="undo-night"]');
      await verify(ctx, 'night: undo');
      const after = await nightState(ctx);
      expect(after && after.beat === before, `undo went from beat ${mid?.beat} to ${after?.beat}, expected ${before}`);
      await shot(ctx, 'night-after-undo');
      done.undo = true;
      continue;
    }
    if (!done.reload && n.beat >= 9) {
      ctx.watch.navigating = true;
      await page.reload();
      await page.waitForSelector('.kn-venue-title');
      ctx.watch.navigating = false;
      await sleep(600);
      const after = await nightState(ctx);
      expect(after && after.beat === n.beat, `after the reload the night is at ${after?.beat}, it was at ${n.beat}`);
      const divider = await page.textContent('.kn-log .kn-divider');
      expect(/so far/i.test(divider ?? ''), 'the night log was not rebuilt after the reload');
      await shot(ctx, 'night-after-reload');
      await verify(ctx, 'night: reload in the middle');
      done.reload = true;
      continue;
    }
    const hadChoice = Boolean(n.choice);
    await step(ctx, ['play', 'take_over']);
    await verify(ctx, `night: beat ${n.beat}${hadChoice ? ' (a choice)' : ''}`);
    if (hadChoice && !done.choiceShot) {
      done.choiceShot = true;
    }
    const after = await nightState(ctx);
    if (after?.choice && !done.choiceShown) {
      await shot(ctx, 'night-choice');
      done.choiceShown = true;
    }
    if (!done.ripple && (await page.locator('.kn-ripple').count())) {
      await shot(ctx, 'night-ripple');
      done.ripple = true;
    }
    if (after && after.beat === 6 && !done.midShot) {
      await shot(ctx, 'night-mid');
      done.midShot = true;
    }
  }
  v = await view(ctx);
  expect(!v.scenario, 'the night never ended');
  for (const k of ['chat', 'pong', 'dj', 'undo', 'reload']) expect(done[k], `the night ended before the ${k} step`);
  await sleep(400);
  await shot(ctx, 'morning-after');
  await verify(ctx, 'the morning after');

  // ---- Feed: like, comment, a moment, a story
  await feedRound(ctx);
  await phoneHome(ctx);

  // ---- a second game, as the owner
  await newGame(ctx, ownerId, { seed: 11 });
  v = await view(ctx);
  expect(v.player.id === ownerId, 'the second game is not the owner');
  await shot(ctx, 'owner-day-1');
  await verify(ctx, `new game as the owner, ${v.player.name}`);
  await openApp(ctx, 'invites');
  await planParty(ctx, { extras: ['firepit'] });
  v = await view(ctx);
  expect(v.party && v.party.approval === null, 'as the owner, the party still went to someone for approval');
  expect(/your call/i.test(await page.textContent('.kh-invites')), 'Invites does not say it is the owner\'s call');
  await verify(ctx, 'the owner plans a party');
  await phoneHome(ctx);
}

// A shorter pass at another size: the day, the phone and every app, a night, the mini-game overlay.
async function tour(ctx) {
  const { page } = ctx;
  stepName = `tour ${ctx.tag}`;
  await page.goto(server.base + '/');
  await page.waitForSelector('.kn');
  await sleep(500);
  await shot(ctx, 'day');
  await verify(ctx, `${ctx.tag}: the day`);
  await showPhone(ctx);
  await phoneHome(ctx);
  await sleep(300);
  await shot(ctx, 'phone-home');
  await verify(ctx, `${ctx.tag}: phone home`);
  for (const id of ['chat', 'feed', 'invites', 'people']) {
    await openApp(ctx, id);
    await sleep(400);
    if (id === 'chat') {
      const first = page.locator('.kh-chat [data-thread]').first();
      if (await first.count()) {
        await first.click();
        await sleep(900);
      }
    }
    await shot(ctx, id);
    await verify(ctx, `${ctx.tag}: ${id}`);
  }
  await phoneHome(ctx);
  await hidePhone(ctx);
  // A night: tonight's offer, or the party when it is today, or the next day with something on.
  for (let i = 0; i < 8; i++) {
    const v = await view(ctx);
    if (v.scenario) break;
    if ((v.tonight ?? []).length) {
      await page.click(`.kn [data-key="go:${v.tonight[0].scenarioId}"]`);
      await verify(ctx, `${ctx.tag}: tonight's offer`);
      break;
    }
    if (v.party && v.party.plan?.date === v.date.iso && v.party.status !== 'refused') {
      await page.click('.kn [data-key="party-start"]');
      await verify(ctx, `${ctx.tag}: the party from the night panel`);
      break;
    }
    await page.click('.kn [data-key="nextday"]');
    await verify(ctx, `${ctx.tag}: next day`);
  }
  expect((await view(ctx)).scenario, `${ctx.tag}: no night to go to`);
  for (let i = 0; i < 4; i++) {
    await step(ctx);
    await verify(ctx, `${ctx.tag}: night step ${i + 1}`);
  }
  await sleep(300);
  await shot(ctx, 'night');
  if (await page.locator('.kn-house-mini[data-key="mini:beer_pong"]').count()) {
    await page.click('.kn-house-mini[data-key="mini:beer_pong"]');
    await page.waitForSelector('.kh-mini');
    await sleep(500);
    await shot(ctx, 'mini');
    await verify(ctx, `${ctx.tag}: the mini-game overlay`);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.kh-mini'));
  }
  await showPhone(ctx);
  await openApp(ctx, 'chat');
  const live = (await view(ctx)).threads.find((t) => t.kind === 'event');
  if (live) {
    await page.click(`.kh-chat [data-thread="${live.id}"]`);
    await sleep(1200);
    await shot(ctx, 'night-chat');
    await verify(ctx, `${ctx.tag}: tonight's thread`);
  }
  await phoneHome(ctx);
  await hidePhone(ctx);
  await page.click('.kn [data-key="end"]');
  await page.click('.kn [data-key="end"]');
  await verify(ctx, `${ctx.tag}: end the night`);
  expect(!(await view(ctx)).scenario, `${ctx.tag}: the night did not end`);
  await shot(ctx, 'morning');
}

// ---------------------------------------------------------------------------------------------- main

async function main() {
  if (!existsSync(path.join(contentRoot, 'data', 'cast_seed.json'))) {
    console.error(`e2e: no data/cast_seed.json under ${contentRoot}`);
    process.exit(2);
  }
  await mkdir(shotsDir, { recursive: true });
  const seed = JSON.parse(await readFile(path.join(contentRoot, 'data', 'cast_seed.json'), 'utf8'));
  const ownerId = seed.house?.ownerId;
  const base = await startServer();
  log(`server ${base} on ${contentRoot}`);
  log(`screenshots in ${shotsDir}`);
  const cast = await api('/api/cast');
  const residents = cast.characters.filter((c) => c.eligible && c.isResident && !c.isPet);
  const first = residents.find((c) => c.id !== ownerId);
  if (!ownerId || !residents.some((c) => c.id === ownerId) || !first) throw new E2EError('the cast has no playable owner and other resident');

  const browser = await chromium.launch({ headless: !args.headed });
  const contexts = [];
  try {
    for (const [w, hgt, tag, run] of [[1440, 900, '1440', 'main'], [1100, 700, '1100', 'tour'], [390, 844, '390', 'tour']]) {
      log(`— ${run === 'main' ? 'the whole game' : 'a tour'} at ${w} x ${hgt}`);
      const context = await browser.newContext({ viewport: { width: w, height: hgt }, deviceScaleFactor: 1 });
      contexts.push(context);
      const page = await context.newPage();
      const ctx = { page, watch: watchPage(page), tag };
      try {
        if (run === 'main') await mainFlow(ctx, ownerId, first.id);
        else await tour(ctx);
      } catch (error) {
        const where = stepName;
        failures.push(`${where}: ${error instanceof E2EError ? error.message : error.stack ?? error}`);
        console.log(`  ✗ STOPPED at ${where}: ${error instanceof E2EError ? error.message : error.stack ?? error}`);
        try {
          const file = path.join(shotsDir, `FAIL-${tag}.png`);
          await page.screenshot({ path: file });
          console.log(`    screenshot: ${file}`);
        } catch { /* the page may be gone */ }
        for (const p of ctx.watch.problems.splice(0)) failures.push(`${where}: ${p}`);
        if (run === 'main') break; // the tours need the game the main run made
      }
      await context.close();
    }
  } finally {
    await browser.close().catch(() => {});
  }
}

let code = 0;
try {
  await main();
} catch (error) {
  failures.push(`${stepName}: ${error instanceof E2EError ? error.message : error.stack ?? error}`);
  code = 2;
} finally {
  await stopServer();
}
console.log('');
if (failures.length) {
  console.log(`e2e FAILED: ${failures.length} problem${failures.length === 1 ? '' : 's'} (${elapsed()}, ${shotNo} screenshots in ${shotsDir})`);
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(code || 1);
} else {
  console.log(`e2e passed (${elapsed()}, ${shotNo} screenshots in ${shotsDir})`);
}
