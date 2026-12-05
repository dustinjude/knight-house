# Kelsey's house: hero cell art

Brief: [`docs/art-direction/AD-01_knight-house-hero-cell.md`](../../docs/art-direction/AD-01_knight-house-hero-cell.md).

## Clay blockout (review gate 1)

`blockout/build_blockout.py` builds the whole lot from code and renders the 14 review cameras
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

## Lighting presets on clay (review gate 2)

`lighting/lighting_presets.py` imports the blockout, removes its neutral review light and
builds the practicals once. Each of the four presets (`Golden_Hour_PreGame`,
`11PM_Rager_Night`, `230AM_Aftermath`, `Sunday_Noon_Recovery`) then sets sun, sky, which lamps
are on, fog, exposure and white balance.

```
python art/house/lighting/lighting_presets.py --preset all --render key
python art/house/lighting/lighting_presets.py --preset 11PM_Rager_Night --render CAM_10_Pool_Back
```

`--render key` is the six gate-2 cameras (01, 03, 04, 09, 10, 11); `all` is all fourteen.
`--no-fog` leaves out the humidity volume and roughly halves render time. `--sun 16 258` tries
a different sun elevation and azimuth on a day preset without editing it (stills go to
`<preset>_sun16/`). Stills land in
`lighting/renders/<preset>/`.

`--export-json KnightHouseUE5/Content/Data/lighting_presets.json` writes the rig and the four
presets as data in real units (lumens, candela, nits, kelvin, EV100, sun angles). That file is
what the Unreal lighting gets built from in pipeline step 3, so both renderers start from the
same numbers; regenerate it whenever the rig or a preset changes.

Light units were measured in Blender 4.5 / Cycles with a white diffuse plane, not assumed:

| Light | Measured | Used as |
|---|---|---|
| Point, spot | intensity = watts / 4π W/sr (a spot is not concentrated by its cone) | watts = lumens / 683, scaled by 4π / cone solid angle for downlights |
| Area | emitted flux = watts | watts = lumens / 683 |
| Sun | strength = irradiance, W/m² | Nishita sky supplies the sun |
| Emission | strength = radiance, W/m²/sr | bulbs, pool surface, TV |
| Nishita sky, strength 1 | about 78,000 lux on the ground at 59° sun, 6,600 lux at 7° | used as is |
| Sky `sun_rotation` | 0 puts the sun at +Y | rotation = compass azimuth + 180° |

So `exposure = log2(683 / 1.2) − EV100 = 9.15 − EV100` applies the brief's EV100 values
directly, and white balance is the view transform's colour temperature.

## Conventions

- Metres. Origin is the front door threshold at ground-floor finished level.
- `+X` runs into the house and is **west** (the backyard). The street is at `-X`.
- `+Y` is **south** (the garage side). `+Z` is up.
- Plans are drawn with the street on the left and the pool on the right; south is up, so walking in
  the front door you move left to right and "your left" is toward the top of the drawing.
- Orange solids are scale stand-ins (1.75 m people, cars, Grizzly) and do not ship.
- Edit the layout in the script, not in a saved `.blend`: the script is the source of truth
  until the layout is approved.
