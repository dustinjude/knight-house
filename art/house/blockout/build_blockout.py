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
RISE, RUN, RISERS = 0.19, 0.255, 16     # 16 x 0.19 = 3.04
PITCH = 5 / 12
PLAN_CUT = 1.5          # plan renders are cut this far above the floor, so door openings show

# House body: X 0..12 (front to back), Y -6.5..8 (north to south).
BX0, BX1, BY0, BY1 = 0.0, 12.0, -6.5, 8.0
# Double-height foyer: no upper floor here.
VOID = (0.0, 4.5, -1.5, 2.2)
STAIR_X0 = 4.5 - (RISERS - 1) * RUN     # stair rises toward +X and lands at X = 4.5
STAIR_Y0, STAIR_Y1 = 1.2, 2.2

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
    g = Builder('KH_Ground_Walls', C['Ground'], M['clay'])
    # Exterior. Front and back span the full width; the side walls fit between them.
    g.wall('y', BX0, BY0, BY1, 0, G_H, EXT_T, '+', openings=[
        (-4.2, -2.6, 0.90, 2.03),            # bedroom 1 window
        (-0.455, 0.455, 0.0, DOOR_H),        # front door (91 cm entry door)
        (2.7, 7.5, 0.0, 2.13),               # double garage door
    ])
    g.wall('y', BX1, BY0, BY1, 0, G_H, EXT_T, '-', openings=[
        (-5.0, -2.0, 0.0, 2.03),             # living room slider to lanai
        (-0.8, 1.6, 0.0, 2.03),              # beer-pong nook slider to lanai
        (5.6, 7.2, 1.07, 2.03),              # kitchen window over the counter
    ])
    g.wall('x', BY0, BX0 + EXT_T, BX1 - EXT_T, 0, G_H, EXT_T, '+', openings=[
        (1.2, 1.8, 1.40, 2.03),              # bath 1
        (5.8, 7.0, 0.90, 2.03), (9.8, 11.0, 0.90, 2.03),   # living room, either side of the TV
    ])
    g.wall('x', BY1, BX0 + EXT_T, BX1 - EXT_T, 0, G_H, EXT_T, '-', openings=[
        (9.4, 10.9, 1.07, 2.03),             # kitchen side window
    ])
    # Bedroom 1 suite (Kelsey + Taran): X 0..5.2, Y -6.5..-1.5.
    g.wall('x', -1.5, EXT_T, 5.2, 0, G_H)                                   # suite | foyer
    g.wall('y', 5.2, BY0 + EXT_T, -1.5, 0, G_H, openings=[(-2.5, -2.5 + DOOR_W, 0, DOOR_H)])   # suite | living, bedroom door
    g.wall('x', -4.7, EXT_T, 5.2, 0, G_H, openings=[(1.6, 1.6 + DOOR_W, 0, DOOR_H), (3.75, 3.75 + DOOR_W, 0, DOOR_H)])  # bath + closet doors
    g.wall('y', 3.2, BY0 + EXT_T, -4.7, 0, G_H)                              # bath | closet
    # Garage and service block.
    g.wall('x', 2.2, EXT_T, 8.3, 0, G_H, 0.15, openings=[(6.9, 7.8, 0, DOOR_H)])   # garage/mud | foyer, opening to mud hall
    g.wall('y', 6.5, 2.2, BY1 - EXT_T, 0, G_H, 0.15, openings=[(2.9, 2.9 + DOOR_W, 0, DOOR_H)])   # garage | service, door to garage
    g.wall('y', 8.3, 2.2, BY1 - EXT_T, 0, G_H, openings=[(6.5, 6.5 + DOOR_W, 0, DOOR_H)])         # service | kitchen, laundry door
    g.wall('x', 4.4, 6.5, 8.3, 0, G_H, openings=[(7.0, 7.0 + DOOR_W, 0, DOOR_H)])                 # mud hall | half bath
    g.wall('x', 6.2, 6.5, 8.3, 0, G_H)                                                             # half bath | laundry
    # Stair: solid flight along the garage wall, plus a raked guard on its open side.
    for i in range(1, RISERS):
        g.box(STAIR_X0 + (i - 1) * RUN, STAIR_X0 + i * RUN, STAIR_Y0, STAIR_Y1, 0, i * RISE)
    gx = 4.39                                                  # guard stops where the loft half wall starts
    gz = (gx - STAIR_X0) * RISE / RUN
    g.prism([(STAIR_X0, 0.0), (gx, gz), (gx, gz + 0.95), (STAIR_X0, 0.95)], 'Y', STAIR_Y0 - 0.10, STAIR_Y0)
    g.finish()

    gf = Builder('KH_Ground_Floor', C['Ground'], M['floor'])
    gf.box(BX0, BX1, BY0, BY1, -0.20, 0.0)
    gf.finish()

    # Ground-floor ceiling = upper floor structure, everywhere except the foyer void.
    gc = Builder('KH_Upper_FloorSlab', C['GroundCeil'], M['floor'])
    gc.box(BX0, BX1, BY0, VOID[2], G_H, U_Z)
    gc.box(BX0, BX1, VOID[3], BY1, G_H, U_Z)
    gc.box(VOID[1], BX1, VOID[2], VOID[3], G_H, U_Z)
    gc.box(BX0, BX0 + EXT_T, VOID[2], VOID[3], G_H, U_Z)     # keeps the front wall continuous through the void
    gc.finish()

    # Ground-floor furniture stand-ins (clay): enough to judge clearances and sightlines.
    f = Builder('KH_Ground_Furniture', C['Ground'], M['clay'])
    f.box(8.9, 11.3, 3.0, 4.0, 0, 0.91)                       # kitchen island
    for sx in (9.3, 10.1, 10.9):
        f.cylinder(sx, 2.72, 0, 0.75, 0.19, 12)               # bar stools on the party side
    f.box(9.0, 11.36, 7.16, 7.8, 0, 0.91)                     # counter run, south wall
    f.box(11.16, 11.8, 4.9, 7.16, 0, 0.91)                    # counter run, back wall (sink under the window)
    f.box(9.0, 9.3, 7.47, 7.8, 1.37, 2.2)                     # upper cabinets either side of the side window
    f.box(11.0, 11.36, 7.47, 7.8, 1.37, 2.2)
    f.box(11.0, 11.8, 4.05, 4.85, 0, 1.78)                    # fridge
    f.box(9.9, 10.5, -1.40, 1.04, 0.70, 0.76)                 # beer-pong table top (2.44 x 0.61)
    for lx, ly in ((9.95, -1.33), (10.45, -1.33), (9.95, 0.97), (10.45, 0.97)):
        f.box(lx - 0.03, lx + 0.03, ly - 0.03, ly + 0.03, 0, 0.70)
    f.box(7.0, 9.8, -3.40, -2.45, 0, 0.42).box(7.0, 9.8, -2.70, -2.45, 0.42, 0.85)      # sectional, back to the party
    f.box(6.05, 7.0, -5.0, -2.45, 0, 0.42).box(6.05, 6.30, -5.0, -2.45, 0.42, 0.85)     # sectional return
    f.box(7.7, 8.9, -4.7, -4.1, 0, 0.40)                      # coffee table
    f.box(7.4, 9.3, -6.3, -5.9, 0, 0.50)                      # TV console
    f.box(7.63, 9.07, -6.3, -6.24, 0.95, 1.77)                # 65 inch TV
    f.box(11.2, 11.75, -6.25, -5.2, 0, 0.95)                  # aux / DJ console in the lanai-wall corner
    f.box(11.3, 11.7, -6.2, -5.85, 0.95, 1.75)                # speaker stack
    f.box(1.3, 2.82, -3.53, -1.56, 0, 0.55).box(1.3, 2.82, -1.66, -1.56, 0.55, 1.1)      # bedroom 1: queen bed + headboard
    f.box(4.55, 5.1, -4.5, -3.0, 0, 0.85)                     # bedroom 1: dresser
    f.box(0.3, 1.0, -6.2, -4.85, 0, 0.55)                     # bath 1: tub
    f.box(1.9, 3.1, -6.3, -5.8, 0, 0.85)                      # bath 1: vanity
    f.box(7.6, 8.2, 5.0, 5.5, 0, 0.85)                        # half bath vanity
    f.box(6.6, 7.3, 6.4, 7.7, 0, 0.9)                         # washer / dryer
    f.box(5.45, 6.3, 5.0, 7.7, 0, 1.8)                        # garage: shelving, storage bay
    f.box(5.6, 6.3, 4.1, 4.85, 0, 1.7)                        # garage: second fridge
    f.box(3.6, 5.2, 6.6, 7.7, 0, 0.6).box(1.2, 3.2, 6.9, 7.7, 0, 1.0)   # garage: boxes in the storage bay
    f.finish()

    # ------------------------------------------------------------------ upper floor
    u = Builder('KH_Upper_Walls', C['Upper'], M['clay'])
    u.wall('y', BX0, BY0, BY1, U_Z, U_H, EXT_T, '+', openings=[
        (-4.9, -3.1, 0.90, 2.03),            # bedroom 2
        (-0.7, 0.7, 0.45, 2.0),              # high window over the front door, lights the foyer
        (5.3, 7.1, 0.90, 2.03),              # bedroom 6
    ])
    u.wall('y', BX1, BY0, BY1, U_Z, U_H, EXT_T, '-', openings=[
        (-5.1, -3.3, 0.90, 2.03), (-0.5, 1.3, 0.90, 2.03), (4.4, 6.2, 0.90, 2.03),   # bedrooms 3, 4, 5 look over the pool
    ])
    u.wall('x', BY0, BX0 + EXT_T, BX1 - EXT_T, U_Z, U_H, EXT_T, '+', openings=[
        (1.5, 3.0, 0.90, 2.03), (5.9, 6.5, 1.40, 2.03), (9.2, 10.7, 0.90, 2.03),     # bedroom 2, bath A, bedroom 3
    ])
    u.wall('x', BY1, BX0 + EXT_T, BX1 - EXT_T, U_Z, U_H, EXT_T, '-', openings=[
        (2.0, 3.5, 0.90, 2.03), (9.2, 10.7, 0.90, 2.03),                             # bedroom 6, bedroom 5
    ])
    u.wall('x', -1.5, EXT_T, 4.5, U_Z, U_H)                                          # bedroom 2 | foyer void
    u.wall('x', 2.2, EXT_T, 6.8, U_Z, U_H)                                           # closet + bath B | void and landing
    u.wall('y', 4.5, BY0 + EXT_T, -1.5, U_Z, U_H, openings=[(-3.6, -3.6 + DOOR_W, 0, DOOR_H)])     # bedroom 2 door
    u.wall('x', -4.2, 4.5, 8.0, U_Z, U_H, openings=[(5.5, 5.5 + DOOR_W, 0, DOOR_H)])              # bath A door
    u.wall('y', 8.0, BY0 + EXT_T, BY1 - EXT_T, U_Z, U_H, openings=[
        (-3.8, -3.8 + DOOR_W, 0, DOOR_H), (-0.2, -0.2 + DOOR_W, 0, DOOR_H), (3.2, 3.2 + DOOR_W, 0, DOOR_H)])   # bedrooms 3, 4, 5
    u.wall('x', -1.9, 8.0, BX1 - EXT_T, U_Z, U_H)                                    # bedroom 3 | 4
    u.wall('x', 2.7, 8.0, BX1 - EXT_T, U_Z, U_H)                                     # bedroom 4 | 5
    u.wall('y', 6.8, 2.2, BY1 - EXT_T, U_Z, U_H, openings=[(2.9, 2.9 + DOOR_W, 0, DOOR_H), (4.7, 4.7 + DOOR_W, 0, DOOR_H)])  # bath B, bedroom 6
    u.wall('x', 4.4, EXT_T, 6.8, U_Z, U_H, openings=[(1.5, 1.5 + DOOR_W, 0, DOOR_H)])              # bedroom 6 | its closet + bath B
    u.wall('y', 4.5, 2.2, 4.4, U_Z, U_H)                                             # closet | bath B
    u.wall('x', 6.0, 6.8, 8.0, U_Z, U_H, openings=[(7.0, 7.0 + DOOR_W, 0, DOOR_H)])  # linen closet at the end of the hall
    u.box(4.39, 4.49, VOID[2] + INT_T / 2, STAIR_Y0, U_Z, U_Z + 1.06)                # half wall: loft overlooks the foyer
    u.finish()

    uf = Builder('KH_Upper_Furniture', C['Upper'], M['clay'])
    def bed(x0, y0, along_x=True, w=1.37, l=1.9):
        (uf.box(x0, x0 + l, y0, y0 + w, U_Z, U_Z + 0.55) if along_x else uf.box(x0, x0 + w, y0, y0 + l, U_Z, U_Z + 0.55))
    def desk(x0, x1, y0, y1):
        uf.box(x0, x1, y0, y1, U_Z + 0.70, U_Z + 0.75)
        for lx, ly in ((x0, y0), (x1 - 0.05, y0), (x0, y1 - 0.05), (x1 - 0.05, y1 - 0.05)):
            uf.box(lx, lx + 0.05, ly, ly + 0.05, U_Z, U_Z + 0.70)
    bed(0.3, -3.2); desk(1.2, 2.4, -6.25, -5.65)              # bedroom 2
    bed(9.9, -6.2); desk(8.15, 8.75, -5.9, -4.7)              # bedroom 3
    bed(9.9, 1.2); desk(10.4, 11.6, -1.75, -1.15)             # bedroom 4 (the wake-up camera is on this bed)
    bed(9.9, 6.3); desk(8.15, 8.75, 4.6, 5.8)                 # bedroom 5
    bed(0.3, 6.3); desk(4.2, 5.4, 4.55, 5.15)                 # bedroom 6
    uf.box(4.6, 5.5, -1.3, 0.6, U_Z, U_Z + 0.42).box(4.6, 4.8, -1.3, 0.6, U_Z + 0.42, U_Z + 0.85)   # loft futon against the half wall
    uf.box(4.7, 5.4, -6.2, -4.5, U_Z, U_Z + 0.55).box(6.8, 7.9, -6.3, -5.8, U_Z, U_Z + 0.85)        # bath A: tub, vanity
    uf.box(4.7, 5.4, 2.4, 4.2, U_Z, U_Z + 0.55).box(5.6, 6.6, 3.9, 4.3, U_Z, U_Z + 0.85)            # bath B: tub, vanity
    uf.finish()

    uc = Builder('KH_Upper_Ceiling', C['UpperCeil'], M['clay'])
    uc.box(BX0, BX1, BY0, BY1, U_Z + U_H, EAVE_Z)
    uc.finish()

    # ------------------------------------------------------------------ roofs, porch, lanai
    r = Builder('KH_Roof', C['Roof'], M['clay'])
    r.hip_roof(BX0 - 0.45, BX1 + 0.45, BY0 - 0.45, BY1 + 0.45, EAVE_Z)
    r.finish()

    p = Builder('KH_Porch_Lanai', C['Ground'], M['clay'])
    p.box(-1.8, 0, -1.8, 1.8, -0.20, -0.02)                   # entry porch slab
    for py in (-1.6, 1.4):
        p.box(-1.75, -1.55, py, py + 0.2, -0.02, 2.6)         # porch posts
    p.box(12.0, 15.6, BY0, 2.2, -0.20, -0.02)                 # lanai slab
    for ly in (-6.4, -2.25, 2.0):
        p.box(15.35, 15.55, ly, ly + 0.2, -0.02, 2.62)        # lanai posts
    p.finish()
    pr = Builder('KH_Porch_Lanai_Roofs', C['GroundCeil'], M['clay'])
    pr.prism([(-2.0, 2.6), (2.0, 2.6), (0.0, 2.6 + 2.0 * PITCH)], 'X', -2.0, 0.0)           # front gable over the entry
    pr.prism([(12.0, 2.95), (15.9, 2.62), (15.9, 2.74), (12.0, 3.07)], 'Y', BY0 - 0.3, 2.5)  # lanai roof
    pr.finish()

    # ------------------------------------------------------------------ site
    lawn = Builder('KH_Lawn', C['Site'], M['lawn'])
    lawn.box(-90, 60, -70, 70, -0.60, -0.15)
    lawn.finish()

    hard = Builder('KH_Hardscape', C['Site'], M['paving'])
    hard.box(-10.6, 0, 2.4, 7.8, -0.25, -0.02)                # driveway
    hard.box(-3.2, -1.8, -0.6, 0.6, -0.25, -0.06)             # front walk
    hard.box(-3.2, -2.0, 0.6, 2.4, -0.25, -0.06)
    hard.cylinder(26.0, 9.2, -0.25, -0.08, 2.2, 32)           # firepit paver circle
    hard.box(12.6, 14.2, 8.6, 9.6, -0.25, -0.10)              # equipment pad
    hard.finish()

    deck = Builder('KH_PoolDeck', C['Site'], M['paving'])
    deck.box(15.6, 26.5, -8.5, 5.5, -0.45, -0.02)
    deck_obj = deck.finish()
    pool_outline = rounded_rect(18.6, 22.9, -6.0, 2.5, 1.6)   # 4.3 x 8.5 m
    cutter = Builder('KH_PoolCutter', C['Site'], M['paving'])
    cutter.prism(pool_outline, 'Z', -1.0, 0.5)
    apply_boolean_difference(deck_obj, cutter.finish())
    water = Builder('KH_PoolWater', C['Site'], M['water'])
    water.prism(pool_outline, 'Z', -0.44, -0.12)
    water.finish()

    street = Builder('KH_Street', C['Site'], M['asphalt'])
    BULB = (-23.0, 2.5, 13.0)                                  # cul-de-sac centre x, y, radius
    street.cylinder(BULB[0], BULB[1], -0.30, -0.13, BULB[2], 48)
    street.box(-90, BULB[0] - 10, BULB[1] - 4.0, BULB[1] + 4.0, -0.30, -0.135)   # a hair lower: no shared face with the bulb
    street.finish()

    yard = Builder('KH_Yard', C['Site'], M['clay'])
    FENCE_H, FT = 1.8, 0.08
    yard.box(3.0, 30.0, -11.0, -11.0 + FT, -0.15, FENCE_H)     # north fence
    yard.box(3.0, 30.0, 13.0 - FT, 13.0, -0.15, FENCE_H)       # south fence
    yard.box(30.0 - FT, 30.0, -11.0, 13.0, -0.15, FENCE_H)     # back fence
    yard.box(3.0, 3.0 + FT, -11.0, BY0, -0.15, FENCE_H)        # north return to the house
    yard.box(3.0, 3.0 + FT, BY1 + 1.1, 13.0, -0.15, FENCE_H)   # south return, gate gap beside the house
    yard.cylinder(26.0, 9.2, -0.08, 0.32, 0.55, 20)            # firepit
    for i in range(5):
        a = math.radians(200 + i * 62)
        yard.rbox(26.0 + 1.55 * math.cos(a), 9.2 + 1.55 * math.sin(a), -0.08, 0.42, 0.6, 0.6, math.degrees(a))  # firepit chairs
    POSTS = ((26.3, -8.3), (26.3, 5.3))
    for px, py in POSTS:
        yard.box(px - 0.06, px + 0.06, py - 0.06, py + 0.06, -0.02, 3.0)   # string-light posts, far deck corners
    yard.box(9.0, 9.9, 8.6, 9.5, -0.15, 0.85)                  # AC condenser
    yard.box(12.8, 14.0, 8.7, 9.5, -0.10, 0.50)                # pool pump + filter
    yard.box(-1.0, -0.15, -6.3, -2.2, -0.15, 1.0)              # viburnum hedge under the bedroom 1 window
    yard.box(-11.4, -10.9, -6.6, -5.7, -0.15, 1.45)            # mailbox cluster
    yard.box(-11.1, -11.0, -9.4, -8.5, 0.4, 1.3)               # HOA sign
    yard.box(-11.3, -11.1, 10.4, 10.6, -0.15, 8.0).box(-13.3, -11.1, 10.45, 10.55, 7.85, 8.0)   # streetlight + arm
    # Loungers on the deck.
    for ly in (-7.6, -6.4):
        yard.box(23.8, 25.7, ly, ly + 0.65, -0.02, 0.32)
    yard.finish()

    # String lights: zig-zag from the lanai fascia to the two far posts, with sag.
    fascia = ((15.9, -6.3, 2.62), (15.9, -2.1, 2.62), (15.9, 2.0, 2.62))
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
    veg.cylinder(-7.5, -6.8, -0.15, 7.2, 0.18, 10).sphere(-7.5, -6.8, 7.6, 2.3, 0.55)      # queen palm
    veg.cylinder(-8.5, -9.8, -0.15, 2.4, 0.10, 8).sphere(-8.5, -9.8, 3.4, 1.7, 0.9)        # crape myrtle
    veg.cylinder(35.0, -7.0, -0.15, 5.0, 0.45, 10).sphere(35.0, -7.0, 8.5, 6.0, 0.75)      # live oak behind the back fence
    veg.cylinder(8.0, -17.0, -0.15, 4.5, 0.40, 10).sphere(8.0, -17.0, 7.5, 5.0, 0.75)      # neighbour's oak, north side
    veg.finish()

    # Neighbouring houses as plain masses, for the street read.
    ctx = Builder('KH_Neighbours', C['Context'], M['context'])
    for x0, x1, y0, y1, h in ((1, 13, 16.5, 29.5, 5.6), (1, 13, -29.0, -16.0, 5.6), (-34, -22, -27, -14.5, 3.0), (-35, -23, 19.5, 32, 5.6), (-48, -37, 12, 24, 3.0), (-48, -37, -19, -7, 5.6)):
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
    for x, y in ((10.0, -2.2), (10.45, -2.15), (10.0, 1.75), (10.45, 1.8),      # beer pong, both ends
                 (9.3, 2.55), (11.6, 2.6), (6.2, -0.9), (10.8, -5.7),           # kitchen side of the nook, foyer edge, on aux
                 (14.6, -5.6), (14.4, 0.6), (17.2, 1.0), (24.6, -3.6), (25.1, -4.3), # lanai, deck, by the loungers
                 (23.4, 10.9), (27.4, 8.3), (-4.5, 5.15), (-6.5, 1.0)):         # firepit, driveway, lawn
        person(x, y, -0.02 if x > 12 or x < 0 else 0.0)
    person(5.9, -0.4, U_Z)                                       # one on the loft
    s.box(7.2, 8.1, -1.0, -0.7, 0, 0.55).box(8.1, 8.35, -0.95, -0.75, 0.35, 0.72)   # Grizzly (about 60 cm at the shoulder)
    car(-3.4, 3.8, 0); car(-4.0, 6.5, 0)                         # two sedans in the driveway
    car(-4.6, -9.6, 14, 5.6, 2.05, 1.95, 0.25)                   # lifted pickup on the lawn
    for ang in (250, 28, 72):                                    # more cars around the bulb
        a = math.radians(ang)
        car(BULB[0] + (BULB[2] - 1.3) * math.cos(a), BULB[1] + (BULB[2] - 1.3) * math.sin(a), ang + 90)
    s.finish()

    # ------------------------------------------------------------------ labels (plan renders only)
    L = M['label']
    for text, x, y in (('GARAGE', 3.2, 5.1), ('FOYER', 2.0, -0.2), ('(double height)', 2.0, -0.75), ('BEDROOM 1', 2.4, -2.4),
                       (names.get(1, ''), 3.4, -4.1), ('BATH', 1.5, -5.3), ('CLOSET', 4.2, -5.6), ('LIVING', 8.6, -5.3),
                       ('AUX', 10.6, -5.9), ('BEER PONG', 9.1, -0.2), ('KITCHEN', 10.0, 6.0), ('MUD', 7.4, 3.2),
                       ('HALF BATH', 7.4, 5.7), ('LAUNDRY', 7.6, 7.3), ('STAIR UP', 2.6, 1.7)):
        if text:
            label(text, x, y, PLAN_CUT - 0.05, C['Labels_Ground'], L, 0.30)
    for text, x, y in (('LANAI', 13.8, -5.4), ('POOL', 20.75, -1.75), ('POOL DECK', 20.75, 4.3), ('FIREPIT', 26.0, 11.7),
                       ('DRIVEWAY', -6.5, 5.1), ('CUL-DE-SAC', -22.0, 2.5), ('FRONT LAWN', -5.5, -9.5), ('SIDE YARD', 9.0, 10.5)):
        label(text, x, y, PLAN_CUT - 0.05, C['Labels_Site'], L, 0.55)
    for text, x, y in ((f'BR 2 - {names.get(2, "")}', 2.3, -4.6), (f'BR 3 - {names.get(3, "")}', 10.0, -3.4),
                       (f'BR 4 - {names.get(4, "")}', 10.0, -0.3), (f'BR 5 - {names.get(5, "")}', 10.0, 4.6),
                       (f'BR 6 - {names.get(6, "")}', 3.0, 5.6), ('LOFT', 6.2, -2.4), ('OPEN TO FOYER', 2.2, -0.4),
                       ('BATH A', 6.3, -5.2), ('BATH B', 5.65, 3.0), ('CLOSET', 2.3, 3.3), ('LINEN', 7.4, 7.0), ('HALL', 7.4, 4.3)):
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
    for x, y in ((2.6, -3.0), (8.6, -4.0), (7.0, 0.3), (10.3, 0.3), (10.0, 5.5), (3.2, 5.0), (7.4, 3.3), (1.6, -5.6)):
        fill(x, y, G_H - 0.05)
    for x, y in ((2.3, -4.0), (10.0, -4.2), (10.0, 0.4), (10.0, 5.3), (3.4, 6.2), (6.2, -1.0), (7.4, 4.2), (2.2, 0.3), (6.2, -5.3), (5.6, 3.3)):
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
    camera('CAM_01_Street_Hero', (-20.5, -4.6, 1.7), (2.0, 0.9, 2.9), 30)
    camera('CAM_02_Front_Door', (0.55, -0.25, FP), (12.0, -0.4, 1.35), 21, ev=0.5)
    camera('CAM_03_Living_Aux', (5.75, -1.9, FP), (11.5, -5.3, 1.15), 21, ev=0.5)
    camera('CAM_04_Kitchen_Island', (10.3, 6.8, FP), (10.0, 0.0, 1.0), 21, ev=0.5)
    camera('CAM_05_BeerPong', (10.2, -1.8, 1.05), (10.2, 2.5, 0.9), 24, ev=0.5)
    camera('CAM_06_Stairs_Landing', (5.4, 0.7, U_Z + FP), (0.3, 0.3, 1.3), 21, ev=0.5)
    camera('CAM_07_Hallway_Up', (7.4, 5.75, U_Z + FP), (6.6, -4.0, U_Z + 1.3), 21, ev=-0.4)
    camera('CAM_07b_Bedroom_Wake', (11.3, 1.9, U_Z + 0.98), (8.6, -1.2, U_Z + 1.15), 21, ev=0.5)
    camera('CAM_08_Kelsey_Door', (4.35, -2.25, FP), (10.5, -0.9, 1.2), 21, ev=0.5)
    camera('CAM_09_Lanai_Out', (12.5, -4.2, FP), (22.5, -1.2, 0.4), 21, ev=0.3)
    camera('CAM_10_Pool_Back', (25.8, 1.5, 1.7), (12.0, -2.2, 2.4), 30)
    camera('CAM_11_Firepit', (27.7, 10.6, 1.1), (17.5, 0.0, 1.5), 30)
    camera('CAM_12_Garage_Drive', (5.6, 3.3, FP), (-12.0, 5.6, 1.0), 21, ev=0.3)
    plan('PLAN_Site', 10.0, 0.75, 46.0, 'plan_ground', 0.0)
    plan('PLAN_Ground', 7.0, 0.75, 29.0, 'plan_ground', 0.0)
    plan('PLAN_Upper', 7.0, 0.75, 29.0, 'plan_upper', U_Z)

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
