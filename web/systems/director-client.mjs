// The browser's only way to talk to the director server (server/director-server.mjs).
//
//   import { createClient } from '../systems/director-client.mjs';
//   const client = createClient();            // { baseUrl = '' }: '' is the page's own server
//   await client.init();                      // loads the cast and the state, opens the stream
//   client.cast      // { characters: [{ id, name, displayName, group, isResident, isPet, eligible }], playerSelection }
//   client.view      // the director's view model (server/DIRECTOR.md, "View model"), or null before a game
//   client.started   // whether a game is running
//   const off = client.subscribe((view, outputs) => { ... });   // after every change; off() stops it
//
// Calls (each resolves to the server's answer, usually { outputs, view, rev }):
//   newGame({ playerId, seed }), start(scenarioId), advance(), choose(optionId), end(), passTime(),
//   nextDay(), jump('YYYY-MM-DD'), undo()
//   sendChat({ threadId, messageId, replyId, text }), markRead(threadId)
//   feedLike(itemId), feedComment(itemId, { quickId, text }), postMoment(momentId, kind)
//   react(event)  -> { outputs, view, reaction },  miniGame(event)
//   party.preview(plan) -> { forecast },  party.send(plan), party.cancel(), party.start()
// Also: refresh(), saves(), save(slot), load(slot), scenarios(), close().
//
// A call that the server refuses rejects with an Error carrying .code (the server's error code, or
// 'network' when the server could not be reached) and .status. Calls go out one at a time, in the
// order they were made, so a double click cannot interleave two of them.
//
// The view comes from two places, the answers to this client's calls and the server's event stream
// (which also carries changes made by anyone else, such as the game). Every change has a revision
// number and the client only ever moves forward, so a late answer never replaces a newer view, and
// subscribers hear about each change exactly once.

const toError = (code, message, status = 0, details) => {
  const error = new Error(message);
  error.code = code;
  error.status = status;
  if (details !== undefined) error.details = details;
  return error;
};

export function createClient({ baseUrl = '', fetch: fetchImpl, EventSource: EventSourceImpl, reconnectMs = 1000 } = {}) {
  const base = String(baseUrl ?? '').replace(/\/+$/, '');
  const doFetch = fetchImpl ?? ((...args) => globalThis.fetch(...args));
  const EventSourceClass = EventSourceImpl ?? globalThis.EventSource ?? null;
  const listeners = new Set();
  let queue = Promise.resolve();
  let source = null;
  let retryTimer = null;
  let retryDelay = reconnectMs;
  let closed = false;
  let lastStreamOutputs = null; // { rev, outputs } from the stream's latest "outputs" event

  async function request(method, path, body) {
    let response;
    try {
      response = await doFetch(base + path, {
        method,
        headers: body === undefined ? { Accept: 'application/json' } : { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        cache: 'no-store',
      });
    } catch (cause) {
      throw toError('network', `could not reach the director server (${cause?.message ?? cause})`);
    }
    let data = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    if (!response.ok) {
      const err = data?.error;
      throw toError(err?.code ?? `http_${response.status}`, err?.message ?? `the server answered ${response.status}`, response.status);
    }
    if (data === null) throw toError('bad_answer', `the server sent no JSON for ${path}`, response.status);
    return data;
  }

  // Moves the client forward to a newer revision and tells the subscribers. Older news is ignored.
  function apply(view, outputs, rev) {
    if (typeof rev !== 'number' || !Number.isFinite(rev) || rev <= client.rev) return false;
    client.rev = rev;
    client.view = view ?? null;
    client.started = client.view !== null;
    const list = Array.isArray(outputs) ? outputs : [];
    for (const fn of [...listeners]) {
      try {
        fn(client.view, list);
      } catch (error) {
        console.error('director-client: a subscriber threw', error);
      }
    }
    return true;
  }

  // One request at a time, in order. A failed call does not block the ones after it.
  function enqueue(task) {
    const run = queue.then(task);
    queue = run.catch(() => {});
    return run;
  }

  const take = (answer) => {
    if (answer && Object.hasOwn(answer, 'view') && typeof answer.rev === 'number') apply(answer.view, answer.outputs, answer.rev);
    return answer;
  };
  const post = (path, body = {}) => enqueue(() => request('POST', path, body).then(take));
  const get = (path) => enqueue(() => request('GET', path));

  // ---- the event stream -------------------------------------------------------------------------

  const parse = (text) => {
    try {
      return JSON.parse(text);
    } catch {
      return undefined;
    }
  };

  function openStream() {
    if (closed || !EventSourceClass || source) return;
    const es = new EventSourceClass(`${base}/api/stream`);
    source = es;
    es.addEventListener('open', () => {
      client.connected = true;
      retryDelay = reconnectMs;
    });
    es.addEventListener('outputs', (event) => {
      const outputs = parse(event.data);
      lastStreamOutputs = { rev: Number(event.lastEventId), outputs: Array.isArray(outputs) ? outputs : [] };
    });
    es.addEventListener('view', (event) => {
      const rev = Number(event.lastEventId);
      const view = parse(event.data);
      if (view === undefined) return;
      const outputs = lastStreamOutputs?.rev === rev ? lastStreamOutputs.outputs : [];
      apply(view, outputs, rev);
    });
    es.addEventListener('error', () => {
      client.connected = false;
      // The browser retries on its own while the stream is CONNECTING. Once it gives up (CLOSED:
      // the server was down or answered with an error), start again here, backing off to 10 s.
      if (es.readyState === 2 && !closed) {
        es.close();
        if (source === es) source = null;
        clearTimeout(retryTimer);
        retryTimer = setTimeout(openStream, retryDelay);
        retryDelay = Math.min(retryDelay * 2, 10_000);
      }
    });
  }

  // ---- the client -------------------------------------------------------------------------------

  const client = {
    cast: null,
    view: null,
    started: false,
    rev: -1,
    notice: null, // { code, message } when the server could not continue its autosave
    connected: false,

    async init() {
      closed = false;
      const [cast, state] = await Promise.all([request('GET', '/api/cast'), request('GET', '/api/state')]);
      client.cast = cast;
      client.notice = state.notice ?? null;
      apply(state.view, [], state.rev);
      openStream();
      return client;
    },

    subscribe(fn) {
      if (typeof fn !== 'function') throw new TypeError('subscribe(fn) needs a function');
      listeners.add(fn);
      return () => listeners.delete(fn);
    },

    // Stops the stream and the reconnects. Calls still work.
    close() {
      closed = true;
      clearTimeout(retryTimer);
      source?.close();
      source = null;
      client.connected = false;
    },

    async refresh() {
      const state = await get('/api/state');
      client.notice = state.notice ?? null;
      apply(state.view, [], state.rev);
      return state;
    },

    newGame({ playerId, seed } = {}) { return post('/api/new-game', { playerId, seed }); },
    start(scenarioId) { return post('/api/start', { scenarioId }); },
    advance() { return post('/api/advance'); },
    choose(optionId) { return post('/api/choose', { optionId }); },
    end() { return post('/api/end'); },
    passTime() { return post('/api/pass-time'); },
    nextDay() { return post('/api/next-day'); },
    jump(date) { return post('/api/jump', { date }); },
    undo() { return post('/api/undo'); },

    sendChat({ threadId, messageId, replyId, text } = {}) { return post('/api/chat/send', { threadId, messageId, replyId, text }); },
    markRead(threadId) { return post('/api/chat/read', { threadId }); },
    feedLike(itemId) { return post('/api/feed/like', { itemId }); },
    feedComment(itemId, { quickId, text } = {}) { return post('/api/feed/comment', { itemId, quickId, text }); },
    // kind: 'story' (the default) or 'post'. The engine's own { kind } form is accepted too.
    postMoment(momentId, kind) {
      return post('/api/feed/post-moment', { momentId, kind: kind !== null && typeof kind === 'object' ? kind.kind : kind });
    },
    postSnap(payload) { return post('/api/feed/snap', payload); },

    react(event) { return post('/api/react', { event }); },
    miniGame(event) { return post('/api/minigame', { event }); },

    party: {
      preview(plan) { return post('/api/party/preview', { plan }); },
      send(plan) { return post('/api/party/send', { plan }); },
      cancel() { return post('/api/party/cancel'); },
      start() { return post('/api/party/start'); },
    },

    saves() { return get('/api/saves'); },
    save(slot) { return post('/api/save', { slot }); },
    load(slot) { return post('/api/load', { slot }); },
    scenarios() { return get('/api/scenarios'); },
  };

  return client;
}
