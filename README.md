# Knight House

Private, single-player open-world college life sim set around UCF in East Orlando.
Unreal Engine 5.5+, with Blender + Substance for world art and local Node.js sidecars.

This repository includes the **playable Knight House web prototype** (`web/` + `server/`, 42 scenario packs, 36-character cast, beer pong, and DJ booth) alongside the UE 5.5 Milestone 0 tooling harness.

## What is here

| Path | What it is | State |
|---|---|---|
| `web/` + `server/` | Playable web prototype + Consequence Director engine, HTTP/SSE server, SQLite/JSON save store, 42 scenario packs, beer pong & DJ booth | Playable locally on Node 22+ |
| `KnightHouseUE5/` | UE 5.5 C++ project: cast loader, gameplay tags, in-engine half of the pin debugger | Written, **not yet compiled** (needs a machine with UE 5.5) |
| `data/cast_seed.json` | All 36 characters, the seven residents, and who can be picked as the player; editable without a C++ rebuild | Validated by `tools/cast/validate-cast.mjs` |
| `tools/lanes/` | Memory-budget job queue over four isolated git worktrees | Tested on Linux |
| `tools/pin-debugger/` | 30-second spatial replay + world-space pin debugger harness | Tested against the bundled mock game |
| `docs/art-direction/AD-01_knight-house-hero-cell.md` | Art-direction brief for Kelsey's house (Milestone 1, step 1) | Draft for review |

## Quick start

Requires **Node 22+** (Node 22.5+ for the built-in SQLite save store; older Node 22 releases fall back to JSON files) and git. Nothing here needs Unreal or Blender to try.

```bash
# 1. Cast: check the seed file
node tools/cast/validate-cast.mjs

# 2. Lanes: create the four worktrees, start the queue
node tools/lanes/src/cli.mjs init
node tools/lanes/src/cli.mjs daemon          # leave running in its own terminal
node tools/lanes/src/cli.mjs status

# 3. Pin debugger: harness + stand-in game
cd tools/pin-debugger && npm install
node src/cli.mjs serve                       # then open http://127.0.0.1:4410
node src/cli.mjs mock                        # second terminal: fake game to click around in
```

Optional: `npm link` inside `tools/lanes` and `tools/pin-debugger` to get `lanes` and `khpin`
on your PATH.

## Play it

The web prototype (`web/`) runs on the Consequence Director (`server/`). It needs Node 22 and
nothing else: no install step, no build, no internet.

```bash
node server/director-server.mjs                  # serves http://127.0.0.1:8787 and opens it
node server/director-server.mjs --port 0 --no-open --saves /tmp/kh-saves --root /path/to/content
```

`--port 0` picks a free port, which the server prints. `--saves` keeps your save slots out of
`server/saves`. `--root` (or `KH_CONTENT_ROOT`) points at the folder whose `data/` holds the
scenario packs, if they are not in this checkout.

How a game goes:

- **Pick who you are.** Start as one of the residents. The same seed gives the same year.
- **Days.** The left panel shows tonight's options, the clock (skip ahead, next day, undo), the
  house meters and what is coming up. Click a day in "Coming up" to jump there (for testing).
- **The phone** (right; the phone button on a narrow screen). It has four apps: Chat (threads,
  quick replies, your own messages), Feed (stories, posts, likes and comments, posting a moment
  from last night), Invites (plan a party, send invites, watch the RSVPs come in) and People
  (everyone you know, trust and tension, who is with who). Tap a notification banner to open its
  thread.
- **Throw a party.** "Plan it in Invites" opens Invites: pick a night, a guest list, who gets in
  and extras such as beer pong and a DJ. On the night, "Start the party" runs it.
- **Nights.** Space or Enter moves the night on, 1 to 9 picks an option, Ctrl+Z (or Undo) takes
  back the last step, "End the night" goes home. A reload in the middle of a night picks up where
  you were.
- **Mini-games.** At the house, the night panel has **Garage** (beer pong) and **Aux** (the DJ
  booth) any time a night is running. They glow when the night offers you a turn. Beer pong lets
  you pick 1v1 or 2v2 and who plays from the people who are there. The DJ booth plays the
  crowd that is there. Escape or the game's own Done closes it. A card then shows what people
  said and how the meters and the people moved.

Single systems can be tried on their own at `/dev/app-harness.html`, `/dev/beer-pong.html` and
`/dev/dj-booth.html`.

### End-to-end test

`web/test/e2e.mjs` plays the whole thing in a real browser: two new games, a planned party with
RSVPs, chat, feed, people, a full house party with beer pong, the DJ booth, undo and a reload, then
quick tours at 1100x700 and 390x844. It runs its own server on a free port with a temporary saves
folder, and checks the page after every step. It fails on console errors or failed requests, on
stray `undefined`/`NaN`/`[object Object]` text, and on badges or meters that disagree with the
server. It uses a globally installed Playwright:

```bash
NODE_PATH=$(npm root -g) node web/test/e2e.mjs                       # content: $KH_CONTENT_ROOT, else this checkout
NODE_PATH=$(npm root -g) node web/test/e2e.mjs --root /path/to/content --shots /tmp/kh-e2e
```

Screenshots of every step go to `--shots`. The exit code is 0 on a pass, 1 on a failure (with a
`FAIL-*.png`), and 2 if it could not run.

## Who you play

The player picks their character at the start of a new game. By default the choices are the
seven people who live in the house: Kelsey (owner) and Taran in bedroom 1, then Jason, Chance,
Julia, Somaya and Sara. To offer the whole cast instead, set `playerSelection.eligible` to
`"all_humans"` (or a list of ids) in `cast_seed.json`.

In Unreal, `AKHGameMode` shows the picker when no character has been chosen, and the choice is
kept in a save slot. Console: `KH.Player.Select <id>`, `KH.Player.Reset`.

## Opening the Unreal project

1. Install UE 5.5 and Visual Studio 2022 (Game development with C++ workload).
2. Run `git lfs install` once; binary assets are tracked with LFS (see `.gitattributes`).
3. Right-click `KnightHouseUE5/KnightHouseUE5.uproject` → *Generate Visual Studio project files*, then build `Development Editor`.
4. With `khpin serve` running, press Play: the editor log shows `Pin debugger: connected to harness`.

The C++ in this commit was written without a compiler available, so expect to fix a few build
errors on first compile.

## Lanes

| Lane | Branch | Work |
|---|---|---|
| `lane-house-lookdev` | `lane/house-lookdev` | Blender + Substance look-dev on the Hero Cell |
| `lane-ucf-districts` | `lane/ucf-districts` | University Blvd, Knight's Pub, Memory Mall, Downtown blocks |
| `lane-consequence-ai` | `lane/consequence-ai` | Consequence Director sidecar, relationship graph, dialogue bridge |
| `lane-shaders-signage` | `lane/shaders-signage` | Water/rain shaders, post-processing, 2D signage |

Run anything heavy through the queue so renders, exports and compiles never overcommit RAM:

```bash
lanes run --lane lane-house-lookdev --profile cycles-render -- blender -b art/house/house.blend -f 1
lanes run --lane lane-shaders-signage --profile ue-compile --shell -- "Build.bat KnightHouseUE5Editor Win64 Development ..."
```

## Milestones

0. Tooling harness (this commit)
1. 6-bedroom house Hero Cell: Blender + Substance → Cycles look-dev → UE5 Lumen match, 4 lighting presets
2. MetaHuman cast, Grizzly, Consequence Director bridge
3. Party Director and cross-group chaos
4. University Blvd, Alafaya Trail, UCF Memory Mall, vehicles
5. Downtown Orlando, road trips, highlight reel
