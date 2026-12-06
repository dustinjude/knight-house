# server

The Consequence Director: the offline drama and group-chat engine for Knight House. It takes the
cast and the scenario data, keeps one save (plain JSON), and turns each call into outputs for a UI:
narration, chat messages, feed posts, choices, ripple events.

`DIRECTOR.md` is the contract for all of it: the save, the content format, every call and output.
Read that for anything not on this page.

- `director-core.mjs` is the entry point. It has no `node:` imports and also loads in a browser.
- `director/` holds the engine's modules.
- `content-loader.mjs` (Node only) reads the cast and the content from `data/`.
- `test/` holds the tests.

Node 22, ES modules, no dependencies.

## Tests and the validator

From the repo root:

```sh
node --test "server/test/*.test.mjs"                        # the engine, the phone, the planner, the real content
node tools/director/validate-content.mjs                    # counts, then errors and warnings by file
node tools/director/validate-content.mjs --simulate 40      # also plays every pack 40 times and reports
node tools/director/validate-content.mjs --help             # --pack, --samples, --strip-tags, --quiet
node tools/cast/validate-cast.mjs                           # the cast seed against its schema and rules
```

`test/e2e-year.test.mjs` plays whole school years on the real data and checks the save after every
call. `KH_SOAK=long node --test server/test/e2e-year.test.mjs` plays every eligible resident with
more seeds and heavier checks; it takes many minutes.

## Driving it from Node

Saved as a file in this folder:

```js
import { createDirector } from './director-core.mjs';
import { loadAllSync } from './content-loader.mjs';

const { cast, content } = loadAllSync();
const director = createDirector({ cast, content });           // throws if the content has errors
const state = director.newGame({ playerId: 'chance', seed: 7 });   // the save: plain JSON

while (director.tonight(state).length === 0) director.nextDay(state);   // on to the first night out
const [offer] = director.tonight(state);
const show = (outputs) => outputs.forEach((o) => {
  if (o.type === 'narration') console.log(o.text);
  if (o.type === 'chat') console.log(`  [${o.threadId}] ${o.message.from}: ${o.message.text}`);
});

show(director.startScenario(state, offer.scenarioId));
while (state.scenario) {
  const { choice } = state.scenario;
  if (choice) {
    console.log(`? ${choice.prompt}  ->  ${choice.options[0].label}`);
    show(director.choose(state, choice.options[0].id));
  } else show(director.advance(state));
}
const view = director.view(state);                            // what a screen needs, names resolved
console.log(view.date.iso, view.lastNight.highlights);
```

Every call but `view`, `tonight` and `party.preview` changes `state` in place and returns the
outputs of that call. To save, `JSON.stringify(state)`; to load, parse it and keep calling.

## Where content lives

| Path | What |
|---|---|
| `data/cast_seed.json` | The cast: who lives at the house, groups, tags, traits, links. |
| `data/scenarios/venues.json`, `calendar.json` | Places, the school year and its dated specials. |
| `data/scenarios/lines.json`, `reactions.json` | Lines the engine needs outside a beat; rules for `react(event)`. |
| `data/scenarios/packs/*.json` | One file per pack: nights out, the romance overlay, ambient days, ripple answers. |
| `data/scenarios/README.md` | How to write a pack, and what goes wrong. |

After changing anything under `data/`, run the validator with `--simulate`.

## Running the server

`director-server.mjs` hosts one save for the web prototype (and later the Unreal game) on
127.0.0.1 only, and serves `web/` at `/`.

```sh
node server/director-server.mjs                     # http://127.0.0.1:8787, opens a browser
node server/director-server.mjs --port 9000 --no-open
node server/director-server.mjs --saves /tmp/kh-saves --root /path/to/content-root
cd server && npm start                              # the same as the first line
```

- `--root` (or the `KH_CONTENT_ROOT` environment variable) is a folder whose `data/` holds the cast
  and the content; the default is the repo root. `web/` is always this repo's.
- `--saves` is where the slots live (default `server/saves/`, which git ignores). With `node:sqlite`
  that is one file, `knight-house.sqlite`: a `slots` table (the save as JSON and when it was
  written) and an append-only `outputs` table of every call, for debugging (trimmed to the newest
  5000 rows when the server starts). Without `node:sqlite` it falls back to `slots/<slot>.json` and
  `outputs.jsonl`.
- Every call that changes the game autosaves to slot `auto`, and the server continues that save when
  it starts. If the content has changed so that the save no longer fits (a person, night or beat it
  names is gone), the server starts with no game, copies the old save to slot `auto_stale`, and
  `/api/state` says so in `notice`.
- `startServer({ port, savesDir, webDir, root })` resolves to `{ url, close() }` (port 0 picks a free
  port); the tests use it.

The page talks to the server through `web/systems/director-client.mjs` only. Phone apps are developed
one at a time in `/dev/app-harness.html?app=<module>` (for example `?app=phone-chat`), which mounts
`web/systems/<module>.mjs` in a phone frame against the running server, with buttons to play the game
forward and checks on the app's manners.

### Routes

All JSON. Every call that changes the game answers `{ outputs, view, rev }` (the director's outputs
for that call, the view model after it, and a revision number that only grows, across restarts too).

| Route | Body | Answer |
|---|---|---|
| `GET /api/health` | | `{ ok: true }` |
| `GET /api/cast` | | `{ characters: [{ id, name, displayName, group, isResident, isPet, eligible }], playerSelection }` |
| `GET /api/state` | | `{ started, view, rev, notice? }` |
| `GET /api/scenarios` | | `{ scenarios: [{ id, title, kind, hosted, venue }] }` (the nights in the content) |
| `GET /api/saves` | | `{ saves: [{ slot, updatedAt, bytes, summary }] }` |
| `GET /api/dev/systems` | | `{ modules: [...] }` (the `web/systems/*.mjs` names, for the harness) |
| `GET /api/stream` | | Server-Sent Events, below |
| `POST /api/new-game` | `{ playerId, seed? }` | also `seed` (a random one when not given) |
| `POST /api/start` | `{ scenarioId }` | `director.startScenario` |
| `POST /api/advance`, `/api/end`, `/api/pass-time`, `/api/next-day` | `{}` | |
| `POST /api/choose` | `{ optionId }` | |
| `POST /api/jump` | `{ date }` | `director.jumpTo` |
| `POST /api/chat/send` | `{ threadId, messageId?, replyId?, text? }` | |
| `POST /api/chat/read` | `{ threadId }` | |
| `POST /api/feed/like` | `{ itemId }` | |
| `POST /api/feed/comment` | `{ itemId, quickId?, text? }` | |
| `POST /api/feed/post-moment` | `{ momentId, kind }` | |
| `POST /api/react` | `{ event }` | also `reaction`; the outputs carry any ripple it raised |
| `POST /api/minigame` | `{ event }` | |
| `POST /api/party/preview` | `{ plan }` | `{ forecast }`, changes nothing |
| `POST /api/party/send` | `{ plan }` | |
| `POST /api/party/cancel`, `/api/party/start` | `{}` | |
| `POST /api/undo` | `{}` | steps back one call (the last 30 are kept, in memory) |
| `POST /api/save` | `{ slot }` | also `slot` and `saves` |
| `POST /api/load` | `{ slot }` | |

Errors answer `{ error: { code, message } }`, never a stack trace: 400 for bad input and the
director's own refusals (`unknown_scenario`, `bad_plan`, ...; also `bad_json`, `bad_request`,
`bad_content_type`, `body_too_large` over 256 kB, `bad_slot`, `unknown_slot`, `stale_save`), 409 for
"not now" (`not_started`, `nothing_to_undo`, `scenario_running`, `no_scenario`, `no_choice`,
`already_answered`, `already_posted`, `party_exists`, `no_party`, `party_refused`), 404 `not_found`
for an unknown route, 405 `method_not_allowed` (with `Allow`), and 403 for a request whose `Host` is
not 127.0.0.1 or localhost or whose `Origin` is another site. Calls are applied one at a time.

`/api/stream` sends, for every change, an `outputs` event (the array), one `ripple` event per ripple
output (for the game to subscribe to), then a `view` event; each carries the revision as its SSE
`id`. A new connection gets the current `view` at once, and a `: heartbeat` comment comes every 20 s.

```sh
curl -s -X POST localhost:8787/api/new-game -H 'content-type: application/json' -d '{"playerId":"jason"}'
curl -sN localhost:8787/api/stream
```
