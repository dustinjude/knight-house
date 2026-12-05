"""Knight House hero cell: the four lighting presets on the clay blockout (AD-01 review gate 2).

Takes the scene from ../blockout/build_blockout.py, removes its neutral review light and
builds one physically scaled rig. A preset only changes sun, sky, which practicals are on, fog,
exposure and white balance: the geometry and the lights themselves are the same in all four.

    blender -b -P lighting_presets.py -- --preset all --render key
    python lighting_presets.py --preset 11PM_Rager_Night --render CAM_10_Pool_Back

Units. Measured in Blender 4.5 / Cycles (see README): a point or spot light of P watts has a
radiant intensity of P / 4pi W/sr, an area light of P watts emits a flux of P, sun strength is
irradiance in W/m2 and emission strength is radiance in W/m2/sr. With 683 lm/W that gives
lumens / 683 for lamps, and for the camera

    Blender exposure (stops) = log2(683 / 1.2) - EV100 = 9.15 - EV100

so the EV100 column of the brief is applied as written.
"""
import argparse
import json
import math
import os
import sys

import bpy
from mathutils import Vector

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '..', 'blockout'))
import build_blockout as bb  # noqa: E402

LM = 1.0 / 683.0                        # Blender watts per lumen
EV_ZERO = math.log2(683.0 / 1.2)        # Blender exposure that corresponds to EV100 = 0
KEY_CAMERAS = ('CAM_01_Street_Hero', 'CAM_03_Living_Aux', 'CAM_04_Kitchen_Island',
               'CAM_09_Lanai_Out', 'CAM_10_Pool_Back', 'CAM_11_Firepit')
EXTERIOR = {'CAM_01_Street_Hero', 'CAM_09_Lanai_Out', 'CAM_10_Pool_Back', 'CAM_11_Firepit'}

# Which practicals are on, as a multiplier of the lamp's full output. Anything not named is off.
RAGER = {
    'strings': 1, 'pool': 1, 'firepit': 1, 'streetlight': 1, 'porch': 1, 'lanai_fan': 1,
    'foyer': 1, 'hall': 1, 'dining': 1, 'front_living': 1, 'living_fan': 1, 'living_lamp': 1,
    'kitchen_cans': 1, 'undercab': 1, 'nook': 1, 'passage': 1, 'half_bath': 1, 'laundry': 1, 'garage': 1,
    'tv': 1, 'led_strip': 1, 'projector': 1, 'hall_up': 1, 'bath_a': 1, 'bed3': 1, 'bed5': 1, 'bed1_lamp': 1,
}
PRESETS = {
    'Golden_Hour_PreGame': {
        'clock': '6:45 pm', 'sun': (7.0, 265.0), 'dust': 4.0,
        'ev': {'exterior': 12.5, 'interior': 9.0}, 'kelvin': 5200, 'fog': 0.0030,
        'on': {'strings': 1},
    },
    '11PM_Rager_Night': {
        'clock': '11:00 pm', 'night_sky': 0.25, 'moon': (35.0, 200.0, 0.04),
        'ev': {'exterior': 3.5, 'interior': 5.0}, 'kelvin': 3800, 'fog': 0.0080,
        'on': RAGER,
    },
    '230AM_Aftermath': {
        'clock': '2:30 am', 'night_sky': 0.15,
        'ev': {'exterior': 1.5, 'interior': 3.0}, 'kelvin': 4300, 'fog': 0.0120, 'mist': 0.05,
        'on': {'streetlight': 1, 'porch': 1, 'living_lamp': 1, 'undercab': 1, 'tv': 0.003,
               'embers': 1, 'bath_b': 1},
    },
    'Sunday_Noon_Recovery': {
        'clock': '12:30 pm', 'sun': (59.0, 165.0), 'dust': 5.0,
        'ev': {'exterior': 14.5, 'interior': 9.5}, 'kelvin': 5800, 'fog': 0.0008,
        'on': {},
    },
}


# ---- rig -----------------------------------------------------------------------------

def emission_material(name, kelvin=None, rgb=(1, 1, 1), base=None):
    """Emitter whose Strength input is radiance in W/m2/sr. base adds a diffuse colour under it."""
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new('ShaderNodeOutputMaterial')
    em = nt.nodes.new('ShaderNodeEmission')
    em.name = 'KH_Emission'
    if kelvin:
        bbn = nt.nodes.new('ShaderNodeBlackbody')
        bbn.inputs['Temperature'].default_value = kelvin
        nt.links.new(bbn.outputs['Color'], em.inputs['Color'])
    else:
        em.inputs['Color'].default_value = (*rgb, 1)
    if base:
        diff = nt.nodes.new('ShaderNodeBsdfDiffuse')
        diff.inputs['Color'].default_value = (*base, 1)
        add = nt.nodes.new('ShaderNodeAddShader')
        nt.links.new(diff.outputs['BSDF'], add.inputs[0])
        nt.links.new(em.outputs['Emission'], add.inputs[1])
        nt.links.new(add.outputs['Shader'], out.inputs['Surface'])
    else:
        nt.links.new(em.outputs['Emission'], out.inputs['Surface'])
    return mat


class Rig:
    """Every practical, grouped by name, each remembering its full output."""

    def __init__(self, scene):
        self.scene = scene
        self.coll = bpy.data.collections.new('KH_Practicals')
        scene.collection.children.link(self.coll)
        self.lamps = {}          # group -> [(light datablock, full watts)]
        self.emitters = {}       # group -> (material, full radiance)
        self.spec = []           # plain description of every practical, for the Unreal side

    def _add(self, group, light, loc, watts, kelvin, rot=None):
        light.energy = watts
        if kelvin:
            light.use_temperature, light.temperature = True, kelvin
        obj = bpy.data.objects.new(f'KH_L_{group}', light)
        obj.location = loc
        if rot:
            obj.rotation_euler = rot
        self.coll.objects.link(obj)
        self.lamps.setdefault(group, []).append((light, watts))
        return obj

    def point(self, group, loc, lumens, kelvin, radius=0.08):
        light = bpy.data.lights.new(f'KH_L_{group}', 'POINT')
        light.shadow_soft_size = radius
        self.spec.append({'group': group, 'type': 'point', 'position': list(loc), 'lumens': lumens, 'kelvin': kelvin, 'sourceRadius': radius})
        return self._add(group, light, loc, lumens * LM, kelvin)

    def down(self, group, loc, lumens, kelvin, cone_deg=120.0, radius=0.05):
        """Downlight: all of its lumens go into the cone."""
        light = bpy.data.lights.new(f'KH_L_{group}', 'SPOT')
        light.spot_size, light.spot_blend, light.shadow_soft_size = math.radians(cone_deg), 0.35, radius
        solid_angle = 2 * math.pi * (1 - math.cos(math.radians(cone_deg / 2)))
        self.spec.append({'group': group, 'type': 'spot_down', 'position': list(loc), 'lumens': lumens, 'kelvin': kelvin,
                          'coneDegrees': cone_deg, 'candela': round(lumens / solid_angle, 1), 'sourceRadius': radius})
        return self._add(group, light, loc, lumens * LM * 4 * math.pi / solid_angle, kelvin)

    def strip(self, group, loc, size_x, size_y, lumens, kelvin=None, rgb=None, rot=None):
        light = bpy.data.lights.new(f'KH_L_{group}', 'AREA')
        light.shape, light.size, light.size_y = 'RECTANGLE', size_x, size_y
        if rgb:
            light.color = rgb
        self.spec.append({'group': group, 'type': 'rect', 'position': list(loc), 'size': [size_x, size_y], 'lumens': lumens,
                          'kelvin': kelvin, 'rgb': list(rgb) if rgb else None, 'facing': 'up' if rot else 'down'})
        return self._add(group, light, loc, lumens * LM, kelvin, rot)

    def emitter(self, group, material, radiance, note):
        self.emitters[group] = (material, radiance)
        self.spec.append({'group': group, 'type': 'emissive', 'nits': round(radiance / LM, 1), 'note': note})

    def apply(self, on):
        for group, lamps in self.lamps.items():
            k = on.get(group, 0)
            for light, watts in lamps:
                light.energy = watts * k
        for group, (mat, radiance) in self.emitters.items():
            mat.node_tree.nodes['KH_Emission'].inputs['Strength'].default_value = radiance * on.get(group, 0)
        unknown = set(on) - set(self.lamps) - set(self.emitters)
        if unknown:
            raise KeyError(f'preset names practicals that do not exist: {sorted(unknown)}')


def build_rig(scene):
    rig = Rig(scene)
    zg = bb.G_H - 0.38                      # ground-floor ceiling fixtures (fan lights and drums hang below the ceiling)
    zu = bb.U_Z + bb.U_H - 0.32             # upper-floor ceiling fixtures

    # --- outside
    # String lights: 60 lm filament-style LED bulbs, 2700 K. The blockout bulb is a 4.5 cm sphere:
    # radiance = flux / (4 pi^2 r^2).
    bulbs = bpy.data.objects['KH_StringLight_Bulbs']
    bulb_mat = emission_material('KH_Bulb_2700K', kelvin=2700, base=(0.5, 0.5, 0.5))
    bulbs.data.materials.clear()
    bulbs.data.materials.append(bulb_mat)
    rig.emitter('strings', bulb_mat, 60 * LM / (4 * math.pi ** 2 * 0.045 ** 2), '72 bulbs, 60 lm each, 2700 K, 4.5 cm spheres')

    # Pool light: about 1,200 lm leaves the water surface (34 m2) after absorption.
    water = bpy.data.objects['KH_PoolWater']
    water_mat = emission_material('KH_PoolWater_Lit', rgb=(0.10, 0.85, 0.80), base=(0.25, 0.55, 0.60))
    water.data.materials.clear()
    water.data.materials.append(water_mat)
    rig.emitter('pool', water_mat, 1200 * LM / (math.pi * 34.0), 'pool water surface, about 1,200 lm leaving 34 m2, turquoise')

    rig.point('firepit', (27.5, 6.8, 0.55), 900, 1900, radius=0.28)
    rig.point('embers', (27.5, 6.8, 0.36), 30, 1500, radius=0.25)
    # Cobra-head LED streetlight on the arm built in the blockout, plus the next one down the street.
    rig.down('streetlight', (-13.2, -13.0, 7.8), 9000, 4000, cone_deg=150, radius=0.15)
    rig.down('streetlight', (-62.0, -10.2, 7.8), 9000, 4000, cone_deg=150, radius=0.15)
    rig.point('porch', (-0.9, 0.0, 2.30), 800, 2700)
    for y in (-10.85, -5.55):                                                  # coach lights either side of the garage door
        rig.point('porch', (-0.18, y, 1.95), 600, 2700)
    rig.point('lanai_fan', (15.3, -1.4, 2.50), 1600, 2700, radius=0.12)

    # --- ground floor
    rig.point('foyer', (2.4, 0.0, zg), 1600, 2700, radius=0.15)
    rig.point('hall', (6.8, 0.0, zg), 800, 3000)
    rig.point('dining', (2.4, -3.2, zg), 1600, 2700, radius=0.15)              # over the beer-pong table
    rig.point('front_living', (2.4, 3.1, zg), 1600, 2700, radius=0.15)
    rig.point('living_fan', (11.2, -1.8, zg), 1600, 2700, radius=0.15)         # main living room
    rig.point('living_lamp', (9.6, -2.0, 1.50), 800, 2700, radius=0.12)        # floor lamp at the end of the sofa
    for x, y in ((9.9, -7.6), (11.9, -7.6), (10.3, -5.4), (11.9, -5.4)):
        rig.down('kitchen_cans', (x, y, bb.G_H - 0.02), 700, 3000)
    rig.strip('undercab', (9.25, -7.4, 1.36), 0.10, 2.4, 500, kelvin=2700)     # faces down by default
    rig.point('nook', (11.2, -10.0, zg), 1600, 3000, radius=0.12)
    rig.point('passage', (6.8, -4.6, zg), 800, 3000)
    rig.point('half_bath', (5.7, 1.85, zg), 800, 3000)
    rig.point('laundry', (7.65, -9.7, zg), 800, 3000)
    for y in (-9.6, -6.8):
        rig.strip('garage', (3.2, y, bb.G_H - 0.06), 1.2, 0.15, 3200, kelvin=4000)
    rig.point('bed2', (11.2, 3.0, zg), 1600, 2700, radius=0.12)                # downstairs bedroom
    rig.point('bath_down', (6.8, 3.9, zg), 1200, 3000)

    # TV: 65 inch panel just proud of the blockout box, facing the room (-Y).
    me = bpy.data.meshes.new('KH_TV_Screen')
    y = 0.755
    me.from_pydata([(10.56, y, 0.98), (11.94, y, 0.98), (11.94, y, 1.74), (10.56, y, 1.74)], [], [(0, 1, 2, 3)])
    tv_mat = emission_material('KH_TV_Screen', rgb=(0.55, 0.70, 1.0))
    me.materials.append(tv_mat)
    rig.coll.objects.link(bpy.data.objects.new('KH_TV_Screen', me))
    rig.emitter('tv', tv_mat, 150 * LM, '65 inch TV, average picture level, cool white')
    # Colour LED strip above the aux corner, washing up the two walls.
    rig.strip('led_strip', (13.0, 0.3, 2.35), 0.6, 0.05, 350, rgb=(0.75, 0.10, 1.0), rot=(math.pi, 0, 0))

    # --- upper floor
    rig.point('bed1', (11.2, -7.6, zu), 1600, 2700, radius=0.12)               # main bedroom
    rig.point('bed1_lamp', (10.9, -6.3, bb.U_Z + 0.95), 450, 2700)             # bedside lamp
    rig.point('bath1', (7.65, -9.6, zu), 1200, 3000)
    for group, x, y in (('bed3', 11.2, -1.8), ('bed4', 11.4, 2.7), ('bed5', 2.4, 2.5), ('bed6', 2.4, -2.0)):
        rig.point(group, (x, y, zu), 1600, 2700, radius=0.12)
    rig.point('movie_room', (3.2, -8.2, zu), 1600, 2700, radius=0.12)
    for x, y in ((6.0, -4.6), (8.05, -1.5), (7.0, 1.0)):
        rig.point('hall_up', (x, y, zu), 600, 3000)
    rig.point('bath_a', (6.0, 3.3, zu), 1200, 3000)
    rig.point('bath_b', (8.25, 3.3, zu), 1200, 3000)
    # Projector image on the movie-room screen (faces -X, into the room).
    me = bpy.data.meshes.new('KH_Projector_Image')
    x, z0 = 6.355, bb.U_Z
    me.from_pydata([(x, -10.25, z0 + 0.60), (x, -7.35, z0 + 0.60), (x, -7.35, z0 + 2.19), (x, -10.25, z0 + 2.19)], [], [(3, 2, 1, 0)])
    proj_mat = emission_material('KH_Projector_Image', rgb=(0.80, 0.85, 1.0))
    me.materials.append(proj_mat)
    rig.coll.objects.link(bpy.data.objects.new('KH_Projector_Image', me))
    rig.emitter('projector', proj_mat, 45 * LM, 'projected image on the 3 m screen, about 45 nits average')
    return rig


def to_sun(elevation_deg, azimuth_deg):
    """Unit vector toward the sun. Compass to scene: north = -Y, east = -X."""
    el, az = math.radians(elevation_deg), math.radians(azimuth_deg)
    return Vector((-math.sin(az) * math.cos(el), -math.cos(az) * math.cos(el), math.sin(el)))


def fog_domain(name, coll, lo, hi, density, anisotropy=0.6):
    me = bpy.data.meshes.new(name)
    (x0, y0, z0), (x1, y1, z1) = lo, hi
    me.from_pydata([(x0, y0, z0), (x1, y0, z0), (x1, y1, z0), (x0, y1, z0), (x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1)], [],
                   [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)])
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new('ShaderNodeOutputMaterial')
    vol = nt.nodes.new('ShaderNodeVolumeScatter')
    vol.inputs['Density'].default_value = density
    vol.inputs['Anisotropy'].default_value = anisotropy
    nt.links.new(vol.outputs['Volume'], out.inputs['Volume'])
    me.materials.append(mat)
    obj = bpy.data.objects.new(name, me)
    coll.objects.link(obj)
    return obj


def apply_preset(scene, rig, name, fog=True):
    """Set sun, sky, practicals, fog and white balance for one preset."""
    p = PRESETS[name]
    for obj in [o for o in bpy.data.objects if o.name.startswith(('KH_Sun', 'KH_Moon', 'KH_Fog', 'KH_Fill'))]:
        bpy.data.objects.remove(obj)

    world = bpy.data.worlds.new(f'KH_Sky_{name}')
    world.use_nodes = True
    nt = world.node_tree
    bg = nt.nodes['Background']
    bg.inputs['Strength'].default_value = 1.0
    if 'sun' in p:
        el, az = p['sun']
        sky = nt.nodes.new('ShaderNodeTexSky')
        sky.sky_type = 'NISHITA'
        sky.sun_disc = True
        sky.sun_elevation = math.radians(el)
        sky.sun_rotation = math.radians(az + 180.0)     # measured: rotation 0 puts the sun at +Y (scene south)
        sky.air_density, sky.dust_density, sky.ozone_density = 1.0, p['dust'], 1.0
        nt.links.new(sky.outputs['Color'], bg.inputs['Color'])
    else:
        # Light-pollution glow on a low cloud base: p['night_sky'] cd/m2, orange-grey.
        bg.inputs['Color'].default_value = (1.0, 0.70, 0.46, 1)
        bg.inputs['Strength'].default_value = p['night_sky'] * LM
        if 'moon' in p:
            el, az, lux = p['moon']
            moon = bpy.data.lights.new('KH_Moon', 'SUN')
            moon.energy, moon.angle = lux * LM, math.radians(0.5)
            moon.use_temperature, moon.temperature = True, 4100
            obj = bpy.data.objects.new('KH_Moon', moon)
            obj.rotation_euler = (-to_sun(el, az)).to_track_quat('-Z', 'Y').to_euler()
            rig.coll.objects.link(obj)
    scene.world = world

    rig.apply(p['on'])

    if fog:
        fog_domain('KH_Fog', rig.coll, (-70, -50, -0.5), (45, 50, 30), p['fog'])
        if 'mist' in p:                                  # ground mist on the lawn and street
            fog_domain('KH_Fog_Mist', rig.coll, (-70, -50, -0.3), (0.0, 50, 0.9), p['mist'], 0.3)

    vs = scene.view_settings
    vs.use_white_balance = True
    vs.white_balance_temperature = p['kelvin']
    vs.white_balance_tint = 10.0                         # Blender's neutral tint


def export_json(rig, path):
    """The rig and the presets as data, in real units, for the Unreal match (pipeline step 3)."""
    data = {
        'version': 1,
        'generatedBy': 'art/house/lighting/lighting_presets.py --export-json',
        'units': {
            'position': 'metres in the Blender scene: +X west, +Y south, +Z up, origin at the front door threshold',
            'toUnreal': 'centimetres, Y mirrored: (x * 100, -y * 100, z * 100)',
            'sun': 'elevation and compass azimuth in degrees',
            'exposure': 'EV100, manual',
            'on': 'multiplier of the full output of each practical group; groups not listed are off',
        },
        'exteriorCameras': sorted(EXTERIOR),
        'practicals': rig.spec,
        'presets': {
            name: {
                'clock': p['clock'],
                'sun': {'elevation': p['sun'][0], 'azimuth': p['sun'][1]} if 'sun' in p else None,
                'moon': {'elevation': p['moon'][0], 'azimuth': p['moon'][1], 'lux': p['moon'][2]} if 'moon' in p else None,
                'nightSkyNits': p.get('night_sky'),
                'ev100': p['ev'],
                'whiteBalanceKelvin': p['kelvin'],
                'fogExtinctionPerMetre': p['fog'],
                'groundMistExtinctionPerMetre': p.get('mist'),
                'on': p['on'],
            } for name, p in PRESETS.items()
        },
    }
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(data, f, indent=2)
        f.write('\n')
    print(f'[lighting] wrote {path}', flush=True)


def exposure_for(preset, camera):
    where = 'exterior' if camera in EXTERIOR else 'interior'
    return EV_ZERO - PRESETS[preset]['ev'][where]


def render(scene, C, cams, rig, presets, names, out_dir, res, samples_day, samples_night, fog, sun=None):
    for preset in presets:
        night = 'sun' not in PRESETS[preset]
        folder = preset
        if sun and not night:
            PRESETS[preset]['sun'] = tuple(sun)
            folder = f'{preset}_sun{sun[0]:g}'
        apply_preset(scene, rig, preset, fog)
        bb.configure_cycles(scene, samples_night if night else samples_day)
        scene.cycles.volume_bounces = 1
        scene.cycles.sample_clamp_indirect = 10.0
        os.makedirs(os.path.join(out_dir, folder), exist_ok=True)
        for name in names:
            cam = cams[name]
            for key, coll in C.items():
                coll.hide_render = key in bb.HIDDEN[cam['profile']] or key == 'InteriorLights'
            scene.camera = cam['obj']
            scene.view_settings.exposure = exposure_for(preset, name)
            scene.render.resolution_x, scene.render.resolution_y = res
            scene.render.filepath = os.path.join(out_dir, folder, f'{name}.png')
            bpy.ops.render.render(write_still=True)
            print(f'[lighting] rendered {folder} / {name}', flush=True)


def main():
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else sys.argv[1:]
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('--preset', nargs='+', default=['all'], help='"all" or preset names: ' + ', '.join(PRESETS))
    ap.add_argument('--render', nargs='*', metavar='CAMERA', help='"key" (the six gate-2 cameras), "all", or camera names')
    ap.add_argument('--out', default=os.path.join(HERE, 'renders'))
    ap.add_argument('--res', default='1280x720')
    ap.add_argument('--samples-day', type=int, default=128)
    ap.add_argument('--samples-night', type=int, default=384)
    ap.add_argument('--no-fog', action='store_true', help='leave out the humidity volume (much faster, flatter)')
    ap.add_argument('--save-blend', metavar='PATH', help='write the scene with the first preset applied')
    ap.add_argument('--sun', nargs=2, type=float, metavar=('ELEVATION', 'AZIMUTH'),
                    help='try a different sun on the day presets; stills go to <preset>_sun<el>')
    ap.add_argument('--export-json', metavar='PATH', help='write the rig and presets as data for the Unreal side')
    args = ap.parse_args(argv)

    presets = list(PRESETS) if 'all' in args.preset else args.preset
    unknown = [n for n in presets if n not in PRESETS]
    if unknown:
        sys.exit(f'unknown preset(s): {", ".join(unknown)}. Known: {", ".join(PRESETS)}')

    scene, C, cams = bb.build()
    rig = build_rig(scene)
    perspective = [n for n in cams if n.startswith('CAM_')]
    if args.export_json:
        export_json(rig, os.path.abspath(args.export_json))
    if args.save_blend:
        apply_preset(scene, rig, presets[0], not args.no_fog)
        scene.view_settings.exposure = exposure_for(presets[0], KEY_CAMERAS[0])
        bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath(args.save_blend))
    if args.render is not None:
        if not args.render or 'key' in args.render:
            names = list(KEY_CAMERAS)
        elif 'all' in args.render:
            names = perspective
        else:
            names = args.render
        bad = [n for n in names if n not in perspective]
        if bad:
            sys.exit(f'unknown camera(s): {", ".join(bad)}. Known: {", ".join(perspective)}')
        w, h = (int(v) for v in args.res.lower().split('x'))
        render(scene, C, cams, rig, presets, names, args.out, (w, h), args.samples_day, args.samples_night, not args.no_fog, args.sun)


if __name__ == '__main__':
    main()
