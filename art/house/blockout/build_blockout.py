"""Knight House hero cell: clay blockout (AD-01 review gate 1).

Builds the whole lot from code (no hand-modelled data) and renders the review cameras.
Layout, scale, sightlines and door/stair metrics only: no materials, no detail.

Run with Blender 4.5:
    blender -b -P build_blockout.py -- --render all
or with the bpy module (Python 3.11, `pip install bpy==4.5.0`):
    python build_blockout.py --render all

Coordinates (metres, exported later at 1 uu = 1 cm):
    origin  front door threshold, ground-floor finished level
    +X      into the house = WEST (backyard), so the street is at -X
    +Y      SOUTH (garage side)
    +Z      up
"""
import argparse
import json
import math
import os
import sys

import bpy  # must come first: as a pip module, bpy is what makes bmesh and mathutils importable
import bmesh
from mathutils import Vector

HERE = os.path.dirname(os.path.abspath(__file__))

# ---- metrics (AD-01 section 7) -------------------------------------------------------
EXT_T = 0.20            # exterior wall thickness
INT_T = 0.12            # interior wall thickness
G_H = 2.74              # ground-floor ceiling height
SLAB = 0.30             # floor structure between storeys
U_Z = G_H + SLAB        # upper finished floor level (3.04)
U_H = 2.44              # upper ceiling height
EAVE_Z = U_Z + U_H + 0.15
DOOR_W, DOOR_H = 0.81, 2.03
RISE, RUN = 0.19, 0.255                 # 16 risers x 0.19 = 3.04
PITCH = 5 / 12
PLAN_CUT = 1.5          # plan renders are cut this far above the floor, so door openings show

# House body: X 0..13.5 (front to back), Y -11.2..5 (north to south). The front door is at Y = 0.
BX0, BX1, BY0, BY1 = 0.0, 13.5, -11.2, 5.0
# Stairwell: the hole in the upper floor. U-shaped stair, entered from the kitchen-dining passage.
STAIRWELL = (4.9, 7.2, -4.0, -1.05)
STAIR_Y0 = STAIRWELL[2]
LANDING_Y = STAIR_Y0 + 7 * RUN          # 8 risers up to the half landing, 8 more back to the top

# ---- scene helpers -------------------------------------------------------------------

def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = 'METRIC'
    scene.unit_settings.scale_length = 1.0
    return scene


def collection(name):
    coll = bpy.data.collections.new(name)
    bpy.context.scene.collection.children.link(coll)
    return coll


def material(name, rgb, emission=False):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nodes = mat.node_tree.nodes
    nodes.clear()
    out = nodes.new('ShaderNodeOutputMaterial')
    if emission:
        shader = nodes.new('ShaderNodeEmission')
        shader.inputs['Color'].default_value = (*rgb, 1)
        shader.inputs['Strength'].default_value = 1.0
        mat.node_tree.links.new(shader.outputs['Emission'], out.inputs['Surface'])
    else:
        shader = nodes.new('ShaderNodeBsdfDiffuse')
        shader.inputs['Color'].default_value = (*rgb, 1)
        mat.node_tree.links.new(shader.outputs['BSDF'], out.inputs['Surface'])
    mat.diffuse_color = (*rgb, 1)
    return mat


class Builder:
    """Collects simple solids into one mesh object."""

    def __init__(self, name, coll, mat):
        self.name, self.coll, self.mat = name, coll, mat
        self.verts, self.faces = [], []

    def box(self, x0, x1, y0, y1, z0, z1):
        if x1 - x0 <= 1e-6 or y1 - y0 <= 1e-6 or z1 - z0 <= 1e-6:
            return self
        n = len(self.verts)
        self.verts += [(x0, y0, z0), (x1, y0, z0), (x1, y1, z0), (x0, y1, z0),
                       (x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1)]
        self.faces += [tuple(n + i for i in f) for f in
                       ((0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7))]
        return self

    def rbox(self, cx, cy, z0, z1, length, width, yaw_deg):
        """Box rotated about Z: length along its local X."""
        c, s = math.cos(math.radians(yaw_deg)), math.sin(math.radians(yaw_deg))
        n = len(self.verts)
        for z in (z0, z1):
            for lx, ly in ((-length / 2, -width / 2), (length / 2, -width / 2), (length / 2, width / 2), (-length / 2, width / 2)):
                self.verts.append((cx + lx * c - ly * s, cy + lx * s + ly * c, z))
        self.faces += [tuple(n + i for i in f) for f in
                       ((0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7))]
        return self

    def prism(self, pts, axis, a0, a1):
        """Extrude a 2D polygon along an axis. axis 'X': pts are (y, z); 'Y': (x, z); 'Z': (x, y)."""
        def place(p, a):
            return {'X': (a, p[0], p[1]), 'Y': (p[0], a, p[1]), 'Z': (p[0], p[1], a)}[axis]
        n, k = len(self.verts), len(pts)
        self.verts += [place(p, a0) for p in pts] + [place(p, a1) for p in pts]
        self.faces.append(tuple(n + i for i in reversed(range(k))))
        self.faces.append(tuple(n + k + i for i in range(k)))
        for i in range(k):
            j = (i + 1) % k
            self.faces.append((n + i, n + j, n + k + j, n + k + i))
        return self

    def hip_roof(self, x0, x1, y0, y1, z, pitch=PITCH):
        n = len(self.verts)
        if (x1 - x0) <= (y1 - y0):      # ridge runs along Y
            half = (x1 - x0) / 2
            ridge = [((x0 + x1) / 2, y0 + half, z + half * pitch), ((x0 + x1) / 2, y1 - half, z + half * pitch)]
            self.verts += [(x0, y0, z), (x1, y0, z), (x1, y1, z), (x0, y1, z)] + ridge
            self.faces += [tuple(n + i for i in f) for f in ((0, 1, 2, 3), (0, 1, 4), (1, 2, 5, 4), (2, 3, 5), (3, 0, 4, 5))]
        else:                            # ridge runs along X
            half = (y1 - y0) / 2
            ridge = [(x0 + half, (y0 + y1) / 2, z + half * pitch), (x1 - half, (y0 + y1) / 2, z + half * pitch)]
            self.verts += [(x0, y0, z), (x1, y0, z), (x1, y1, z), (x0, y1, z)] + ridge
            self.faces += [tuple(n + i for i in f) for f in ((0, 1, 2, 3), (0, 1, 5, 4), (1, 2, 5), (2, 3, 4, 5), (3, 0, 4))]
        return self

    def wall(self, axis, pos, a0, a1, z0, h, t=INT_T, side='c', openings=()):
        """Axis-aligned wall with rectangular openings.

        axis 'x': runs along X at y = pos.  axis 'y': runs along Y at x = pos.
        side: 'c' centred on pos, '+' from pos toward +, '-' from pos toward -.
        openings: (start, end, sill, head) along the wall; sill/head measured from z0.
        """
        p0, p1 = {'c': (pos - t / 2, pos + t / 2), '+': (pos, pos + t), '-': (pos - t, pos)}[side]

        def piece(s, e, za, zb):
            if axis == 'x':
                self.box(s, e, p0, p1, za, zb)
            else:
                self.box(p0, p1, s, e, za, zb)

        cur = a0
        for s, e, sill, head in sorted(openings):
            piece(cur, s, z0, z0 + h)
            piece(s, e, z0, z0 + sill)
            piece(s, e, z0 + head, z0 + h)
            cur = e
        piece(cur, a1, z0, z0 + h)
        return self

    def cylinder(self, cx, cy, z0, z1, r, segments=24):
        pts = [(cx + r * math.cos(2 * math.pi * i / segments), cy + r * math.sin(2 * math.pi * i / segments)) for i in range(segments)]
        return self.prism(pts, 'Z', z0, z1)

    def sphere(self, cx, cy, cz, r, squash=1.0):
        bm = bmesh.new()
        bmesh.ops.create_icosphere(bm, subdivisions=2, radius=r)
        n = len(self.verts)
        self.verts += [(cx + v.co.x, cy + v.co.y, cz + v.co.z * squash) for v in bm.verts]
        self.faces += [tuple(n + v.index for v in f.verts) for f in bm.faces]
        bm.free()
        return self

    def finish(self):
        me = bpy.data.meshes.new(self.name)
        me.from_pydata(self.verts, [], self.faces)
        bm = bmesh.new()
        bm.from_mesh(me)
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        bm.to_mesh(me)
        bm.free()
        me.materials.append(self.mat)
        obj = bpy.data.objects.new(self.name, me)
        self.coll.objects.link(obj)
        return obj


def rounded_rect(x0, x1, y0, y1, r, steps=8):
    pts = []
    for cx, cy, a0 in ((x1 - r, y1 - r, 0), (x0 + r, y1 - r, 90), (x0 + r, y0 + r, 180), (x1 - r, y0 + r, 270)):
        for i in range(steps + 1):
            a = math.radians(a0 + 90 * i / steps)
            pts.append((cx + r * math.cos(a), cy + r * math.sin(a)))
    return pts


def apply_boolean_difference(obj, cutter):
    mod = obj.modifiers.new('cut', 'BOOLEAN')
    mod.operation, mod.solver, mod.object = 'DIFFERENCE', 'EXACT', cutter
    depsgraph = bpy.context.evaluated_depsgraph_get()
    cut = bpy.data.meshes.new_from_object(obj.evaluated_get(depsgraph))
    obj.modifiers.clear()
    obj.data = cut
    bpy.data.objects.remove(cutter)


def label(text, x, y, z, coll, mat, size=0.36):
    cu = bpy.data.curves.new(f'LBL_{text}', 'FONT')
    cu.body, cu.size, cu.align_x, cu.align_y = text, size, 'CENTER', 'CENTER'
    cu.materials.append(mat)
    obj = bpy.data.objects.new(f'LBL_{text}', cu)
    obj.location = (x, y, z)
    obj.visible_shadow = False
    coll.objects.link(obj)


def resident_names():
    """Bedroom number -> names, from the single cast file."""
    path = os.path.normpath(os.path.join(HERE, '..', '..', '..', 'KnightHouseUE5', 'Content', 'Data', 'cast_seed.json'))
    rooms = {}
    try:
        with open(path, encoding='utf-8') as f:
            for c in json.load(f)['characters']:
                if c.get('isResident') and c.get('bedroomNumber'):
                    rooms.setdefault(c['bedroomNumber'], []).append(c['name'])
    except (OSError, KeyError, ValueError):
        pass
    return {n: ' + '.join(names) for n, names in rooms.items()}


# ---- the build ------------------------------------------------------------------------

def build():
    scene = reset_scene()
    C = {n: collection(f'KH_{n}') for n in (
        'Site', 'Context', 'Veg', 'Ground', 'GroundCeil', 'Upper', 'UpperCeil', 'Roof',
        'StandIns', 'InteriorLights', 'Labels_Site', 'Labels_Ground', 'Labels_Upper', 'Cameras')}
    M = {
        'clay': material('KH_Clay', (0.62, 0.61, 0.59)),
        'floor': material('KH_Clay_Floor', (0.46, 0.45, 0.43)),
        'lawn': material('KH_Clay_Lawn', (0.30, 0.35, 0.27)),
        'asphalt': material('KH_Clay_Asphalt', (0.17, 0.17, 0.18)),
        'paving': material('KH_Clay_Paving', (0.52, 0.50, 0.47)),
        'water': material('KH_Clay_Water', (0.25, 0.55, 0.60)),
        'standin': material('KH_StandIn', (0.80, 0.42, 0.20)),
        'context': material('KH_Clay_Context', (0.50, 0.50, 0.50)),
        'label': material('KH_Label', (0.0, 0.0, 0.0), emission=True),
    }
    names = resident_names()

    # ------------------------------------------------------------------ ground floor
    # Left / right are as you walk in the front door (heading +X): left = +Y (south), right = -Y (north).
    g = Builder('KH_Ground_Walls', C['Ground'], M['clay'])
    # Exterior. Front and back span the full width; the side walls fit between them.
    g.wall('y', BX0, BY0, BY1, 0, G_H, EXT_T, '+', openings=[
        (-10.6, -5.8, 0.0, 2.13),            # double garage door
        (-4.2, -2.2, 0.90, 2.03),            # dining area window
        (-0.455, 0.455, 0.0, DOOR_H),        # front door (91 cm entry door)
        (2.1, 4.1, 0.90, 2.03),              # front living area window
    ])
    g.wall('y', BX1, BY0, BY1, 0, G_H, EXT_T, '-', openings=[
        (-10.6, -9.4, 0.90, 2.03),           # breakfast nook
        (-8.2, -6.6, 1.07, 2.03),            # kitchen window over the sink
        (-3.6, -0.6, 0.0, 2.03),             # main living room slider to the lanai
        (2.0, 3.8, 0.90, 2.03),              # downstairs bedroom
    ])
    g.wall('x', BY0, BX0 + EXT_T, BX1 - EXT_T, 0, G_H, EXT_T, '+', openings=[
        (7.3, 7.9, 1.40, 2.03), (10.2, 12.0, 0.90, 2.03),      # laundry, nook
    ])
    g.wall('x', BY1, BX0 + EXT_T, BX1 - EXT_T, 0, G_H, EXT_T, '-', openings=[
        (1.5, 3.3, 0.90, 2.03), (6.2, 6.8, 1.40, 2.03), (10.4, 12.2, 0.90, 2.03),   # front living, bath, bedroom
    ])
    # Garage (right of the dining area) and the service rooms behind it.
    g.wall('x', -5.2, EXT_T, 8.8, 0, G_H, 0.15, openings=[
        (5.3, 5.3 + DOOR_W, 0, DOOR_H),      # door to the garage, off the passage
        (7.3, 7.3 + DOOR_W, 0, DOOR_H),      # pantry
    ])
    g.wall('y', 6.5, BY0 + EXT_T, -5.2, 0, G_H, 0.15)                                             # garage | laundry + pantry
    g.wall('y', 8.8, BY0 + EXT_T, -5.2, 0, G_H, openings=[(-10.0, -10.0 + DOOR_W, 0, DOOR_H)])    # laundry door, from the nook
    g.wall('x', -8.2, 6.5, 8.8, 0, G_H)                                                           # laundry | pantry
    # Front rooms either side of the foyer: wide cased openings, no doors.
    g.wall('x', -1.2, EXT_T, 4.8, 0, G_H, openings=[(0.7, 2.9, 0, 2.2)])                          # dining | foyer
    g.wall('x', 1.2, EXT_T, 4.8, 0, G_H, openings=[(0.7, 2.9, 0, 2.2)])                           # front living | foyer
    g.wall('y', 4.8, -5.2, -0.9, 0, G_H, openings=[(-5.1, -4.1, 0, 2.2)])                         # dining | stairs; opening to the passage
    g.wall('y', 4.8, 0.9, BY1 - EXT_T, 0, G_H)                                                    # front living | bath block
    # Hallway straight ahead from the door: X 4.8..8.8, 1.8 m wide.
    g.wall('x', -0.9, 4.8, 8.8, 0, G_H, openings=[(7.6, 7.6 + DOOR_W, 0, DOOR_H)])                # coat closet
    g.wall('x', 0.9, 4.8, BX1 - EXT_T, 0, G_H, openings=[
        (5.3, 5.3 + DOOR_W, 0, DOOR_H),      # half bath
        (8.9, 8.9 + DOOR_W, 0, DOOR_H),      # downstairs bedroom: at the end of the hall, on the left
    ])
    # Stair block between the hall and the kitchen-dining passage.
    g.wall('x', -4.0, 6.05, 8.8, 0, G_H)                                                          # passage | second flight + closet
    g.wall('y', 7.3, -4.0, -0.9, 0, G_H)                                                          # stair | coat closet
    g.wall('y', 8.8, -4.0, -0.9, 0, G_H)                                                          # closet | main living room
    # Bath block and the downstairs bedroom, left of the hall.
    g.wall('y', 6.6, 0.9, 2.8, 0, G_H)                                                            # half bath | bedroom closet
    g.wall('x', 2.8, 4.8, 8.8, 0, G_H)                                                            # half bath + closet | bedroom bath
    g.wall('y', 8.8, 0.9, BY1 - EXT_T, 0, G_H, openings=[(1.4, 1.4 + DOOR_W, 0, DOOR_H), (3.2, 3.2 + DOOR_W, 0, DOOR_H)])  # closet, bath
    # U-shaped stair, entered from the passage: 8 risers south, landing, 8 risers back north.
    for i in range(1, 8):
        g.box(4.9, 6.0, STAIR_Y0 + (i - 1) * RUN, STAIR_Y0 + i * RUN, 0, i * RISE)
    g.box(4.9, 7.2, LANDING_Y, STAIRWELL[3], 0, 8 * RISE)                                         # half landing
    for i in range(1, 8):
        g.box(6.1, 7.2, LANDING_Y - i * RUN, LANDING_Y - (i - 1) * RUN, 0, (8 + i) * RISE)
    g.box(6.0, 6.1, STAIR_Y0, LANDING_Y, 0, U_Z + 0.95)                                           # wall between the two flights
    g.finish()

    gf = Builder('KH_Ground_Floor', C['Ground'], M['floor'])
    gf.box(BX0, BX1, BY0, BY1, -0.20, 0.0)
    gf.finish()

    # Ground-floor ceiling = upper floor structure, everywhere except the stairwell.
    gc = Builder('KH_Upper_FloorSlab', C['GroundCeil'], M['floor'])
    gc.box(BX0, BX1, BY0, STAIRWELL[2], G_H, U_Z)
    gc.box(BX0, BX1, STAIRWELL[3], BY1, G_H, U_Z)
    gc.box(BX0, STAIRWELL[0], STAIRWELL[2], STAIRWELL[3], G_H, U_Z)
    gc.box(STAIRWELL[1], BX1, STAIRWELL[2], STAIRWELL[3], G_H, U_Z)
    gc.finish()

    # Ground-floor furniture stand-ins (clay): enough to judge clearances and sightlines.
    f = Builder('KH_Ground_Furniture', C['Ground'], M['clay'])
    f.box(9.9, 12.3, -5.9, -4.9, 0, 0.91)                     # kitchen island, between kitchen and main living room
    for sx in (10.3, 11.1, 11.9):
        f.cylinder(sx, -4.62, 0, 0.75, 0.19, 12)              # bar stools on the living-room side
    f.box(8.9, 9.54, -8.7, -6.1, 0, 0.91)                     # counter run, inner wall (range)
    f.box(8.9, 9.25, -8.7, -6.1, 1.37, 2.2)                   # upper cabinets
    f.box(8.9, 9.7, -6.05, -5.3, 0, 1.78)                     # fridge, beside the passage
    f.box(12.86, 13.3, -8.7, -6.1, 0, 0.91)                   # counter run, back wall (sink under the window)
    f.cylinder(11.2, -10.0, 0.70, 0.75, 0.60, 20).cylinder(11.2, -10.0, 0, 0.70, 0.06, 8)   # breakfast nook table
    f.box(1.0, 3.44, -3.5, -2.89, 0.70, 0.76)                 # dining area: beer-pong table (2.44 x 0.61)
    for lx, ly in ((1.07, -3.45), (3.37, -3.45), (1.07, -2.94), (3.37, -2.94)):
        f.box(lx - 0.03, lx + 0.03, ly - 0.03, ly + 0.03, 0, 0.70)
    f.box(1.2, 3.4, 3.85, 4.8, 0, 0.42).box(1.2, 3.4, 4.55, 4.8, 0.42, 0.85)       # front living area: sofa
    f.box(3.7, 4.5, 1.6, 2.4, 0, 0.42).box(1.8, 2.8, 2.6, 3.2, 0, 0.40)            # armchair, coffee table
    f.box(10.0, 12.8, -2.3, -1.35, 0, 0.42).box(10.0, 12.8, -2.3, -2.05, 0.42, 0.85)   # main living room: sofa, back to the kitchen
    f.box(10.8, 12.0, -0.75, -0.15, 0, 0.40)                  # coffee table
    f.box(10.3, 12.2, 0.42, 0.82, 0, 0.50)                    # TV console on the bedroom wall
    f.box(10.53, 11.97, 0.76, 0.82, 0.95, 1.77)               # 65 inch TV
    f.box(12.75, 13.3, -0.45, 0.6, 0, 0.95)                   # aux / DJ console in the lanai-wall corner
    f.box(12.85, 13.25, 0.2, 0.55, 0.95, 1.75)                # speaker stack
    f.box(11.3, 13.2, 2.6, 3.97, 0, 0.55).box(13.2, 13.3, 2.6, 3.97, 0.55, 1.1)    # downstairs bedroom: bed + headboard
    f.box(9.6, 11.1, 4.25, 4.8, 0, 0.85)                      # dresser
    f.box(4.95, 5.5, 2.2, 2.7, 0, 0.85)                       # half bath vanity
    f.box(4.95, 5.65, 3.0, 4.8, 0, 0.55).box(7.2, 8.6, 4.3, 4.8, 0, 0.85)          # bedroom bath: tub, vanity
    f.box(6.65, 7.35, -11.0, -9.6, 0, 0.9)                    # washer / dryer
    f.box(6.6, 7.0, -8.0, -5.5, 0, 1.8)                       # pantry shelving
    f.box(5.6, 6.4, -10.9, -8.0, 0, 1.8)                      # garage: shelving
    f.box(5.6, 6.35, -7.6, -6.85, 0, 1.7)                     # garage: second fridge
    f.box(3.6, 5.2, -11.0, -9.9, 0, 0.6)                      # garage: boxes
    f.finish()

    # ------------------------------------------------------------------ upper floor
    u = Builder('KH_Upper_Walls', C['Upper'], M['clay'])
    win = (0.90, 2.03)
    u.wall('y', BX0, BY0, BY1, U_Z, U_H, EXT_T, '+', openings=[
        (-9.6, -7.8, *win), (-3.0, -1.2, *win), (1.6, 3.4, *win),                    # movie room, bedroom 6, bedroom 5
    ])
    u.wall('y', BX1, BY0, BY1, U_Z, U_H, EXT_T, '-', openings=[
        (-9.9, -8.1, *win), (-7.0, -5.4, *win), (-3.1, -1.3, *win), (1.8, 3.6, *win),   # main bedroom x2, bedrooms 3 and 4
    ])
    u.wall('x', BY0, BX0 + EXT_T, BX1 - EXT_T, U_Z, U_H, EXT_T, '+', openings=[
        (2.0, 3.5, *win), (7.3, 7.9, 1.40, 2.03), (10.2, 12.0, *win),                # movie room, main bath, main bedroom
    ])
    u.wall('x', BY1, BX0 + EXT_T, BX1 - EXT_T, U_Z, U_H, EXT_T, '-', openings=[
        (1.6, 3.4, *win), (5.7, 6.3, 1.40, 2.03), (7.9, 8.5, 1.40, 2.03), (10.5, 12.3, *win),   # bedroom 5, baths, bedroom 4
    ])
    # Movie room over the garage, straight ahead at the top of the stairs.
    u.wall('x', -5.2, EXT_T, 8.8, U_Z, U_H, openings=[(4.9, 6.3, 0, DOOR_H)])                     # double doorway
    u.wall('y', 6.5, BY0 + EXT_T, -5.2, U_Z, U_H)                                                 # movie room | main bath + closet
    # Main suite, left at the top of the stairs: bedroom over the kitchen, bath and closet beside it.
    u.wall('x', -8.0, 6.5, 8.8, U_Z, U_H)                                                         # main bath | main closet
    u.wall('y', 8.8, BY0 + EXT_T, -4.0, U_Z, U_H, openings=[
        (-10.2, -10.2 + DOOR_W, 0, DOOR_H), (-7.2, -7.2 + DOOR_W, 0, DOOR_H), (-5.0, -5.0 + DOOR_W, 0, DOOR_H)])   # bath, closet, bedroom door
    u.wall('x', -4.0, 8.8, BX1 - EXT_T, U_Z, U_H)                                                 # main bedroom | bedroom 3
    # The other bedrooms, right at the top of the stairs.
    u.wall('y', 3.0, -5.2, -4.0, U_Z, U_H)                                                        # end of the hall | bedroom 6 closet
    u.wall('x', -4.0, EXT_T, 4.9, U_Z, U_H, openings=[(1.0, 1.0 + DOOR_W, 0, DOOR_H), (3.6, 3.6 + DOOR_W, 0, DOOR_H)])  # bedroom 6: closet, door
    u.wall('y', 4.8, -4.0, BY1 - EXT_T, U_Z, U_H, openings=[(0.5, 0.5 + DOOR_W, 0, DOOR_H)])      # bedroom 5 door
    u.wall('x', 0.0, EXT_T, 4.8, U_Z, U_H)                                                        # bedroom 6 | bedroom 5
    u.wall('y', 8.8, -4.0, 0.4, U_Z, U_H, openings=[(-3.0, -3.0 + DOOR_W, 0, DOOR_H)])            # bedroom 3 door
    u.wall('x', 0.4, 8.8, BX1 - EXT_T, U_Z, U_H)                                                  # bedroom 3 | bedroom 4
    u.wall('y', 9.3, 0.4, BY1 - EXT_T, U_Z, U_H, openings=[(0.5, 0.5 + DOOR_W, 0, DOOR_H)])       # bedroom 4 door
    u.wall('x', 1.6, 4.8, 9.3, U_Z, U_H, openings=[(5.6, 5.6 + DOOR_W, 0, DOOR_H), (7.8, 7.8 + DOOR_W, 0, DOOR_H)])     # baths A and B
    u.wall('y', 7.2, 1.6, BY1 - EXT_T, U_Z, U_H)                                                  # bath A | bath B
    u.wall('x', STAIRWELL[3], 4.8, 7.3, U_Z, U_H)                                                 # stairwell | linen
    u.wall('y', 7.3, STAIRWELL[3], 0.4, U_Z, U_H)                                                 # linen | corridor
    u.wall('x', 0.4, 4.8, 7.3, U_Z, U_H, openings=[(5.6, 5.6 + DOOR_W, 0, DOOR_H)])               # linen door
    u.box(7.2, 7.3, STAIRWELL[2], STAIRWELL[3], U_Z, U_Z + 1.06)                                  # guard: corridor side of the stairwell
    u.box(4.9, 6.05, STAIRWELL[2] - 0.05, STAIRWELL[2] + 0.05, U_Z, U_Z + 1.06)                   # guard: over the first flight
    u.finish()

    uf = Builder('KH_Upper_Furniture', C['Upper'], M['clay'])
    def bed(x0, y0, w=1.37, l=1.9):
        uf.box(x0, x0 + l, y0, y0 + w, U_Z, U_Z + 0.55)
    def desk(x0, x1, y0, y1):
        uf.box(x0, x1, y0, y1, U_Z + 0.70, U_Z + 0.75)
        for lx, ly in ((x0, y0), (x1 - 0.05, y0), (x0, y1 - 0.05), (x1 - 0.05, y1 - 0.05)):
            uf.box(lx, lx + 0.05, ly, ly + 0.05, U_Z, U_Z + 0.70)
    bed(11.2, -8.6, w=1.93, l=2.03); uf.box(9.0, 9.55, -8.9, -7.4, U_Z, U_Z + 0.85)     # main bedroom: king bed, dresser
    bed(11.4, -1.6); desk(8.95, 9.55, -1.5, -0.3)             # bedroom 3 (the wake-up camera is on this bed)
    bed(11.4, 3.4); desk(9.45, 10.05, 3.0, 4.2)               # bedroom 4
    bed(0.3, 3.4); desk(1.2, 2.4, 0.15, 0.75)                 # bedroom 5
    bed(0.3, -1.6); desk(4.1, 4.7, -2.6, -1.4)                # bedroom 6
    uf.box(6.36, 6.42, -10.3, -7.3, U_Z + 0.55, U_Z + 2.24)   # movie room: projector screen (3.0 m wide, 16:9)
    uf.box(2.3, 3.25, -10.3, -7.3, U_Z, U_Z + 0.42).box(2.3, 2.55, -10.3, -7.3, U_Z + 0.42, U_Z + 0.85)    # front row sofa
    uf.box(0.4, 1.9, -10.6, -7.0, U_Z, U_Z + 0.25)                                                         # riser for the back row
    uf.box(0.6, 1.55, -10.3, -7.3, U_Z + 0.25, U_Z + 0.67).box(0.6, 0.85, -10.3, -7.3, U_Z + 0.67, U_Z + 1.10)
    uf.box(3.9, 4.2, -8.95, -8.65, U_Z + U_H - 0.35, U_Z + U_H - 0.15)                                     # projector on the ceiling
    uf.box(6.65, 7.35, -11.0, -9.2, U_Z, U_Z + 0.55).box(6.65, 7.15, -9.0, -8.15, U_Z, U_Z + 0.85)         # main bath: tub, vanity
    uf.box(4.95, 5.65, 3.0, 4.8, U_Z, U_Z + 0.55).box(6.5, 7.05, 3.6, 4.8, U_Z, U_Z + 0.85)                # bath A
    uf.box(8.5, 9.2, 3.0, 4.8, U_Z, U_Z + 0.55).box(7.35, 7.9, 3.6, 4.8, U_Z, U_Z + 0.85)                  # bath B
    uf.finish()

    uc = Builder('KH_Upper_Ceiling', C['UpperCeil'], M['clay'])
    uc.box(BX0, BX1, BY0, BY1, U_Z + U_H, EAVE_Z)
    uc.finish()

    # ------------------------------------------------------------------ roofs, porch, lanai
    r = Builder('KH_Roof', C['Roof'], M['clay'])
    r.hip_roof(BX0 - 0.45, BX1 + 0.45, BY0 - 0.45, BY1 + 0.45, EAVE_Z)
    r.finish()

    LX = BX1 + 3.6                                             # outer edge of the lanai
    p = Builder('KH_Porch_Lanai', C['Ground'], M['clay'])
    p.box(-1.8, 0, -1.8, 1.8, -0.20, -0.02)                   # entry porch slab
    for py in (-1.6, 1.4):
        p.box(-1.75, -1.55, py, py + 0.2, -0.02, 2.6)         # porch posts
    p.box(BX1, LX, -5.2, 2.4, -0.20, -0.02)                   # lanai slab, off the main living room
    for ly in (-5.1, -1.5, 2.1):
        p.box(LX - 0.25, LX - 0.05, ly, ly + 0.2, -0.02, 2.62)   # lanai posts
    p.finish()
    pr = Builder('KH_Porch_Lanai_Roofs', C['GroundCeil'], M['clay'])
    pr.prism([(-2.0, 2.6), (2.0, 2.6), (0.0, 2.6 + 2.0 * PITCH)], 'X', -2.0, 0.0)                 # front gable over the entry
    pr.prism([(BX1, 2.95), (LX + 0.3, 2.62), (LX + 0.3, 2.74), (BX1, 3.07)], 'Y', -5.5, 2.7)      # lanai roof
    pr.finish()

    # ------------------------------------------------------------------ site
    lawn = Builder('KH_Lawn', C['Site'], M['lawn'])
    lawn.box(-90, 60, -75, 70, -0.60, -0.15)
    lawn.finish()

    FIRE = (27.5, 6.8)                                         # firepit centre
    hard = Builder('KH_Hardscape', C['Site'], M['paving'])
    hard.box(-10.6, 0, -10.9, -5.5, -0.25, -0.02)             # driveway
    hard.box(-3.2, -1.8, -0.6, 0.6, -0.25, -0.06)             # front walk: porch to driveway
    hard.box(-3.2, -2.0, -5.5, -0.6, -0.25, -0.06)
    hard.cylinder(*FIRE, -0.25, -0.08, 2.2, 32)               # firepit paver circle
    hard.box(14.1, 15.7, 5.6, 6.6, -0.25, -0.10)              # equipment pad, south side yard
    hard.finish()

    deck = Builder('KH_PoolDeck', C['Site'], M['paving'])
    deck.box(LX, 28.0, -9.5, 4.5, -0.45, -0.02)
    deck_obj = deck.finish()
    pool_outline = rounded_rect(20.1, 24.4, -7.0, 1.5, 1.6)   # 4.3 x 8.5 m
    cutter = Builder('KH_PoolCutter', C['Site'], M['paving'])
    cutter.prism(pool_outline, 'Z', -1.0, 0.5)
    apply_boolean_difference(deck_obj, cutter.finish())
    water = Builder('KH_PoolWater', C['Site'], M['water'])
    water.prism(pool_outline, 'Z', -0.44, -0.12)
    water.finish()

    street = Builder('KH_Street', C['Site'], M['asphalt'])
    BULB = (-23.0, -5.5, 13.0)                                 # cul-de-sac centre x, y, radius
    street.cylinder(BULB[0], BULB[1], -0.30, -0.13, BULB[2], 48)
    street.box(-90, BULB[0] - 10, BULB[1] - 4.0, BULB[1] + 4.0, -0.30, -0.135)   # a hair lower: no shared face with the bulb
    street.finish()

    yard = Builder('KH_Yard', C['Site'], M['clay'])
    FENCE_H, FT = 1.8, 0.08
    FN, FS, FB = -15.5, 9.5, 31.5                              # north, south and back fence lines
    yard.box(3.0, FB, FN, FN + FT, -0.15, FENCE_H)
    yard.box(3.0, FB, FS - FT, FS, -0.15, FENCE_H)
    yard.box(FB - FT, FB, FN, FS, -0.15, FENCE_H)
    yard.box(3.0, 3.0 + FT, FN, BY0, -0.15, FENCE_H)           # north return to the house
    yard.box(3.0, 3.0 + FT, BY1 + 1.1, FS, -0.15, FENCE_H)     # south return, gate gap beside the house
    yard.cylinder(*FIRE, -0.08, 0.32, 0.55, 20)                # firepit
    for i in range(5):
        a = math.radians(200 + i * 62)
        yard.rbox(FIRE[0] + 1.55 * math.cos(a), FIRE[1] + 1.55 * math.sin(a), -0.08, 0.42, 0.6, 0.6, math.degrees(a))  # firepit chairs
    POSTS = ((27.8, -9.3), (27.8, 4.3))
    for px, py in POSTS:
        yard.box(px - 0.06, px + 0.06, py - 0.06, py + 0.06, -0.02, 3.0)   # string-light posts, far deck corners
    yard.box(9.0, 9.9, 5.6, 6.5, -0.15, 0.85)                  # AC condenser
    yard.box(14.3, 15.5, 5.7, 6.5, -0.10, 0.50)                # pool pump + filter
    yard.box(-1.0, -0.15, -4.6, -1.9, -0.15, 1.0)              # viburnum hedge under the dining window
    yard.box(-1.0, -0.15, 1.9, 4.6, -0.15, 1.0)                # and under the front living window
    yard.box(-11.3, -10.8, -12.4, -11.5, -0.15, 1.45)          # mailbox cluster
    yard.box(-11.1, -11.0, 7.0, 7.9, 0.4, 1.3)                 # HOA sign
    yard.box(-11.3, -11.1, -13.1, -12.9, -0.15, 8.0).box(-13.3, -11.1, -13.05, -12.95, 7.85, 8.0)   # streetlight + arm
    for ly in (-8.6, -7.4):
        yard.box(25.3, 27.2, ly, ly + 0.65, -0.02, 0.32)       # loungers on the deck
    yard.finish()

    # String lights: zig-zag from the lanai fascia to the two far posts, with sag.
    fascia = ((LX + 0.3, -5.0, 2.62), (LX + 0.3, -1.4, 2.62), (LX + 0.3, 2.2, 2.62))
    runs = ((fascia[0], (*POSTS[0], 3.0)), ((*POSTS[0], 3.0), fascia[1]), (fascia[1], (*POSTS[1], 3.0)), ((*POSTS[1], 3.0), fascia[2]))
    bulbs = Builder('KH_StringLight_Bulbs', C['Site'], M['standin'])
    for i, (a, b) in enumerate(runs):
        a, b = Vector(a), Vector(b)
        length = (b - a).length
        n = max(2, int(length / 0.6))
        cu = bpy.data.curves.new(f'KH_StringLight_{i}', 'CURVE')
        cu.dimensions, cu.bevel_depth = '3D', 0.012
        sp = cu.splines.new('POLY')
        sp.points.add(n)
        for k in range(n + 1):
            t = k / n
            pt = a.lerp(b, t)
            pt.z -= 0.045 * length * 4 * t * (1 - t)           # sag: about 4.5% of the span at the middle
            sp.points[k].co = (*pt, 1)
            if 0 < k < n:
                bulbs.sphere(pt.x, pt.y, pt.z - 0.07, 0.045)
        cu.materials.append(M['clay'])
        C['Site'].objects.link(bpy.data.objects.new(cu.name, cu))
    bulbs.finish()

    # Vegetation masses.
    veg = Builder('KH_Vegetation', C['Veg'], M['lawn'])
    veg.cylinder(-5.0, 8.0, -0.15, 7.2, 0.18, 10).sphere(-5.0, 8.0, 7.6, 2.3, 0.55)        # queen palm
    veg.cylinder(-3.0, 7.5, -0.15, 2.4, 0.10, 8).sphere(-3.0, 7.5, 3.4, 1.7, 0.9)          # crape myrtle
    veg.cylinder(36.5, -9.0, -0.15, 5.0, 0.45, 10).sphere(36.5, -9.0, 8.5, 6.0, 0.75)      # live oak behind the back fence
    veg.cylinder(8.0, -22.0, -0.15, 4.5, 0.40, 10).sphere(8.0, -22.0, 7.5, 5.0, 0.75)      # neighbour's oak, north side
    veg.finish()

    # Neighbouring houses as plain masses, for the street read.
    ctx = Builder('KH_Neighbours', C['Context'], M['context'])
    for x0, x1, y0, y1, h in ((1, 13, 13.5, 26.5, 5.6), (1, 13, -33.0, -20.0, 5.6), (-34, -22, -35, -22.5, 3.0), (-35, -23, 11.5, 24, 5.6), (-48, -37, 4, 16, 3.0), (-48, -37, -27, -15, 5.6)):
        ctx.box(x0, x1, y0, y1, -0.15, h)
        ctx.hip_roof(x0 - 0.45, x1 + 0.45, y0 - 0.45, y1 + 0.45, h)
    ctx.finish()

    # ------------------------------------------------------------------ scale stand-ins
    s = Builder('KH_ScaleStandIns', C['StandIns'], M['standin'])
    def person(x, y, z=0.0):
        s.cylinder(x, y, z, z + 1.47, 0.20, 12).sphere(x, y, z + 1.62, 0.13)   # 1.75 m
    def car(cx, cy, yaw, length=4.6, width=1.85, height=1.45, lift=0.0):
        z = -0.13 + 0.18 + lift
        s.rbox(cx, cy, z, z + 0.62, length, width, yaw)
        c, sn = math.cos(math.radians(yaw)), math.sin(math.radians(yaw))
        s.rbox(cx - 0.25 * c, cy - 0.25 * sn, z + 0.62, z + height - 0.18, length * 0.52, width * 0.9, yaw)
    for x, y in ((3.9, -3.45), (3.9, -2.95), (4.2, -2.0),                       # beer pong: far end, one watching
                 (9.4, -4.3), (12.6, -4.3), (9.3, -1.2), (12.35, 0.1),          # kitchen, main living room, on aux
                 (16.3, 0.4), (15.8, 1.6), (18.7, 0.0), (26.1, -5.0), (26.6, -5.7),   # lanai, deck, by the loungers
                 (25.0, 8.6), (28.9, 5.9), (-4.5, -8.25), (-6.5, 2.0)):         # firepit, driveway, lawn
        person(x, y, -0.02 if x > BX1 or x < 0 else 0.0)
    person(8.0, -2.0, U_Z)                                       # one in the upstairs corridor
    s.box(9.5, 10.4, 0.1, 0.4, 0, 0.55).box(10.4, 10.65, 0.15, 0.35, 0.35, 0.72)    # Grizzly (about 60 cm at the shoulder)
    car(-3.4, -9.6, 0); car(-4.0, -6.9, 0)                       # two sedans in the driveway
    car(-4.4, 3.3, 0, 5.6, 2.05, 1.95, 0.25)                    # lifted pickup on the lawn
    for ang in (250, 300, 100):                                  # more cars around the bulb
        a = math.radians(ang)
        car(BULB[0] + (BULB[2] - 1.3) * math.cos(a), BULB[1] + (BULB[2] - 1.3) * math.sin(a), ang + 90)
    s.finish()

    # ------------------------------------------------------------------ labels (plan renders only)
    L = M['label']
    for text, x, y in (('GARAGE', 3.2, -8.2), ('DINING AREA', 2.4, -2.0), ('(beer pong)', 2.4, -4.4), ('FOYER', 1.7, 0.0),
                       ('FRONT LIVING', 2.4, 2.0), ('HALL', 6.6, 0.0), ('MAIN LIVING ROOM', 11.2, -3.3), ('AUX', 12.5, -1.0),
                       ('KITCHEN', 11.2, -7.4), ('NOOK', 11.2, -9.0), ('BEDROOM 2', 11.0, 1.5), (names.get(2, ''), 11.0, 2.05),
                       ('BATH', 6.8, 3.7), ('WC', 5.7, 1.6), ('CLOSET', 7.7, 1.85), ('STAIR UP', 5.45, -3.4), ('COATS', 8.05, -2.5),
                       ('PASSAGE', 7.2, -4.6), ('PANTRY', 7.7, -6.7), ('LAUNDRY', 7.7, -9.0)):
        if text:
            label(text, x, y, PLAN_CUT - 0.05, C['Labels_Ground'], L, 0.30)
    for text, x, y in (('LANAI', 15.3, 1.7), ('POOL', 22.25, -2.75), ('POOL DECK', 22.5, 3.3), ('FIREPIT', 23.6, 6.8),
                       ('DRIVEWAY', -6.5, -8.2), ('CUL-DE-SAC', -22.0, -5.5), ('FRONT LAWN', -6.0, 4.0), ('SIDE YARD', 9.0, 7.6)):
        label(text, x, y, PLAN_CUT - 0.05, C['Labels_Site'], L, 0.55)
    for text, x, y in (('MOVIE ROOM', 4.3, -6.3), ('SCREEN', 5.6, -8.8), (f'BR 1 - {names.get(1, "")}', 11.2, -9.6), ('MAIN BATH', 7.65, -10.3),
                       ('CLOSET', 7.65, -6.6), ('HALL', 4.0, -4.6), (f'BR 3 - {names.get(3, "")}', 11.2, -3.0), (f'BR 4 - {names.get(4, "")}', 11.4, 2.3),
                       (f'BR 5 - {names.get(5, "")}', 2.4, 2.3), (f'BR 6 - {names.get(6, "")}', 2.4, -3.0), ('BATH A', 6.0, 2.6),
                       ('BATH B', 8.25, 2.6), ('LINEN', 6.05, -0.3), ('STAIR', 6.05, -2.6)):
        label(text, x, y, U_Z + PLAN_CUT - 0.05, C['Labels_Upper'], L, 0.30)

    # ------------------------------------------------------------------ light
    world = bpy.data.worlds.new('KH_NeutralSky')
    world.use_nodes = True
    bg = world.node_tree.nodes['Background']
    bg.inputs['Color'].default_value = (0.80, 0.88, 1.0, 1)
    bg.inputs['Strength'].default_value = 1.0
    scene.world = world

    # Neutral review sun: late morning, from the south-south-east (elevation 55, azimuth 150).
    # Compass to scene: north = -Y, east = -X.
    el, az = math.radians(55), math.radians(150)
    to_sun = Vector((-math.sin(az) * math.cos(el), -math.cos(az) * math.cos(el), math.sin(el)))
    sun = bpy.data.lights.new('KH_Sun', 'SUN')
    sun.energy, sun.angle = 3.5, math.radians(2.0)
    sun_obj = bpy.data.objects.new('KH_Sun', sun)
    sun_obj.rotation_euler = (-to_sun).to_track_quat('-Z', 'Y').to_euler()
    C['Site'].objects.link(sun_obj)

    # Plain ceiling fills so interiors read in the clay pass (stand-ins for the real practicals).
    def fill(x, y, z, watts=90, size=1.2):
        light = bpy.data.lights.new('KH_Fill', 'AREA')
        light.energy, light.size = watts, size
        obj = bpy.data.objects.new('KH_Fill', light)
        obj.location = (x, y, z)
        C['InteriorLights'].objects.link(obj)
    for x, y in ((2.4, -3.2), (2.4, 3.1), (2.4, 0.0), (6.8, 0.0), (11.2, -1.8), (11.2, -6.8), (11.2, -10.0), (6.8, -4.6),
                 (3.2, -8.2), (11.2, 3.0), (6.8, 3.9), (5.7, 1.85), (7.65, -9.7)):
        fill(x, y, G_H - 0.05)
    for x, y in ((3.2, -8.2), (11.2, -7.6), (7.65, -9.6), (7.65, -6.6), (6.0, -4.6), (8.05, -1.5), (7.0, 1.0), (11.2, -1.8),
                 (11.4, 2.7), (2.4, 2.5), (2.4, -2.0), (6.0, 3.3), (8.25, 3.3), (6.05, -2.5)):
        fill(x, y, U_Z + U_H - 0.05)

    # ------------------------------------------------------------------ cameras
    cams = {}
    def camera(name, loc, target, lens, ev=0.0, profile='default'):
        cam = bpy.data.cameras.new(name)
        cam.lens, cam.sensor_width, cam.clip_start, cam.clip_end = lens, 36.0, 0.05, 500.0
        obj = bpy.data.objects.new(name, cam)
        obj.location = loc
        obj.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat('-Z', 'Y').to_euler()
        C['Cameras'].objects.link(obj)
        cams[name] = {'obj': obj, 'ev': ev, 'profile': profile}
    def plan(name, cx, cy, width, profile, floor_z):
        cam = bpy.data.cameras.new(name)
        cam.type, cam.ortho_scale, cam.clip_end = 'ORTHO', width, 500.0
        cam.clip_start = 60.0 - (floor_z + PLAN_CUT)            # the camera's near clip is the plan's cut plane
        obj = bpy.data.objects.new(name, cam)
        obj.location = (cx, cy, 60.0)                           # straight down: image right = +X (west), image up = +Y (south)
        C['Cameras'].objects.link(obj)
        cams[name] = {'obj': obj, 'ev': -0.6, 'profile': profile}

    FP = 1.68   # first-person eye height
    camera('CAM_01_Street_Hero', (-21.0, 5.5, 1.7), (2.0, -3.5, 2.9), 30)
    camera('CAM_02_Front_Door', (0.55, 0.0, FP), (13.0, -0.6, 1.3), 21, ev=0.5)
    camera('CAM_03_Living_Aux', (9.2, -3.9, FP), (13.2, -0.4, 1.15), 21, ev=0.5)
    camera('CAM_04_Kitchen_Island', (11.1, -8.4, FP), (11.0, -1.5, 1.0), 21, ev=0.5)
    camera('CAM_05_BeerPong', (0.7, -3.2, 1.05), (4.5, -3.2, 0.9), 24, ev=0.5)
    camera('CAM_06_Stairs_Landing', (6.65, -4.7, U_Z + FP), (5.5, -2.0, 0.9), 21, ev=0.5)
    camera('CAM_07_Hallway_Up', (3.3, -4.6, U_Z + FP), (8.8, -4.5, U_Z + 1.3), 21, ev=0.0)
    camera('CAM_07b_Bedroom_Wake', (12.9, -0.9, U_Z + 0.98), (9.3, -2.6, U_Z + 1.15), 21, ev=0.5)
    camera('CAM_08_Kelsey_Door', (8.95, -4.6, U_Z + FP), (3.0, -4.4, U_Z + 1.1), 21, ev=0.0)
    camera('CAM_09_Lanai_Out', (14.0, -3.6, FP), (24.0, -1.5, 0.4), 21, ev=0.3)
    camera('CAM_10_Pool_Back', (27.3, 0.5, 1.7), (13.5, -3.0, 2.4), 30)
    camera('CAM_11_Firepit', (29.2, 8.2, 1.1), (19.0, -2.5, 1.5), 30)
    camera('CAM_12_Garage_Drive', (5.6, -7.0, FP), (-12.0, -8.5, 1.0), 21, ev=0.3)
    camera('CAM_13_Movie_Room', (0.9, -5.9, U_Z + FP), (6.4, -9.0, U_Z + 1.3), 21, ev=0.5)
    plan('PLAN_Site', 10.0, -3.0, 48.0, 'plan_ground', 0.0)
    plan('PLAN_Ground', 8.0, -3.1, 34.0, 'plan_ground', 0.0)
    plan('PLAN_Upper', 8.0, -3.1, 34.0, 'plan_upper', U_Z)

    return scene, C, cams


# ---- rendering ------------------------------------------------------------------------

HIDDEN = {
    'default': {'Labels_Site', 'Labels_Ground', 'Labels_Upper'},
    'plan_ground': {'GroundCeil', 'Upper', 'UpperCeil', 'Roof', 'Veg', 'InteriorLights', 'Labels_Upper'},
    'plan_upper': {'UpperCeil', 'Roof', 'Veg', 'InteriorLights', 'Labels_Site', 'Labels_Ground'},
}


def configure_cycles(scene, samples):
    scene.render.engine = 'CYCLES'
    scene.cycles.device = 'CPU'
    scene.cycles.samples = samples
    scene.cycles.use_adaptive_sampling = True
    scene.cycles.adaptive_threshold = 0.02
    scene.cycles.use_denoising = True
    scene.cycles.max_bounces = 8
    scene.cycles.diffuse_bounces = 4
    scene.view_settings.view_transform = 'AgX'
    scene.view_settings.look = 'None'
    scene.render.image_settings.file_format = 'PNG'
    scene.render.resolution_percentage = 100


def render(scene, C, cams, names, out_dir, res, samples):
    configure_cycles(scene, samples)
    os.makedirs(out_dir, exist_ok=True)
    for name in names:
        cam = cams[name]
        for key, coll in C.items():
            coll.hide_render = key in HIDDEN[cam['profile']]
        scene.camera = cam['obj']
        scene.view_settings.exposure = cam['ev']
        scene.render.resolution_x, scene.render.resolution_y = res
        scene.render.filepath = os.path.join(out_dir, f'{name}.png')
        bpy.ops.render.render(write_still=True)
        print(f'[blockout] rendered {name}', flush=True)


def main():
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else sys.argv[1:]
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('--render', nargs='*', metavar='CAMERA', help='"all", or camera names; omit to only build')
    ap.add_argument('--out', default=os.path.join(HERE, 'renders'))
    ap.add_argument('--res', default='1280x720')
    ap.add_argument('--samples', type=int, default=96)
    ap.add_argument('--save-blend', metavar='PATH', help='also write the built scene as a .blend')
    args = ap.parse_args(argv)

    scene, C, cams = build()
    if args.save_blend:
        bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath(args.save_blend))
        print(f'[blockout] saved {args.save_blend}', flush=True)
    if args.render is not None:
        wanted = list(cams) if (not args.render or 'all' in args.render) else args.render
        unknown = [n for n in wanted if n not in cams]
        if unknown:
            sys.exit(f'unknown camera(s): {", ".join(unknown)}. Known: {", ".join(cams)}')
        w, h = (int(v) for v in args.res.lower().split('x'))
        render(scene, C, cams, wanted, args.out, (w, h), args.samples)


if __name__ == '__main__':
    main()
