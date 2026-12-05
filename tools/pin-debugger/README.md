# Pin debugger

A desktop harness that runs beside the game. It keeps a rolling 30-second recording of what
just happened, and lets you pause, click a surface in the frozen frame, and save that exact
world position as a pin with an ID you can hand to someone (or to an agent) to reproduce.

```
UE5 game  ── ws://127.0.0.1:4410/game ──▶  harness  ◀── browser UI at http://127.0.0.1:4410
(or `khpin mock`)                         (ring buffer, pins on disk)
```

## Use

```
khpin serve            start the harness
khpin mock             stand-in game, for trying the harness without Unreal
```

In the UI: **Space** pauses the game → click any surface → write a comment → **Drop pin**.
The pin ID (`KH-PIN-101`, `KH-PIN-102`, …) is copied to the clipboard.

```
khpin show KH-PIN-101       world X/Y/Z, surface, camera pose, lighting preset, file paths
khpin show KH-PIN-101 --json
khpin goto KH-PIN-101       move the running game to the pin's pose + lighting, paused
khpin list --open
khpin resolve KH-PIN-101 fixed "rebuilt caustics mask"
```

Clicking a pin in the UI opens its replay: scrub the 30 seconds of frames, with the player's
path, inputs and stat changes alongside.

## What a pin contains

`pins/KH-PIN-101/` in the main checkout (git-ignored, shared by all lane worktrees):

| File | Content |
|---|---|
| `pin.json` | World location + normal (UE cm), hit actor / component / material, screen u,v, camera and player pose, lighting preset, map, build, comment, status, net stat deltas over the window |
| `frame.jpg` | The frozen frame the pin was placed on |
| `replay.jsonl` | Header line, then every sample of the previous 30 s: `tRel` (seconds before the pin), camera, player, input (held keys, axes, key edges), lighting preset, relationship / chaos deltas |
| `frames/` | The viewport frames of those 30 s and `frames.json` (file, game time, `tRel`) |

## Protocol (version 1)

JSON text messages. Vectors are `[x, y, z]` in UE units; rotations are `[pitch, yaw, roll]` degrees.

Game → harness

| type | fields |
|---|---|
| `hello` | `protocol`, `engine`, `build`, `map` |
| `sample` | `t`, `camera{loc,rot,fov}`, `player{loc,rot,vel}`, `input{axes,keys,events}`, `lightingPreset`, `deltas[{kind,subject,target,delta}]` |
| `frame` | `t`, `mime`, `w`, `h`, `data` (base64) |
| `paused` | `paused` |
| `pickResult` | `requestId`, `hit`, then if hit: `location`, `normal`, `distance`, `actor`, `component`, `material` |
| `requestPin` | `id` (from the console command `KH.Pin.Goto <id>`) |

Harness → game

| type | fields |
|---|---|
| `setPaused` | `paused` |
| `pick` | `requestId`, `u`, `v` (0–1 across the viewport, origin top-left) |
| `restore` | `pinId`, `camera`, `player`, `lightingPreset`, `target` |

The game stops streaming while paused (apart from one exact frame of the frozen moment), which
is what keeps the 30 seconds before the pause intact. Because the buffer lives in the harness,
it also survives a game crash.

In Unreal this is `UKHPinDebuggerSubsystem` (Development builds only). Gameplay code feeds it
through `ReportDelta(...)` and `SetLightingPreset(...)`.

## Notes

- The harness listens on 127.0.0.1 only and refuses cross-origin requests.
- "Desktop wrapper" today means a local web UI. To get a chromeless window:
  `msedge --app=http://127.0.0.1:4410` (or `chrome --app=...`).
- Frame capture in Unreal reads the back buffer `FrameHz` times a second; expect a small
  frame-time cost while the debugger is enabled.
