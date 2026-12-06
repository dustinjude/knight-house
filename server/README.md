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
