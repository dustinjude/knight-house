# Kelsey's house: hero cell art

Brief: [`docs/art-direction/AD-01_knight-house-hero-cell.md`](../../docs/art-direction/AD-01_knight-house-hero-cell.md).

## Clay blockout (review gate 1)

`blockout/build_blockout.py` builds the whole lot from code and renders the 13 review cameras
plus three labelled plans. Layout, scale and sightlines only: flat clay tones, no materials.

```
# with Blender 4.5
blender -b -P art/house/blockout/build_blockout.py -- --render all

# or with the bpy module (Python 3.11)
pip install bpy==4.5.0
python art/house/blockout/build_blockout.py --render all
```

Options: `--render CAM_01_Street_Hero PLAN_Ground` (named views only), `--res 1920x1080`,
`--samples 96`, `--out DIR`, `--save-blend blockout.blend` (open the scene in Blender; every
camera is in the `Cameras` collection).

Through Lanes, so it queues behind other heavy jobs:

```
lanes run --lane lane-house-lookdev --profile cycles-render --label "clay blockout" -- \
  blender -b -P art/house/blockout/build_blockout.py -- --render all
```

The CPU clay pass peaks well under 6 GB; `--mem 6G` instead of the profile is enough on a
16 GB machine.

Renders and saved `.blend` files are generated output and are git-ignored.

## Conventions

- Metres. Origin is the front door threshold at ground-floor finished level.
- `+X` runs into the house and is **west** (the backyard). The street is at `-X`.
- `+Y` is **south** (the garage side). `+Z` is up.
- Plans are drawn with the street on the left and the pool on the right; south is up.
- Orange solids are scale stand-ins (1.75 m people, cars, Grizzly) and do not ship.
- Edit the layout in the script, not in a saved `.blend`: the script is the source of truth
  until the layout is approved.
