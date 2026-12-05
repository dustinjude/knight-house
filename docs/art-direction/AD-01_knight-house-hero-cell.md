# AD-01 · Kelsey's 6-Bedroom House — Hero Cell Art-Direction Brief

**District:** 1 of 6 (`Knight House & Cul-de-Sac`, always-loaded hero cell of `WP_EastOrlando_UCF`)
**Lane:** `lane-house-lookdev` · **Status:** clay blockout rebuilt from the real house's layout, awaiting approval (gate 1)
**Pipeline step:** 2 of 6 (Blender blockout + Cycles stills), gate 1 of 4

This brief fixes what the house *is* before any modelling, so the Cycles stills can be judged
against something written down. Section 10 lists what is decided and what still needs your call; everything else is my
proposal and can be changed in review.

---

## 1. The one-line read

A 2004-build Florida tract house that seven people in their early twenties actually live in: a
beige stucco two-storey at the end of a cul-de-sac, slightly too many cars, a pool that is the
reason everyone ends up here, and an owner who lives in the downstairs bedroom with her boyfriend and
hears everything.

Nothing in the house is aspirational. It is builder-grade, sun-faded and humid, and the
personality comes from what the residents have put on top of it.

**Photoreal target:** grounded, slightly overexposed-sky Central Florida, wet air, sodium and
LED practicals at night. Realism comes from wear, asymmetry and correct light levels, not from
density of props.

**Avoid:** Miami pastel / Art Deco, luxury-villa pool decks, palm-tree postcard framing, clean
showroom interiors, teal-and-orange grading, uniform clutter scatter.

## 2. The house (what gets built)

East Orlando / Alafaya-corridor subdivision vernacular, early 2000s:

| Element | Spec |
|---|---|
| Massing | Two-storey, ~3,000 sq ft (280 m²), 2-car front-load garage, hip roof 5:12 with one front gable over the entry |
| Walls | Stucco over CMU (ground) and frame (upper). Skip-trowel texture, warm beige body `#C9B79C`, off-white banding and window trim `#E8E2D4`. Hairline cracks at window corners, irrigation rust staining 30–60 cm up from grade on the lawn side |
| Roof | Architectural asphalt shingle, weathered charcoal-brown, algae streaking on the north face, one replaced patch that does not quite match |
| Windows | White aluminium single-hung with snap-in grids, bug screens (visible moiré at grazing angles), two with bent blinds |
| Front | Concrete driveway with expansion joints and oil stains, St. Augustine lawn with sandy bald spots and tyre ruts near the kerb, one queen palm, a crape myrtle, overgrown viburnum hedge, mulch bed gone grey |
| Cul-de-sac | Asphalt bulb with patched cracks, rolled kerb, communal mailbox cluster, HOA sign, one storm drain, cobra-head streetlight (LED retrofit, 4000 K) |
| Back | Covered lanai under the roofline (ceiling fan, sliding glass doors), paver pool deck, 4.3 × 8.5 m kidney-ish pool with cobalt 15 cm waterline tile and aged white plaster, firepit on a paver circle off the deck, 1.8 m white vinyl privacy fence, AC condenser and pool pump pad on the side yard |
| String lights | 2700 K Edison bulbs on black cord, lanai fascia → two 3 m timber posts at the far deck corners, visible sag, two dead bulbs |

**Decided: open pool deck, no screen enclosure.** Sky lighting stays clean, the string lights
and firepit read from everywhere, and there is no alpha-tested cage mesh across backyard shots.

**Decided: the backyard faces west.** Golden hour lands on the pool deck for the pre-game
preset and the street side of the house goes into shade. In scene coordinates that makes +X
(into the house from the front door) west and +Y south.

### Floor plan (from the real house)

The layout follows the owner's description of the real house, replacing the first proposal.
"Left" and "right" are as you walk in the front door.

Ground floor, 2.74 m ceilings:
- Front door into a foyer. **Left: front living area. Right: dining area** (wide openings, no doors)
- **Straight ahead: a hallway.** At its end, **left is a bedroom** (with bath and closet) and
  **right is the main living room** (sectional, 65" TV, aux/DJ corner against the lanai wall)
- **Past the main living room is the kitchen** (island with bar stools, builder oak cabinets,
  speckled dark granite, white appliances except one newer stainless fridge) with a breakfast nook
- **Between the kitchen and the dining area** is a short passage: **the door to the garage one
  way, the stairs the other way**. Pantry and laundry sit behind the garage
- Two-car garage on the right of the house: one bay of storage and a second fridge

Upper floor, 2.44 m ceilings:
- **Straight ahead at the top of the stairs: the movie room** (projector, 3 m screen, two rows of
  seating), over the garage
- **Left: the main bedroom** (bedroom 1, Kelsey and Taran) with its own bath and closet
- **Right: the other bedrooms** (3 to 6) and two shared baths

### Blockout as built (gate 1, second pass)

`art/house/blockout/build_blockout.py` builds this plan from code; `PLAN_Ground`, `PLAN_Upper`
and `PLAN_Site` are the labelled drawings. Body footprint 13.5 x 16.2 m including the garage.
The front door faces east onto the cul-de-sac; the backyard is west.

Only the room relationships above come from the real house. These are assumptions, to be
corrected from the plans:

| Assumption | Built as |
|---|---|
| Sizes and proportions of every room | Typical for the house type |
| Which side the garage is on | Right (north), beside the dining area, door facing the street |
| Stair shape | U-shaped: up from the passage, half landing, back up to arrive facing the movie room |
| Foyer height | Single storey |
| Where beer pong lives | The dining area |
| Number of upstairs bedrooms | Five: the main bedroom plus four, so one of the six is the downstairs bedroom |
| Who has which room | 1 Kelsey and Taran (main, upstairs), 2 Jason (downstairs), 3 Chance, 4 Julia, 5 Somaya, 6 Sara |
| Pool, lanai and firepit positions | Lanai off the main living room, pool west of it, firepit in the south-west corner |

Room numbers come from `cast_seed.json`; which upstairs room belongs to whom can be swapped
there at any time. Each bedroom gets a five-line dressing sheet (from you, see decision F) so
the rooms are built from who lives there rather than from a generic "college bedroom" kit.

**Every bedroom is a hero room.** The player chooses who they play at the start of a new game,
and any of the seven residents can be picked, so any of the six bedrooms can be the player's
own: where they wake up, in first person, at close range. None of them can be a
lower-detail background room, and each needs a clear wake-up spot on the bed and a readable
"this is mine" corner (desk, wall, shelf) that the dressing sheet drives.

Floors: 45 cm beige ceramic tile downstairs with darkened grout on the traffic lines, beige cut
pile carpet upstairs with a few stains. Walls: flat builder off-white with scuffs at hip and
shoulder height. Ceilings: knockdown texture. These three surfaces cover most of every interior
frame, so they get the most Substance time.

## 3. Mood and atmosphere

Late-September fall semester, Orlando (28.6° N). Dew point in the low 70s °F: the air is never
fully clear. Distant objects lift toward the sky colour, night lights bloom, glass sweats.

Colour script, by where the light comes from:

- **Day:** white-hot sky, warm bounce off stucco and concrete, deep green-black shade under
  the oaks. The pool is the only saturated thing in frame.
- **Night:** three sources that never mix evenly: warm 2700 K string lights and lamps, cool
  4000 K street LED out front, and the pool's own underwater light throwing moving turquoise
  onto the fence and the lanai ceiling. TV and phone screens add small cold accents indoors.

## 4. The four lighting presets

All four are built on one scene; only sun, sky, practical states, fog and dressing state change.
Exposure is locked per preset (no auto-exposure in review stills) so Cycles and Lumen can be
compared like for like.

| | `Golden_Hour_PreGame` | `11PM_Rager_Night` | `230AM_Aftermath` | `Sunday_Noon_Recovery` |
|---|---|---|---|---|
| Clock (EDT) | 6:45 pm | 11:00 pm | 2:30 am | 12:30 pm |
| Sun | Elevation 7°, azimuth 265° (W) | Below horizon. Moon 35° el, 40% | Below horizon, moon set | Elevation 59°, azimuth 165° |
| Key | Low sun raking across the pool deck | String lights + pool light + interior spill | Kitchen under-cabinet light, TV standby glow, streetlight through blinds | Hard overhead sun |
| Sky | Warm haze, thin cirrus, peach to pale blue | Orlando light-pollution glow, low orange-grey cloud base | Same glow, lower, ground mist | Blown-out pale blue, building cumulus |
| Fog / humidity | Medium: visible shafts through lanai and palm fronds | Heavy near practicals: halos on every bulb and the streetlamp | Heaviest: low mist on the lawn and street | Light haze only, strong aerial perspective past 150 m |
| Exposure (EV100) | 12.5 exterior / 9 interior | 3.5 exterior / 5 interior | 1.5 exterior / 3 interior | 14.5 exterior / 9.5 interior |
| White balance | 5200 K (let it go warm) | 3800 K (strings stay warm, street stays cool) | 4300 K | 5800 K |
| Practicals on | Strings just switched on, barely reading | Everything: strings, pool light, firepit, every interior lamp, TV, LED strip in the aux corner | Most off. One lamp left on, fridge light if open, firepit embers | None |
| Wet surfaces | Dry | Splash-wet deck around the pool | Dew on cars and grass, wet footprints dried to outlines | Dry, harsh |
| Dressing state | Tidy-ish, cooler being filled, table set up | Peak: cups, crowd residue, doors open, towels | Wreckage: every surface used, furniture moved, lawn tracks | Same wreckage in merciless daylight, half cleaned |
| Feeling | Anticipation | Loud, hot, slightly out of control | Quiet, sticky, who is still here | Consequences |

The dressing states are the same persistent-clutter system gameplay will use (Milestone 3), so
the look-dev layouts double as its first test data.

### The rig as built (gate 2)

`art/house/lighting/lighting_presets.py` puts one physically scaled rig on the clay blockout;
a preset only switches things on and off and sets sun, sky, fog, exposure and white balance.
Lamp outputs are in lumens and the EV100 row above is applied as written (the conversion was
measured in Cycles, see `art/house/README.md`), so the same numbers carry over to Unreal's
physical light units and manual exposure.

| Practical | Output | Colour |
|---|---|---|
| String lights | 60 lm per bulb, 72 bulbs | 2700 K |
| Pool light | about 1,200 lm leaving the water surface | turquoise |
| Firepit / embers | 900 lm / 30 lm | 1900 K / 1500 K |
| Streetlight (cobra head) | 9,000 lm, downward | 4000 K |
| Porch light, two garage coach lights | 800 lm, 600 lm each | 2700 K |
| Room ceiling fixtures | 800–2,400 lm by room | 2700–3000 K |
| Kitchen | four 700 lm downlights, 500 lm under-cabinet strip | 3000 K / 2700 K |
| Garage | two 3,200 lm strips | 4000 K |
| TV | 150 nits average | cool white |
| Aux-corner LED strip | 350 lm | violet |

Two additions to the table above came out of building it: the day presets needed an interior
exposure (9 and 9.5), and the garage coach lights were added so the street side has a warm
source at night besides the porch.

Cycles setup for review stills: Nishita sky for the two daylight presets (air 1.0, dust 2.5–4,
ozone 1.0), HDRI + emissive cloud base for night, homogeneous volume domain over the lot with
density per preset, AgX view transform (base contrast, no look), 512 samples + OpenImageDenoise
for review, 2048 for approved stills, 2560 × 1440.

## 5. Camera and lens

Game cameras decide the lenses, so stills are framed the way the player will see the space:

- **Third-person follow:** 30 mm equivalent (≈ 62° horizontal), camera 3.2 m behind, 1.7 m high.
- **First-person:** 21 mm equivalent (≈ 81°), eye height 1.68 m.
- **Photo-mode / highlight-reel shots:** 35 mm and 50 mm, f/2.0–2.8, shallow depth of field only here.

Sensor 36 mm. Mild barrel distortion and light vignette on the first-person lens only; no
chromatic aberration, no lens dirt, restrained bloom (humidity fog does that job physically).

### Review shot list (14 cameras, named in the .blend)

| Camera | Framing |
|---|---|
| `CAM_01_Street_Hero` | From the cul-de-sac, three-quarter front, driveway and lawn overflow (the "arriving at the party" view) |
| `CAM_02_Front_Door` | First-person at the entry: front living left, dining right, hallway straight ahead |
| `CAM_03_Living_Aux` | Main living room toward the aux/DJ corner and sliding doors |
| `CAM_04_Kitchen_Island` | From the kitchen across the island into the main living room |
| `CAM_05_BeerPong` | Table-end, low, the classic shot (dining area) |
| `CAM_06_Stairs_Landing` | From the top of the stairs looking down the stairwell |
| `CAM_07_Hallway_Up` | Upstairs hall: movie room right, stairwell left, main bedroom door at the end |
| `CAM_07b_Bedroom_Wake` | First-person from the bed in one upstairs bedroom (the player's wake-up view; repeated per bedroom at the dressed-finals round) |
| `CAM_08_Kelsey_Door` | Kelsey and Taran's doorway looking down the upstairs hall to the stairs (their point of view on the noise) |
| `CAM_09_Lanai_Out` | From under the lanai to pool, strings and firepit |
| `CAM_10_Pool_Back` | From the far deck corner back at the house (string lights in foreground) |
| `CAM_11_Firepit` | Seated at the firepit, pool and house beyond |
| `CAM_12_Garage_Drive` | Garage interior out to the driveway and street |
| `CAM_13_Movie_Room` | Movie room from the doorway: screen, projector, two rows of seats |

## 6. Review gates (what you will be sent, in order)

1. **Blockout, clay** — 14 cameras × 1 neutral sky. Checks plan, scale, sightlines, door and
   stair metrics. No materials. *You approve layout here; changing it later is expensive.*
2. **Lighting on clay** — 6 key cameras (01, 03, 04, 09, 10, 11) × 4 presets. Checks that each
   preset reads with light alone.
3. **Surfaces** — same 6 cameras × 2 presets (`Golden_Hour_PreGame`, `11PM_Rager_Night`) with
   the big five materials: stucco, tile, carpet, pavers, pool water.
4. **Dressed finals** — 14 cameras × 4 presets, plus the wake-up view in each of the other five
   bedrooms under two presets = 66 stills. These are the approved references
   the UE5 Lumen match is judged against.

Each round is rendered through Lanes (`--lane lane-house-lookdev --profile cycles-render`) so a
render never competes with an Unreal compile for memory.

## 7. Build conventions (so the Blender scene imports cleanly)

- Blender units metric, scale 1.0, 1 unit = 1 m. Exported so that 1 uu = 1 cm in Unreal. House
  origin at the front door threshold, ground floor finished level = Z 0, +X into the house.
- Metrics: interior doors 81 × 203 cm, entry and sliders 203 cm high, stair rise 19 cm / run
  25.5 cm, counters 91 cm, wall thickness 12 cm interior / 20 cm exterior. Player capsule
  34 cm radius must pass every doorway and both sides of the island.
- Modular where it repeats (doors, windows, cabinets, fence panels, pavers), bespoke shell.
- Naming: `SM_KH_<Area>_<Thing>_<nn>`, materials `MI_KH_<Surface>`, textures
  `T_KH_<Surface>_<BC|N|ORM>`. Collision as `UCX_` hulls authored in Blender.
- Texel density 10.24 px/cm (1024 px per metre) on hero surfaces, 5.12 elsewhere. Substance
  export preset: Unreal packed (BaseColor, Normal DX, ORM), 4K masters, 2K shipped by default.
- Nanite for all static architecture and props; no hand LODs. Glass, water, foliage cards and
  the bug screens stay non-Nanite.
- Export USD per area (`house_shell`, `interior_ground`, `interior_upper`, `backyard`,
  `front_culdesac`) so areas re-import independently.

## 8. Real-time match criteria (step 3, written now so step 2 serves it)

Every approved still is re-shot in UE5 from the identical camera with the identical preset.
Both scenes contain the same hidden calibration set (18% grey sphere, chrome sphere, colour
chart) that is rendered in a separate pass for comparison.

- Grey sphere luminance within ±0.3 EV of the Cycles still at the locked exposure.
- Key-to-fill ratio on the grey sphere within 15%.
- String-light bulbs authored in physical units in both (40 W-equivalent filament bulb,
  ≈ 450 lm each) rather than tuned by eye; same for the pool light and the streetlamp.
- Pool caustics, wet-surface response, ember particles and lamp halos are step-4 shader work
  and are judged against the Cycles reference for *placement and intensity*, not pixel match.

## 9. Not AI-generated in this cell

Per the asset split in the master brief: the house, lot and environmental props are built here
in Blender + Substance. Characters (MetaHumans), Grizzly, vehicles and close-up hero props come
from dedicated rigs/packs and appear in stills only as scale stand-ins. Flat 2D signage and
decals (HOA sign, bedroom flags, licence plates, the mailbox numbers) come in the step-5 pass.

One flag for step 5: UCF marks, real business names and Florida plate designs are other
people's trademarks. That is fine for a private build that only you play; it would need
replacing or licensing before the game was ever distributed.

## 10. Decisions needed from you

| # | Decision | My proposal |
|---|---|---|
| A | Pool screen enclosure? | **Decided:** open deck, no cage |
| B | Which way does the backyard face? | **Decided:** west |
| C | Kelsey and Taran's room | **Decided:** the main bedroom, upstairs to the left of the stairs |
| D | Storeys | **Decided:** two; one bedroom down, the main bedroom, movie room and the other bedrooms up |
| D2 | Which room is whose | Guess: 2 Jason (downstairs), 3 Chance, 4 Julia, 5 Somaya, 6 Sara. Needs your correction |
| E | Season | Late September |
| F | Five lines per bedroom: what is on the walls, the desk, the floor; tidy or wrecked; one object only that person would own | Needed before the surfaces round; the layout round can start without it |
| G | Any reference photos of the real house / street you want matched | Optional; strongest single input for authenticity |
