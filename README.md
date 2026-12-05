# Knight House

Private, single-player open-world college life sim set around UCF in East Orlando.
Unreal Engine 5.5+, with Blender + Substance for world art and local Node.js sidecars.

This repository is at **Milestone 0 (tooling harness)**. There is no playable game yet.

## What is here

| Path | What it is | State |
|---|---|---|
| `KnightHouseUE5/` | UE 5.5 C++ project: cast loader, gameplay tags, in-engine half of the pin debugger | Written, **not yet compiled** (needs a machine with UE 5.5) |
| `KnightHouseUE5/Content/Data/cast_seed.json` | All 36 characters, the seven residents, and who can be picked as the player; editable without a C++ rebuild | Validated by `tools/cast/validate-cast.mjs` |
| `tools/lanes/` | Memory-budget job queue over four isolated git worktrees | Tested on Linux |
| `tools/pin-debugger/` | 30-second spatial replay + world-space pin debugger harness | Tested against the bundled mock game |
| `docs/art-direction/AD-01_knight-house-hero-cell.md` | Art-direction brief for Kelsey's house (Milestone 1, step 1) | Draft for review |

## Quick start

Requires Node 20+ and git. Nothing here needs Unreal or Blender to try.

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
