"""Participation Trophy: procedural cheap plastic-gold trophies.

Run:
  /Applications/Blender.app/Contents/MacOS/Blender --background --python tools/blender/trophies.py -- \
      [--ids turtle,padlock,blank] [--scale 100] [--samples 96] [--out assets/trophies]

Everything is built from primitives in this file; no external models or textures.
Writes <out>/<id>.png (900x1400 at scale 100, transparent) and merges plate rectangles
(always in 900x1400 pixel space) into <out>/plates.json.
"""
import bpy, bmesh, math, sys, os, json, time, random
import numpy as np
from mathutils import Vector, Matrix, Quaternion
from bpy_extras.object_utils import world_to_camera_view

W, H = 900, 1400
ALL_IDS = ["santa", "clock", "crystalball", "checklist", "magnifier", "padlock", "emptyframe",
           "brokenchain", "turtle", "ghost", "tape", "megaphone", "envelope", "four", "blank"]

# ----------------------------------------------------------------------------- args
def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    a = {"ids": ",".join(ALL_IDS), "scale": "100", "samples": "96",
         "out": os.path.join(os.getcwd(), "assets/trophies")}
    i = 0
    while i < len(argv):
        if argv[i].startswith("--"):
            a[argv[i][2:]] = argv[i + 1]; i += 2
        else:
            i += 1
    a["ids"] = [x for x in a["ids"].split(",") if x]
    a["scale"] = int(a["scale"]); a["samples"] = int(a["samples"])
    return a

# ----------------------------------------------------------------------------- colour
def srgb2lin(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4

def hexlin(h, a=1.0):
    h = h.lstrip("#")
    return tuple(srgb2lin(int(h[i:i + 2], 16) / 255) for i in (0, 2, 4)) + (a,)

GOLD = "#E9B213"
FOILS = {"red": "#C8102E", "blue": "#1B4FD8", "green": "#169B45", "purple": "#7B2FBE"}

# ----------------------------------------------------------------------------- materials
MATS = {}

def new_mat(name):
    m = bpy.data.materials.new(name)
    try:
        m.use_nodes = True
    except Exception:
        pass
    nt = m.node_tree
    bsdf = next(n for n in nt.nodes if n.type == "BSDF_PRINCIPLED")
    out = next(n for n in nt.nodes if n.type == "OUTPUT_MATERIAL")
    return m, nt, bsdf, out

def node(nt, kind, **inputs):
    n = nt.nodes.new(kind)
    for k, v in inputs.items():
        if k.startswith("_"):
            setattr(n, k[1:], v)
        else:
            n.inputs[k].default_value = v
    return n

def math_node(nt, op, a=None, b=None, c=None, clamp=False):
    n = nt.nodes.new("ShaderNodeMath"); n.operation = op; n.use_clamp = clamp
    for idx, v in ((0, a), (1, b), (2, c)):
        if v is None:
            continue
        if isinstance(v, (int, float)):
            n.inputs[idx].default_value = v
        else:
            nt.links.new(v, n.inputs[idx])
    return n.outputs[0]

def mix_rgb(nt, fac, a, b):
    n = nt.nodes.new("ShaderNodeMix"); n.data_type = "RGBA"
    if isinstance(fac, (int, float)):
        n.inputs["Factor"].default_value = fac
    else:
        nt.links.new(fac, n.inputs["Factor"])
    for sock_name, v in (("A", a), ("B", b)):
        s = [i for i in n.inputs if i.name == sock_name and i.type == "RGBA"][0]
        if isinstance(v, tuple):
            s.default_value = v
        else:
            nt.links.new(v, s)
    return [o for o in n.outputs if o.type == "RGBA"][0]

def gold_mat(name="gold", seam=False, rough=0.2, color=GOLD, peel=0.06):
    key = (name, seam)
    if key in MATS:
        return MATS[key]
    m, nt, b, out = new_mat(name)
    col = hexlin(color)
    b.inputs["Metallic"].default_value = 1.0
    b.inputs["Coat Weight"].default_value = 0.35
    b.inputs["Coat Roughness"].default_value = 0.05
    tc = node(nt, "ShaderNodeTexCoord")
    # orange peel: fine low-amplitude noise in object space
    nz = node(nt, "ShaderNodeTexNoise", Scale=140.0, Detail=2.0, Roughness=0.4)
    nt.links.new(tc.outputs["Object"], nz.inputs["Vector"])
    nz2 = node(nt, "ShaderNodeTexNoise", Scale=6.0, Detail=1.0)
    nt.links.new(tc.outputs["Object"], nz2.inputs["Vector"])
    # slight tonal blotching of the metallising
    tone = math_node(nt, "MULTIPLY_ADD", nz2.outputs["Fac"], 0.25, 0.85)
    height = math_node(nt, "MULTIPLY", nz.outputs["Fac"], peel)
    rgh = math_node(nt, "MULTIPLY_ADD", nz2.outputs["Fac"], 0.12, rough - 0.05)
    base = mix_rgb(nt, tone, (col[0] * 0.75, col[1] * 0.62, col[2], 1), col)
    if seam:
        sep = node(nt, "ShaderNodeSeparateXYZ")
        nt.links.new(tc.outputs["Object"], sep.inputs[0])
        ay = math_node(nt, "ABSOLUTE", sep.outputs["Y"])
        sf = math_node(nt, "LESS_THAN", ay, 0.0032)
        base = mix_rgb(nt, sf, base, (col[0] * 0.35, col[1] * 0.25, col[2] * 0.1, 1))
        height = math_node(nt, "MULTIPLY_ADD", sf, 0.6, height)
        rgh = math_node(nt, "MULTIPLY_ADD", sf, 0.35, rgh)
    nt.links.new(base, b.inputs["Base Color"])
    nt.links.new(rgh, b.inputs["Roughness"])
    bump = node(nt, "ShaderNodeBump", Strength=0.5, Distance=0.002)
    nt.links.new(height, bump.inputs["Height"])
    nt.links.new(bump.outputs["Normal"], b.inputs["Normal"])
    MATS[key] = m
    return m

def plate_mat():
    if "plate" in MATS:
        return MATS["plate"]
    m, nt, b, out = new_mat("plate")
    b.inputs["Base Color"].default_value = hexlin("#E2B84A")
    b.inputs["Metallic"].default_value = 1.0
    b.inputs["Roughness"].default_value = 0.34
    b.inputs["Anisotropic"].default_value = 0.6
    MATS["plate"] = m
    return m

def foil_mat(colour):
    key = "foil_" + colour
    if key in MATS:
        return MATS[key]
    m, nt, b, out = new_mat(key)
    col = hexlin(FOILS[colour]); gold = hexlin(GOLD)
    b.inputs["Metallic"].default_value = 1.0
    b.inputs["Roughness"].default_value = 0.2
    b.inputs["Coat Weight"].default_value = 0.6
    b.inputs["Coat Roughness"].default_value = 0.02
    tc = node(nt, "ShaderNodeTexCoord")
    sep = node(nt, "ShaderNodeSeparateXYZ"); nt.links.new(tc.outputs["Object"], sep.inputs[0])
    ang = math_node(nt, "ARCTAN2", sep.outputs["Y"], sep.outputs["X"])
    spiral = math_node(nt, "MULTIPLY_ADD", sep.outputs["Z"], 9.0, math_node(nt, "MULTIPLY", ang, 2.0))
    stripe = math_node(nt, "GREATER_THAN", math_node(nt, "SINE", spiral), 0.88)
    vor = node(nt, "ShaderNodeTexVoronoi", Scale=90.0)
    nt.links.new(tc.outputs["Object"], vor.inputs["Vector"])
    sparkle = [o for o in vor.outputs if o.name == "Color"][0]
    foil = mix_rgb(nt, 0.25, col, sparkle) if False else col
    base = mix_rgb(nt, stripe, foil, gold)
    nt.links.new(base, b.inputs["Base Color"])
    # glitter: random facet normals from voronoi cells + crinkle noise
    nz = node(nt, "ShaderNodeTexNoise", Scale=25.0, Detail=6.0)
    nt.links.new(tc.outputs["Object"], nz.inputs["Vector"])
    hv = math_node(nt, "ADD", math_node(nt, "MULTIPLY", [o for o in vor.outputs if o.name == "Distance"][0], 0.6), nz.outputs["Fac"])
    bump = node(nt, "ShaderNodeBump", Strength=0.18, Distance=0.003)
    nt.links.new(hv, bump.inputs["Height"])
    nt.links.new(bump.outputs["Normal"], b.inputs["Normal"])
    MATS[key] = m
    return m

def marble_mat():
    if "marble" in MATS:
        return MATS["marble"]
    m, nt, b, out = new_mat("marble")
    tc = node(nt, "ShaderNodeTexCoord")
    mp = node(nt, "ShaderNodeMapping"); mp.inputs["Rotation"].default_value = (0.3, 0.7, 0.4)
    nt.links.new(tc.outputs["Object"], mp.inputs["Vector"])
    def veins(scale, dist, lo, hi, white):
        nz = node(nt, "ShaderNodeTexNoise", Scale=scale, Detail=12.0, Roughness=0.62, Distortion=dist)
        nt.links.new(mp.outputs[0], nz.inputs["Vector"])
        r = node(nt, "ShaderNodeValToRGB"); el = r.color_ramp.elements
        el[0].position = lo; el[0].color = (0, 0, 0, 1)
        el[1].position = hi; el[1].color = (0, 0, 0, 1)
        e = el.new((lo + hi) / 2); e.color = (white, white, white, 1)
        nt.links.new(nz.outputs["Fac"], r.inputs["Fac"])
        return r.outputs["Color"]
    v1 = veins(1.6, 3.0, 0.605, 0.625, 1.0)
    v2 = veins(4.0, 1.5, 0.385, 0.395, 0.35)
    cl = node(nt, "ShaderNodeTexNoise", Scale=2.5, Detail=4.0)
    nt.links.new(mp.outputs[0], cl.inputs["Vector"])
    cloud = math_node(nt, "MULTIPLY", cl.outputs["Fac"], 0.05)
    add = node(nt, "ShaderNodeMix"); add.data_type = "RGBA"; add.blend_type = "ADD"
    add.inputs["Factor"].default_value = 1.0
    ins = [i for i in add.inputs if i.type == "RGBA"]
    nt.links.new(v1, ins[0]); nt.links.new(v2, ins[1])
    tot = mix_rgb(nt, 1.0, (0, 0, 0, 1), (0, 0, 0, 1))
    tot_node = tot.node
    tot_node.blend_type = "ADD"
    tins = [i for i in tot_node.inputs if i.type == "RGBA"]
    nt.links.new([o for o in add.outputs if o.type == "RGBA"][0], tins[0])
    cc = node(nt, "ShaderNodeCombineXYZ"); nt.links.new(cloud, cc.inputs[0]); nt.links.new(cloud, cc.inputs[1]); nt.links.new(cloud, cc.inputs[2])
    nt.links.new(cc.outputs[0], tins[1])
    fin = mix_rgb(nt, 1.0, (0, 0, 0, 1), (0, 0, 0, 1)); fin.node.blend_type = "ADD"
    fins = [i for i in fin.node.inputs if i.type == "RGBA"]
    nt.links.new(tot, fins[0]); fins[1].default_value = (0.012, 0.012, 0.013, 1)
    nt.links.new(fin, b.inputs["Base Color"])
    b.inputs["Roughness"].default_value = 0.15
    b.inputs["Specular IOR Level"].default_value = 0.08
    b.inputs["Coat Weight"].default_value = 0.12
    b.inputs["Coat Roughness"].default_value = 0.08
    MATS["marble"] = m
    return m

def plastic_mat(name, hexcol, rough=0.35, transmission=0.0, alpha=1.0, emission=0.0, coat=0.2):
    if name in MATS:
        return MATS[name]
    m, nt, b, out = new_mat(name)
    b.inputs["Base Color"].default_value = hexlin(hexcol)
    b.inputs["Roughness"].default_value = rough
    b.inputs["Transmission Weight"].default_value = transmission
    b.inputs["Coat Weight"].default_value = coat
    if emission:
        b.inputs["Emission Color"].default_value = hexlin(hexcol)
        b.inputs["Emission Strength"].default_value = emission
    MATS[name] = m
    return m

def image_mat(name, img, rough=0.5, metallic=0.0, repeat=(1, 1)):
    if name in MATS:
        return MATS[name]
    m, nt, b, out = new_mat(name)
    tc = node(nt, "ShaderNodeTexCoord")
    mp = node(nt, "ShaderNodeMapping"); mp.inputs["Scale"].default_value = (repeat[0], repeat[1], 1)
    nt.links.new(tc.outputs["UV"], mp.inputs["Vector"])
    tx = nt.nodes.new("ShaderNodeTexImage"); tx.image = img; tx.interpolation = "Cubic"
    nt.links.new(mp.outputs[0], tx.inputs["Vector"])
    # printed paper/plastic is overexposed under the gold-tuned lights: pull albedo down
    nt.links.new(mix_rgb(nt, 1.0, (0, 0, 0, 1), (0.55, 0.55, 0.55, 1)).node.outputs[0] if False else tx.outputs["Color"], b.inputs["Base Color"]) if False else None
    mul = nt.nodes.new("ShaderNodeMix"); mul.data_type = "RGBA"; mul.blend_type = "MULTIPLY"; mul.inputs["Factor"].default_value = 1.0
    mi = [i for i in mul.inputs if i.type == "RGBA"]
    nt.links.new(tx.outputs["Color"], mi[0]); mi[1].default_value = (0.8, 0.8, 0.8, 1)
    nt.links.new([o for o in mul.outputs if o.type == "RGBA"][0], b.inputs["Base Color"])
    b.inputs["Specular IOR Level"].default_value = 0.0
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metallic
    MATS[name] = m
    return m

def emit_mat(name, rgb, strength):
    m, nt, b, out = new_mat(name)
    for n in list(nt.nodes):
        if n.type == "BSDF_PRINCIPLED":
            nt.nodes.remove(n)
    e = nt.nodes.new("ShaderNodeEmission")
    e.inputs["Color"].default_value = (*rgb, 1); e.inputs["Strength"].default_value = strength
    nt.links.new(e.outputs[0], out.inputs["Surface"])
    return m

# ----------------------------------------------------------------------------- numpy images
def np_image(name, w, h, arr):
    img = bpy.data.images.new(name, w, h, alpha=True)
    arr = arr.copy()
    c = arr[..., :3]
    arr[..., :3] = np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)   # pixels are taken as linear
    img.pixels.foreach_set(np.flipud(arr).astype(np.float32).ravel())
    img.pack()
    return img

def canvas(w, h, rgb):
    a = np.ones((h, w, 4), np.float32); a[..., :3] = rgb
    return a

def rect(a, x0, y0, x1, y1, rgb):
    a[int(y0):int(y1), int(x0):int(x1), :3] = rgb

def frame_rect(a, x0, y0, x1, y1, t, rgb):
    rect(a, x0, y0, x1, y0 + t, rgb); rect(a, x0, y1 - t, x1, y1, rgb)
    rect(a, x0, y0, x0 + t, y1, rgb); rect(a, x1 - t, y0, x1, y1, rgb)

def line(a, p0, p1, t, rgb):
    n = int(max(abs(p1[0] - p0[0]), abs(p1[1] - p0[1])) * 2) + 1
    for s in np.linspace(0, 1, n):
        x = p0[0] + (p1[0] - p0[0]) * s; y = p0[1] + (p1[1] - p0[1]) * s
        rect(a, x - t / 2, y - t / 2, x + t / 2, y + t / 2, rgb)

def paper_image():
    w, h = 256, 512   # one tile = 8 rows
    a = canvas(w, h, (0.95, 0.94, 0.88))
    rng = random.Random(4)
    for r in range(8):
        y = r * 64
        frame_rect(a, 22, y + 16, 54, y + 48, 4, (0.12, 0.16, 0.35))
        rect(a, 70, y + 26, 70 + rng.randint(90, 160), y + 32, (0.45, 0.47, 0.55))
        rect(a, 70, y + 38, 70 + rng.randint(50, 120), y + 42, (0.65, 0.66, 0.7))
        rect(a, 0, y + 62, w, y + 64, (0.6, 0.75, 0.9))
    rect(a, 10, 0, 13, h, (0.9, 0.5, 0.5))
    return np_image("paper", w, h, a)

def dial_image():
    s = 512
    a = canvas(s, s, (0.97, 0.94, 0.82))
    c = s / 2
    for k in range(60):
        ang = math.radians(k * 6)
        r0 = 0.40 * s if k % 5 else 0.36 * s
        p0 = (c + r0 * math.sin(ang), c - r0 * math.cos(ang))
        p1 = (c + 0.45 * s * math.sin(ang), c - 0.45 * s * math.cos(ang))
        line(a, p0, p1, 10 if k % 5 == 0 else 4, (0.08, 0.06, 0.05))
    return np_image("dial", s, s, a)

def checker_image():
    a = canvas(256, 64, (0.95, 0.95, 0.95))
    for i in range(16):
        for j in range(4):
            if (i + j) % 2 == 0:
                rect(a, i * 16, j * 16, i * 16 + 16, j * 16 + 16, (0.03, 0.03, 0.03))
    return np_image("checker", 256, 64, a)

def tape_image():
    a = canvas(1024, 64, (1.0, 0.76, 0.0))
    for i in range(0, 1024, 16):
        hgt = 40 if i % 160 == 0 else (26 if i % 80 == 0 else 14)
        rect(a, i, 0, i + 3, hgt, (0.06, 0.05, 0.02))
    return np_image("tape", 1024, 64, a)

def stamp_image():
    a = canvas(128, 160, (0.98, 0.97, 0.93))
    # perforated edge: scallops of transparent
    for i in range(0, 128, 16):
        for (x, y) in ((i + 8, 0), (i + 8, 159)):
            yy, xx = np.ogrid[:160, :128]
            a[(xx - x) ** 2 + (yy - y) ** 2 < 36, 3] = 0
    for i in range(0, 160, 16):
        for (x, y) in ((0, i + 8), (127, i + 8)):
            yy, xx = np.ogrid[:160, :128]
            a[(xx - x) ** 2 + (yy - y) ** 2 < 36, 3] = 0
    rect(a, 14, 14, 114, 146, (0.75, 0.12, 0.1))
    yy, xx = np.ogrid[:160, :128]
    a[((xx - 64) ** 2 + (yy - 70) ** 2) < 900, :3] = (0.98, 0.85, 0.3)
    rect(a, 24, 112, 104, 124, (0.98, 0.97, 0.93))
    return np_image("stamp", 128, 160, a)

def sign_image():
    a = canvas(128, 96, (0.97, 0.97, 0.95))
    frame_rect(a, 0, 0, 128, 96, 5, (0.1, 0.1, 0.1))
    for r in range(6):
        rect(a, 14, 14 + r * 12, 14 + (100 if r % 2 == 0 else 70), 18 + r * 12, (0.15, 0.15, 0.15))
    return np_image("sign", 128, 96, a)

# ----------------------------------------------------------------------------- geometry
def T(x, y, z):
    return Matrix.Translation((x, y, z))

def S(x, y, z):
    return Matrix.Diagonal((x, y, z, 1))

def align_z(v):
    """rotation matrix taking +Z onto v"""
    return Vector((0, 0, 1)).rotation_difference(Vector(v).normalized()).to_matrix().to_4x4()

def to_obj(bm, name, mat, smooth=True):
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me); bm.free()
    if smooth:
        for p in me.polygons:
            p.use_smooth = True
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    if mat:
        me.materials.append(mat)
    return ob

def sphere(bm, c, r, sc=(1, 1, 1), rot=None, seg=32):
    M = T(*c) @ (rot or Matrix.Identity(4)) @ S(*sc)
    bmesh.ops.create_uvsphere(bm, u_segments=seg, v_segments=max(8, seg // 2), radius=r, matrix=M)

def capsule(bm, p1, p2, r1, r2=None, caps=True, seg=24):
    r2 = r1 if r2 is None else r2
    p1, p2 = Vector(p1), Vector(p2)
    d = p2 - p1
    if d.length > 1e-5:
        M = T(*((p1 + p2) / 2)) @ align_z(d)
        bmesh.ops.create_cone(bm, cap_ends=True, segments=seg, radius1=r1, radius2=r2, depth=d.length, matrix=M)
    if caps:
        sphere(bm, p1, r1, seg=seg); sphere(bm, p2, r2, seg=seg)

def box(bm, c, size, rot=None):
    M = T(*c) @ (rot or Matrix.Identity(4)) @ S(*size)
    bmesh.ops.create_cube(bm, size=1.0, matrix=M)

def cyl(bm, c, r, depth, axis=(0, 0, 1), seg=48, r2=None):
    M = T(*c) @ align_z(axis)
    bmesh.ops.create_cone(bm, cap_ends=True, segments=seg, radius1=r, radius2=r if r2 is None else r2, depth=depth, matrix=M)

def torus(bm, c, R, r, axis=(0, 0, 1), segs=48, rsegs=16, sx=1.0, arc=(0.0, 2 * math.pi)):
    M = T(*c) @ align_z(axis)
    verts = []
    a0, a1 = arc
    closed = abs((a1 - a0) - 2 * math.pi) < 1e-6
    n = segs if closed else segs + 1
    for i in range(n):
        u = a0 + (a1 - a0) * i / segs
        ring = []
        for j in range(rsegs):
            v = 2 * math.pi * j / rsegs
            x = (R + r * math.cos(v)) * math.cos(u) * sx
            y = (R + r * math.cos(v)) * math.sin(u)
            z = r * math.sin(v)
            ring.append(bm.verts.new(M @ Vector((x, y, z))))
        verts.append(ring)
    for i in range(n if closed else n - 1):
        A, B = verts[i], verts[(i + 1) % n]
        for j in range(rsegs):
            bm.faces.new((A[j], B[j], B[(j + 1) % rsegs], A[(j + 1) % rsegs]))
    if not closed:
        bm.faces.new(list(reversed(verts[0]))); bm.faces.new(verts[-1])

def lathe(bm, prof, M=None, segs=64, flutes=0, famp=0.0):
    """prof: list of (r, z) from bottom to top. r==0 endpoints become poles."""
    M = M or Matrix.Identity(4)
    rings = []
    for (r, z) in prof:
        if r <= 1e-6:
            rings.append([bm.verts.new(M @ Vector((0, 0, z)))])
            continue
        ring = []
        for i in range(segs):
            a = 2 * math.pi * i / segs
            rr = r * (1 + famp * math.cos(flutes * a)) if flutes else r
            ring.append(bm.verts.new(M @ Vector((rr * math.cos(a), rr * math.sin(a), z))))
        rings.append(ring)
    for A, B in zip(rings[:-1], rings[1:]):
        if len(A) == 1 and len(B) == 1:
            continue
        if len(A) == 1:
            for i in range(segs):
                bm.faces.new((A[0], B[i], B[(i + 1) % segs]))
        elif len(B) == 1:
            for i in range(segs):
                bm.faces.new((A[i], B[0], A[(i + 1) % segs]))
        else:
            for i in range(segs):
                bm.faces.new((A[i], A[(i + 1) % segs], B[(i + 1) % segs], B[i]))
    if len(rings[0]) > 1:
        bm.faces.new(list(reversed(rings[0])))
    if len(rings[-1]) > 1:
        bm.faces.new(rings[-1])

def fuse(ob, voxel=0.005, smooth=6, factor=0.6):
    """union of overlapping primitives -> one moulded-looking skin"""
    rm = ob.modifiers.new("fuse", "REMESH"); rm.mode = "VOXEL"; rm.voxel_size = voxel
    sm = ob.modifiers.new("soften", "SMOOTH"); sm.iterations = smooth; sm.factor = factor
    ob.modifiers.new("ws", "WEIGHTED_NORMAL") if False else None
    for p in ob.data.polygons:
        p.use_smooth = True
    return ob

def bevel(ob, w=0.01, seg=3):
    bv = ob.modifiers.new("bevel", "BEVEL"); bv.width = w; bv.segments = seg
    bv.limit_method = "ANGLE"
    return ob

def uv_quad(name, w, h, M, mat):
    me = bpy.data.meshes.new(name)
    vs = [(-w / 2, 0, -h / 2), (w / 2, 0, -h / 2), (w / 2, 0, h / 2), (-w / 2, 0, h / 2)]
    me.from_pydata(vs, [], [(0, 1, 2, 3)])
    uv = me.uv_layers.new()
    for li, (u, v) in zip(range(4), ((0, 0), (1, 0), (1, 1), (0, 1))):
        uv.data[li].uv = (u, v)
    me.materials.append(mat)
    ob = bpy.data.objects.new(name, me); ob.matrix_world = M
    bpy.context.scene.collection.objects.link(ob)
    return ob

def ribbon(name, pts, width, mat, v_per_m=1.0, thickness=0.0):
    """strip through points (list of Vector) in XZ-ish, width along X. UV v grows with length."""
    me = bpy.data.meshes.new(name)
    vs, fs, uvs = [], [], []
    L = 0.0
    for i, p in enumerate(pts):
        if i:
            L += (pts[i] - pts[i - 1]).length
        vs += [(p.x - width / 2, p.y, p.z), (p.x + width / 2, p.y, p.z)]
        uvs.append((L * v_per_m))
    for i in range(len(pts) - 1):
        fs.append((2 * i, 2 * i + 1, 2 * i + 3, 2 * i + 2))
    me.from_pydata(vs, [], fs)
    uv = me.uv_layers.new()
    for f in me.polygons:
        for li in f.loop_indices:
            vi = me.loops[li].vertex_index
            uv.data[li].uv = (vi % 2, -uvs[vi // 2])
    for p in me.polygons:
        p.use_smooth = True
    me.materials.append(mat)
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    if thickness:
        so = ob.modifiers.new("thick", "SOLIDIFY"); so.thickness = thickness
    return ob

def text_obj(body, size, M, mat, extrude=0.006):
    cu = bpy.data.curves.new("txt_" + body, "FONT")
    cu.body = body; cu.size = size; cu.extrude = extrude
    cu.align_x = "CENTER"; cu.align_y = "CENTER"
    try:
        cu.bevel_depth = 0.0015
    except Exception:
        pass
    ob = bpy.data.objects.new("txt_" + body, cu); ob.matrix_world = M
    cu.materials.append(mat)
    bpy.context.scene.collection.objects.link(ob)
    return ob

# ----------------------------------------------------------------------------- figure
# Faceless trophy man, ~0.80 tall standing, facing -Y. Joint positions in figure space.
STAND = dict(
    head=(0, 0, 0.705), neck=(0, 0, 0.6), chest=(0, 0, 0.52), pelvis=(0, 0, 0.37),
    sh_l=(-0.105, 0, 0.555), el_l=(-0.135, 0, 0.42), ha_l=(-0.14, 0, 0.30),
    sh_r=(0.105, 0, 0.555), el_r=(0.135, 0, 0.42), ha_r=(0.14, 0, 0.30),
    hi_l=(-0.055, 0, 0.36), kn_l=(-0.06, 0, 0.2), an_l=(-0.062, 0, 0.045), to_l=(-0.065, -0.07, 0.025),
    hi_r=(0.055, 0, 0.36), kn_r=(0.06, 0, 0.2), an_r=(0.062, 0, 0.045), to_r=(0.065, -0.07, 0.025),
)

def man(bm, M=None, belly=1.0, head_r=0.085, limb=1.0, **over):
    J = dict(STAND); J.update(over)
    M = M or Matrix.Identity(4)
    P = {k: M @ Vector(v) for k, v in J.items()}
    sphere(bm, P["head"], head_r)
    capsule(bm, P["neck"], P["head"], 0.035, 0.035)
    # torso: chunky tapered capsule, flattened front-back via two capsules
    capsule(bm, P["pelvis"], P["chest"], 0.072 * belly, 0.083)
    capsule(bm, P["sh_l"], P["sh_r"], 0.05, 0.05)
    if belly > 1.05:
        sphere(bm, (P["pelvis"] + P["chest"]) / 2 + (M.to_3x3() @ Vector((0, -0.03 * belly, -0.01))), 0.1 * belly)
    for s in "lr":
        capsule(bm, P["sh_" + s], P["el_" + s], 0.036 * limb, 0.032 * limb)
        capsule(bm, P["el_" + s], P["ha_" + s], 0.032 * limb, 0.028 * limb)
        sphere(bm, P["ha_" + s], 0.04 * limb)
        capsule(bm, P["hi_" + s], P["kn_" + s], 0.048 * limb, 0.04 * limb)
        capsule(bm, P["kn_" + s], P["an_" + s], 0.04 * limb, 0.032 * limb)
        capsule(bm, P["an_" + s], P["to_" + s], 0.033 * limb, 0.03 * limb)
    capsule(bm, P["hi_l"], P["hi_r"], 0.06, 0.06)
    return P

def figure_obj(name, build, voxel=0.0045):
    bm = bmesh.new()
    res = build(bm)
    ob = to_obj(bm, name, gold_mat("gold_fig", seam=True))
    fuse(ob, voxel=voxel)
    return ob, res

# ----------------------------------------------------------------------------- shared trophy body
BASE_W, BASE_D, BASE_H = 1.0, 0.62, 0.40
PLATE_W, PLATE_H = 0.66, 0.2
PLINTH_H = 0.06

def build_base():
    bm = bmesh.new(); box(bm, (0, 0, BASE_H / 2), (BASE_W, BASE_D, BASE_H))
    base = bevel(to_obj(bm, "base", marble_mat(), smooth=False), 0.012, 2)
    # gold lip under the base
    bm = bmesh.new(); box(bm, (0, 0, 0.012), (BASE_W + 0.03, BASE_D + 0.03, 0.024))
    bevel(to_obj(bm, "lip", gold_mat(), smooth=False), 0.006, 2)
    # plinth on top
    bm = bmesh.new(); box(bm, (0, 0, BASE_H + PLINTH_H / 2), (0.52, 0.4, PLINTH_H))
    bevel(to_obj(bm, "plinth", gold_mat(), smooth=False), 0.01, 3)
    # plate: flat, front-facing, blank
    py = -BASE_D / 2 - 0.004
    bm = bmesh.new(); box(bm, (0, py, BASE_H * 0.47), (PLATE_W, 0.008, PLATE_H))
    plate = bevel(to_obj(bm, "plate", plate_mat(), smooth=False), 0.003, 1)
    zc = BASE_H * 0.47
    fy = py - 0.004
    corners = [Vector((-PLATE_W / 2, fy, zc + PLATE_H / 2)), Vector((PLATE_W / 2, fy, zc + PLATE_H / 2)),
               Vector((PLATE_W / 2, fy, zc - PLATE_H / 2)), Vector((-PLATE_W / 2, fy, zc - PLATE_H / 2))]
    # tiny gold screws in the plate corners? no: plate must stay empty.
    return corners

def column(z0, z1, x, r, foil, flutes=14):
    bm = bmesh.new()
    h = z1 - z0
    lathe(bm, [(r * 1.0, 0), (r, h)], M=T(x, 0, z0), segs=112, flutes=flutes, famp=0.07)
    col = to_obj(bm, "column", foil_mat(foil))
    # gold collars
    bm = bmesh.new()
    lathe(bm, [(0, 0), (r * 1.55, 0), (r * 1.6, 0.025), (r * 1.25, 0.05), (r * 1.2, 0.07), (0, 0.07)], M=T(x, 0, z0 - 0.07), segs=64)
    lathe(bm, [(0, -0.07), (r * 1.2, -0.07), (r * 1.25, -0.05), (r * 1.6, -0.025), (r * 1.55, 0), (0, 0)], M=T(x, 0, z1 + 0.07), segs=64)
    to_obj(bm, "collars", gold_mat())
    return col

def riser(z0):
    """gold turned riser + little platform the topper stands on; returns top z"""
    bm = bmesh.new()
    prof = [(0, 0), (0.16, 0), (0.17, 0.02), (0.12, 0.04), (0.07, 0.07), (0.055, 0.11), (0.075, 0.14),
            (0.06, 0.16), (0.11, 0.18), (0.2, 0.19), (0.21, 0.205), (0.2, 0.215), (0, 0.215)]
    lathe(bm, prof, M=T(0, 0, z0), segs=72)
    to_obj(bm, "riser", gold_mat())
    return z0 + 0.215

def stage(z0, w, d=0.34):
    bm = bmesh.new(); box(bm, (0, 0, z0 + 0.0225), (w, d, 0.045))
    ob = to_obj(bm, "stage", gold_mat(), smooth=False); bevel(ob, 0.018, 3)
    return z0 + 0.045

def body(style, foil, height=1.0, stage_w=0.0):
    """base, columns and riser. Returns top z for the topper, and list of upper objects."""
    corners = build_base()
    before = set(bpy.data.objects)
    z0 = BASE_H + PLINTH_H
    if style == "twin":
        z1 = z0 + height
        column(z0 + 0.07, z1 - 0.07, -0.13, 0.065, foil, flutes=10)
        column(z0 + 0.07, z1 - 0.07, 0.13, 0.065, foil, flutes=10)
        bm = bmesh.new(); box(bm, (0, 0, z1 - 0.03), (0.44, 0.24, 0.06))
        bevel(to_obj(bm, "bridge", gold_mat(), smooth=False), 0.01, 3)
        top = riser(z1)
    elif style == "short":
        z1 = z0 + height * 0.62
        column(z0 + 0.07, z1 - 0.07, 0, 0.12, foil, flutes=16)
        top = riser(z1)
    else:
        z1 = z0 + height
        column(z0 + 0.07, z1 - 0.07, 0, 0.1, foil)
        top = riser(z1)
    if stage_w:
        top = stage(top, stage_w)
    upper = [o for o in bpy.data.objects if o not in before]
    return top, upper, corners

def rot_about(objs, pivot, deg, axis="Y"):
    R = Matrix.Rotation(math.radians(deg), 4, axis)
    M = T(*pivot) @ R @ T(*(-Vector(pivot)))
    for o in objs:
        if o.parent is None:
            o.matrix_world = M @ o.matrix_world

def new_objs(fn):
    before = set(bpy.data.objects)
    fn()
    return [o for o in bpy.data.objects if o not in before]

# ----------------------------------------------------------------------------- toppers
# each topper(z) builds in world space with its feet at z, facing camera (-Y)

def top_santa(z):
    def b(bm):
        M = T(0, 0, z)
        # sits on a lumpy sack, legs dangling forward, both fists rubbing his eyes
        P = man(bm, M, belly=1.6, head_r=0.1,
                head=(0, -0.02, 0.63), neck=(0, 0, 0.55), chest=(0, 0, 0.48), pelvis=(0, 0, 0.31),
                sh_l=(-0.12, 0, 0.5), el_l=(-0.19, -0.1, 0.48), ha_l=(-0.06, -0.12, 0.64),
                sh_r=(0.12, 0, 0.5), el_r=(0.19, -0.1, 0.48), ha_r=(0.06, -0.12, 0.64),
                hi_l=(-0.07, -0.02, 0.3), kn_l=(-0.11, -0.2, 0.28), an_l=(-0.12, -0.23, 0.1), to_l=(-0.14, -0.3, 0.08),
                hi_r=(0.07, -0.02, 0.3), kn_r=(0.11, -0.2, 0.28), an_r=(0.13, -0.25, 0.12), to_r=(0.16, -0.31, 0.11))
        # big round beard under the face
        for (x, y, zz, r) in ((0, -0.08, 0.55, 0.085), (-0.06, -0.07, 0.57, 0.06), (0.06, -0.07, 0.57, 0.06), (0, -0.1, 0.48, 0.065), (0, -0.1, 0.42, 0.045)):
            sphere(bm, M @ Vector((x, y, zz)), r)
        # tall pointed hat flopping to one side, with bobble and fur brim
        hat = [Vector((0, 0, 0.68)), Vector((0.02, 0, 0.8)), Vector((0.07, 0, 0.9)), Vector((0.15, 0, 0.95)), Vector((0.23, -0.01, 0.92))]
        rads = [0.1, 0.075, 0.05, 0.032, 0.02]
        for i in range(len(hat) - 1):
            capsule(bm, M @ hat[i], M @ hat[i + 1], rads[i], rads[i + 1])
        sphere(bm, M @ Vector((0.25, -0.01, 0.88)), 0.045)
        torus(bm, M @ Vector((0, -0.015, 0.685)), 0.098, 0.03, axis=(0, 0.12, 1))
        torus(bm, M @ Vector((0, -0.02, 0.34)), 0.13, 0.02, axis=(0, 0, 1), sx=1.05)   # belt
        # sack he sits on
        sphere(bm, M @ Vector((0, 0.04, 0.14)), 0.17, sc=(1.25, 1.0, 0.85))
        sphere(bm, M @ Vector((0.08, 0.1, 0.25)), 0.08)
        return M
    figure_obj("santa", b)
    # two big tear drops (clear blue plastic), mid-fall in front of the face, plus streams
    tear = plastic_mat("tear", "#3FA9FF", rough=0.05, transmission=0.7, coat=1.0)
    bm = bmesh.new()
    for (x, zz, s, tilt) in ((-0.2, 0.5, 1.5, -25), (0.21, 0.42, 1.6, 25)):
        prof = [(0, 0)] + [(0.04 * s * math.sin(math.pi * u) ** 0.8 * (1 - 0.45 * u), 0.11 * s * u) for u in np.linspace(0.04, 1.0, 16)] + [(0, 0.115 * s)]
        lathe(bm, prof, M=T(x, -0.16, z + zz) @ Matrix.Rotation(math.radians(tilt), 4, "Y"), segs=32)
    capsule(bm, (-0.1, -0.2, z + 0.66), (-0.19, -0.18, z + 0.64), 0.014)
    capsule(bm, (0.1, -0.2, z + 0.66), (0.2, -0.18, z + 0.58), 0.014)
    to_obj(bm, "tears", tear)

def top_clock(z):
    gm = gold_mat("gold_fig", seam=True)
    c = Vector((0, 0, z + 0.36))
    bm = bmesh.new()
    lathe(bm, [(0, -0.07), (0.25, -0.07), (0.28, -0.05), (0.29, 0), (0.28, 0.05), (0.25, 0.07), (0, 0.07)],
          M=T(*c) @ Matrix.Rotation(math.radians(90), 4, "X"), segs=96)
    # legs
    capsule(bm, c + Vector((-0.16, 0, -0.22)), c + Vector((-0.2, 0, -0.33)), 0.03, 0.035)
    capsule(bm, c + Vector((0.16, 0, -0.22)), c + Vector((0.2, 0, -0.33)), 0.03, 0.035)
    # bells, flung outward mid-ring
    for s in (-1, 1):
        ang = math.radians(38 * s + 8)
        axis = Vector((math.sin(ang), 0, math.cos(ang)))
        bc = c + axis * 0.33
        lathe(bm, [(0, -0.01), (0.11, -0.01), (0.12, 0.0), (0.1, 0.05), (0.06, 0.1), (0, 0.115)], M=T(*bc) @ align_z(axis), segs=64)
        capsule(bm, c + axis * 0.27, bc, 0.012)
    # hammer between bells, blurred mid swing: three ghost positions
    for k, dx in enumerate((-0.07, 0.0, 0.07)):
        capsule(bm, c + Vector((0, 0.02, 0.28)), c + Vector((dx, 0.02, 0.43)), 0.01)
        sphere(bm, c + Vector((dx, 0.02, 0.44)), 0.025)
    # carry handle
    torus(bm, c + Vector((0, 0.04, 0.29)), 0.09, 0.014, axis=(0, 1, 0), arc=(math.pi + 0.2, 2 * math.pi - 0.2), segs=24)
    ob = to_obj(bm, "clock", gm)
    fuse(ob, 0.0045, smooth=3, factor=0.5)
    # dial (cream plastic face) and black hands at 11:59
    dial = image_mat("dial", dial_image(), rough=0.3)
    uv_quad("dial", 0.47, 0.47, T(c.x, c.y - 0.071, c.z), dial)
    # make it round: mask with a disc instead: easier - a disc mesh with UVs
    bpy.data.objects.remove(bpy.data.objects["dial"])
    me = bpy.data.meshes.new("dialdisc"); vs = [(0, 0, 0)]; fs = []
    n = 64
    for i in range(n):
        a = 2 * math.pi * i / n; vs.append((0.235 * math.cos(a), 0, 0.235 * math.sin(a)))
    for i in range(n):
        fs.append((0, 1 + (i + 1) % n, 1 + i))
    me.from_pydata(vs, [], fs); uv = me.uv_layers.new()
    for f in me.polygons:
        for li in f.loop_indices:
            v = me.vertices[me.loops[li].vertex_index].co
            uv.data[li].uv = (0.5 + v.x / 0.47, 0.5 + v.z / 0.47)
    me.materials.append(dial)
    d = bpy.data.objects.new("dialdisc", me); d.location = (c.x, c.y - 0.072, c.z)
    bpy.context.scene.collection.objects.link(d)
    black = plastic_mat("black", "#111111", rough=0.3)
    bm = bmesh.new()
    for deg, L, wdt in ((-0.5, 0.15, 0.022), (-6, 0.2, 0.014)):   # hour almost at 12, minute at 59
        a = math.radians(deg)
        tip = c + Vector((math.sin(a) * L, -0.08, math.cos(a) * L))
        capsule(bm, c + Vector((0, -0.08, 0)), tip, wdt / 2, wdt / 3)
    sphere(bm, c + Vector((0, -0.085, 0)), 0.02)
    to_obj(bm, "hands", black)
    # glass rim
    bm = bmesh.new(); torus(bm, c + Vector((0, -0.07, 0)), 0.245, 0.02, axis=(0, 1, 0), segs=96)
    to_obj(bm, "bezel", gold_mat())
    # ring lines: little curved motion marks beside bells
    bm = bmesh.new()
    for s in (-1, 1):
        for k, R in enumerate((0.1, 0.16)):
            torus(bm, c + Vector((0.42 * s, -0.02, 0.4)), R, 0.01, axis=(0, 1, 0),
                  arc=((-0.5 if s > 0 else math.pi - 0.5), (0.5 if s > 0 else math.pi + 0.5)), segs=16, rsegs=8)
    to_obj(bm, "ringlines", gold_mat())

def top_crystalball(z):
    def b(bm):
        # stubby gold hand palm-up with curled fingers holding ball from below
        hc = Vector((0, 0, z + 0.12))
        sphere(bm, hc, 0.13, sc=(1.2, 1.0, 0.55))
        capsule(bm, Vector((0, 0.03, z)), hc + Vector((0, 0.04, 0)), 0.08, 0.1)   # wrist
        for i, ang in enumerate((-60, -25, 10, 45)):
            a = math.radians(ang)
            k = Vector((math.sin(a) * 0.15, -math.cos(a) * 0.1 - 0.02, 0.12))
            t = Vector((math.sin(a) * 0.17, -math.cos(a) * 0.12 - 0.02, 0.26))
            capsule(bm, hc + k * 0.6, hc + k, 0.034); capsule(bm, hc + k, hc + t, 0.032, 0.028)
        # thumb
        capsule(bm, hc + Vector((0.12, 0.02, 0.02)), hc + Vector((0.21, -0.05, 0.13)), 0.038, 0.03)
        # cuff
        torus(bm, Vector((0, 0.03, z + 0.03)), 0.085, 0.025)
    figure_obj("hand", b, voxel=0.004)
    bc = Vector((0, -0.01, z + 0.47))
    glass = plastic_mat("ballglass", "#C9B8FF", rough=0.02, transmission=1.0, coat=0.0)
    bm = bmesh.new(); sphere(bm, bc, 0.25, seg=64)
    to_obj(bm, "ball", glass)
    # inner cloudy core so the ball reads as a crystal ball, not empty glass
    swirl = plastic_mat("swirl", "#8E6CE0", rough=0.4, transmission=0.0, emission=0.6)
    bm = bmesh.new(); sphere(bm, bc + Vector((0, 0.04, 0.0)), 0.12, sc=(1, 0.8, 0.9))
    to_obj(bm, "core", swirl)
    # crack: jagged white line across the front surface + chip
    crack = plastic_mat("crack", "#FFFFFF", rough=0.2, emission=0.4)
    pts = [(-0.17, 0.12), (-0.1, 0.07), (-0.07, 0.11), (0.0, 0.02), (0.05, 0.05), (0.09, -0.04), (0.16, -0.06), (0.2, -0.13)]
    bm = bmesh.new()
    def onball(x, zz):
        yy = -math.sqrt(max(0.0, 0.252 ** 2 - x * x - zz * zz))
        return bc + Vector((x, yy, zz))
    for (x0, z0), (x1, z1) in zip(pts[:-1], pts[1:]):
        capsule(bm, onball(x0, z0), onball(x1, z1), 0.007, seg=8)
    for (x0, z0), (x1, z1) in (((0.0, 0.02), (-0.03, -0.08)), ((-0.03, -0.08), (-0.09, -0.12)), ((0.09, -0.04), (0.12, 0.05))):
        capsule(bm, onball(x0, z0), onball(x1, z1), 0.005, seg=8)
    to_obj(bm, "crack", crack)

def top_checklist(z, colz):
    gm = gold_mat()
    paper = image_mat("paper", paper_image(), rough=0.6, repeat=(1, 1))
    c = Vector((0, -0.02, z + 0.36))
    tilt = Matrix.Rotation(math.radians(-8), 4, "X")
    bm = bmesh.new(); box(bm, c, (0.48, 0.03, 0.66), rot=tilt)
    bevel(to_obj(bm, "board", gold_mat(), smooth=False), 0.02, 3)
    # paper on board: ribbon from top of board, down past its bottom and on down the column, curling at the end
    pts = []
    top = c + Vector((0, -0.03, 0.29))
    for i in range(10):
        u = i / 9
        pts.append(top + Vector((0, -0.03 - 0.0 * u, -0.62 * u)))
    # then drop down in front of riser and column with a wobble
    last = pts[-1]
    ylast = last.y
    n = 40
    for i in range(1, n + 1):
        u = i / n
        zz = last.z - (last.z - (colz + 0.05)) * u
        yy = ylast - 0.24 * math.sin(u * math.pi * 0.5) - 0.01 * math.sin(u * 20)
        pts.append(Vector((0.02 * math.sin(u * 9), yy, zz)))
    # curl at the bottom
    cc = pts[-1] + Vector((0, -0.05, 0))
    for i in range(1, 22):
        a = math.pi + i / 21 * math.pi * 1.6
        r = 0.05 * (1 - i / 34)
        pts.append(cc + Vector((0, r * math.cos(a) * -1, r * math.sin(a))))
    rb = ribbon("scroll", [tilt_about(p, c, tilt) if k < 10 else p for k, p in enumerate(pts)], 0.32, paper, v_per_m=1 / 0.42, thickness=0.003)
    # clip
    bm = bmesh.new()
    box(bm, top + Vector((0, -0.04, 0.03)), (0.2, 0.04, 0.09))
    torus(bm, top + Vector((0, -0.02, 0.09)), 0.05, 0.012, axis=(0, 1, 0), arc=(0, math.pi), segs=20)
    ob = to_obj(bm, "clip", gm, smooth=False)
    ob.matrix_world = T(*c) @ tilt @ T(*(-c)) @ ob.matrix_world
    bevel(ob, 0.008, 2)
    # a gold pencil tucked in clip (tacky detail)
    bm = bmesh.new(); capsule(bm, c + Vector((-0.2, -0.07, 0.3)), c + Vector((0.26, -0.07, 0.4)), 0.016, 0.006)
    to_obj(bm, "pencil", gold_mat())

def tilt_about(p, c, R):
    return c + (R.to_3x3() @ (p - c))

def top_magnifier(z):
    def b(bm):
        M = T(0.16, 0.0, z) @ Matrix.Rotation(math.radians(-28), 4, "Z")
        man(bm, M,
            head=(-0.08, -0.06, 0.64), neck=(-0.05, -0.03, 0.56), chest=(-0.03, -0.02, 0.5), pelvis=(0, 0, 0.36),
            sh_l=(-0.13, -0.02, 0.53), el_l=(-0.2, -0.1, 0.46), ha_l=(-0.25, -0.12, 0.55),
            sh_r=(0.08, -0.02, 0.53), el_r=(0.13, -0.03, 0.4), ha_r=(0.05, 0.05, 0.36),  # hand on back
            kn_l=(-0.09, -0.06, 0.2), an_l=(-0.08, -0.02, 0.045), to_l=(-0.1, -0.09, 0.025),
            kn_r=(0.07, 0.03, 0.19), an_r=(0.09, 0.06, 0.045), to_r=(0.09, -0.01, 0.025))
        return M
    fig, M = figure_obj("squinter", b)
    # magnifier: handle in left hand, lens ring out front of the face
    hand = M @ Vector((-0.25, -0.12, 0.55))
    lc = hand + Vector((-0.14, -0.02, 0.06))
    bm = bmesh.new()
    capsule(bm, hand + Vector((0.03, 0, -0.03)), lc + Vector((0.08, 0, -0.04)), 0.017)
    torus(bm, lc, 0.1, 0.016, axis=(1, -0.25, 0))
    to_obj(bm, "magnifier", gold_mat())
    bm = bmesh.new(); cyl(bm, lc, 0.1, 0.008, axis=(1, -0.25, 0), seg=48)
    to_obj(bm, "lens", plastic_mat("lens", "#DDEEFF", rough=0.0, transmission=1.0))
    # tiny sign on a post
    bm = bmesh.new(); capsule(bm, (-0.42, 0.0, z), (-0.42, 0.0, z + 0.3), 0.01)
    box(bm, (-0.42, 0.0, z), (0.1, 0.1, 0.02))
    to_obj(bm, "post", gold_mat())
    uv_quad("sign", 0.09, 0.065, T(-0.42, -0.012, z + 0.32), image_mat("sign", sign_image(), rough=0.5))
    bm = bmesh.new(); box(bm, (-0.42, 0.0, z + 0.32), (0.1, 0.018, 0.075))
    to_obj(bm, "signback", gold_mat(), smooth=False)

def top_padlock(z):
    gm = gold_mat()
    # door with frame, standing a bit left
    dx = -0.17
    bm = bmesh.new()
    box(bm, (dx, 0.05, z + 0.48), (0.42, 0.06, 0.96))
    to_obj(bm, "door", gm, smooth=False)
    bevel(bpy.data.objects["door"], 0.01, 2)
    bm = bmesh.new()
    for (cx, cz, sx, sz) in ((dx - 0.23, 0.5, 0.05, 1.0), (dx + 0.23, 0.5, 0.05, 1.0), (dx, 0.985, 0.51, 0.05)):
        box(bm, (cx, 0.05, z + cz), (sx, 0.1, sz))
    # door panels (raised)
    for cz in (0.27, 0.7):
        box(bm, (dx, 0.015, z + cz), (0.3, 0.02, 0.32))
    ob = to_obj(bm, "doorframe", gm, smooth=False); bevel(ob, 0.008, 2)
    # hasp + giant padlock
    lc = Vector((dx + 0.12, -0.08, z + 0.5))
    bm = bmesh.new()
    box(bm, lc + Vector((0, 0.06, 0.12)), (0.06, 0.03, 0.14))
    box(bm, lc + Vector((0, 0, -0.09)), (0.38, 0.12, 0.3))
    torus(bm, lc + Vector((0, 0, 0.08)), 0.12, 0.032, axis=(0, 1, 0), arc=(math.pi, 2 * math.pi), segs=32)
    capsule(bm, lc + Vector((-0.12, 0, 0.08)), lc + Vector((-0.12, 0, 0.0)), 0.032)
    capsule(bm, lc + Vector((0.12, 0, 0.08)), lc + Vector((0.12, 0, 0.0)), 0.032)
    ob = to_obj(bm, "padlock", gold_mat("gold_fig", seam=True), smooth=True)
    fuse(ob, 0.004, smooth=2, factor=0.5)
    # keyhole
    bm = bmesh.new(); cyl(bm, lc + Vector((0, -0.061, -0.06)), 0.026, 0.006, axis=(0, 1, 0), seg=24)
    box(bm, lc + Vector((0, -0.061, -0.11)), (0.02, 0.006, 0.08))
    to_obj(bm, "keyhole", plastic_mat("black", "#111111", rough=0.3), smooth=False)
    # figure pushing on door, leaning hard from the right
    def b(bm):
        M = T(dx + 0.42, -0.02, z) @ Matrix.Rotation(math.radians(20), 4, "Z")
        man(bm, M,
            head=(-0.2, -0.0, 0.58), neck=(-0.15, 0, 0.52), chest=(-0.11, 0, 0.47), pelvis=(0.0, 0, 0.33),
            sh_l=(-0.16, -0.06, 0.5), el_l=(-0.24, -0.06, 0.55), ha_l=(-0.29, -0.06, 0.62),
            sh_r=(-0.12, 0.06, 0.52), el_r=(-0.22, 0.06, 0.5), ha_r=(-0.3, 0.06, 0.48),
            hi_l=(-0.0, -0.05, 0.33), kn_l=(-0.03, -0.05, 0.18), an_l=(0.08, -0.05, 0.04), to_l=(0.02, -0.06, 0.02),
            hi_r=(0.02, 0.05, 0.33), kn_r=(0.14, 0.05, 0.2), an_r=(0.26, 0.05, 0.05), to_r=(0.22, 0.05, 0.02))
        return M
    figure_obj("pusher", b)

def top_emptyframe(z):
    gm = gold_mat("gold_fig", seam=True)
    c = Vector((0, 0, z + 0.48))
    w, h = 0.6, 0.78
    bm = bmesh.new()
    # moulded rectangular frame: four bars with rounded profile
    for (p1, p2) in (((-w / 2, h / 2), (w / 2, h / 2)), ((-w / 2, -h / 2), (w / 2, -h / 2)), ((-w / 2, -h / 2), (-w / 2, h / 2)), ((w / 2, -h / 2), (w / 2, h / 2))):
        capsule(bm, c + Vector((p1[0], 0, p1[1])), c + Vector((p2[0], 0, p2[1])), 0.04)
        capsule(bm, c + Vector((p1[0] * 0.86, -0.01, p1[1] * 0.89)), c + Vector((p2[0] * 0.86, -0.01, p2[1] * 0.89)), 0.018)
    # beads along the frame
    for i in range(11):
        u = -w / 2 + w * i / 10
        sphere(bm, c + Vector((u, -0.035, h / 2)), 0.016); sphere(bm, c + Vector((u, -0.035, -h / 2)), 0.016)
    for i in range(14):
        v = -h / 2 + h * i / 13
        sphere(bm, c + Vector((w / 2, -0.035, v)), 0.016); sphere(bm, c + Vector((-w / 2, -0.035, v)), 0.016)
    # corner scrolls and crest
    for sx in (-1, 1):
        for sz in (-1, 1):
            cc = c + Vector((sx * w / 2, -0.02, sz * h / 2))
            torus(bm, cc + Vector((sx * 0.05, 0, sz * 0.05)), 0.045, 0.014, axis=(0, 1, 0), segs=24)
            sphere(bm, cc, 0.055)
    crest = c + Vector((0, -0.01, h / 2 + 0.06))
    sphere(bm, crest, 0.05, sc=(1.4, 0.6, 1))
    for sx in (-1, 1):
        torus(bm, crest + Vector((sx * 0.1, 0, -0.01)), 0.05, 0.013, axis=(0, 1, 0), segs=24, arc=(0, 1.5 * math.pi))
        sphere(bm, crest + Vector((sx * 0.2, 0, -0.04)), 0.022)
    # little feet
    for sx in (-1, 1):
        capsule(bm, c + Vector((sx * 0.22, 0.0, -h / 2)), Vector((sx * 0.24, 0.0, z + 0.03)), 0.022, 0.03)
    # hanging nail with a string, crooked
    ob = to_obj(bm, "frame", gm)
    fuse(ob, 0.004, smooth=3, factor=0.5)
    # a single sad price tag hanging off the corner
    bm = bmesh.new(); box(bm, c + Vector((w / 2 + 0.06, -0.05, -h / 2 + 0.06)), (0.07, 0.004, 0.045), rot=Matrix.Rotation(math.radians(25), 4, "Y"))
    to_obj(bm, "tag", plastic_mat("tagpaper", "#F4EEDC", rough=0.6), smooth=False)
    bm = bmesh.new(); capsule(bm, c + Vector((w / 2 + 0.02, -0.05, -h / 2 + 0.1)), c + Vector((w / 2 + 0.04, -0.05, -h / 2 + 0.08)), 0.003)
    to_obj(bm, "tagstring", plastic_mat("tagpaper", "#F4EEDC"))

def top_brokenchain(z):
    gm = gold_mat("gold_fig", seam=True)
    bm = bmesh.new()
    # two posts
    for sx in (-1, 1):
        capsule(bm, (sx * 0.42, 0, z), (sx * 0.42, 0, z + 0.62), 0.035)
        sphere(bm, (sx * 0.42, 0, z + 0.66), 0.05)
        torus(bm, (sx * 0.42 - sx * 0.04, 0, z + 0.58), 0.04, 0.012, axis=(0, 1, 0), segs=20)
    to_obj(bm, "posts", gold_mat())
    # chain hanging from each post towards the middle, then dangling down where it broke
    def link_at(bm, p, d, rot90, broken=0.0):
        d = Vector(d).normalized()
        L, R, r = 0.075, 0.042, 0.013
        # stadium-shaped link built from two half tori and two bars
        side = Vector((0, 1, 0)) if rot90 else d.cross(Vector((0, 1, 0))).normalized()
        a, b2 = p - d * L / 2, p + d * L / 2
        for s in (1, -1):
            if broken and s == -1:
                continue
            capsule(bm, a + side * R * s, b2 + side * R * s, r, seg=12)
        # ends as tori arcs
        for endc, sgn in ((a, -1), (b2, 1)):
            M = T(*endc) @ Matrix(((side.x, d.x * sgn, 0, 0), (side.y, d.y * sgn, 0, 0), (side.z, d.z * sgn, 0, 0), (0, 0, 0, 1)))
            pass
        for endc in (a, b2):
            sphere(bm, endc + side * R, r * 1.02, seg=12); sphere(bm, endc - side * R, r * 1.02, seg=12)
            capsule(bm, endc + side * R, endc + side * R * 0.3 + (endc - p).normalized() * 0.03, r, seg=12)
            capsule(bm, endc - side * R, endc - side * R * 0.3 + (endc - p).normalized() * 0.03, r, seg=12)
            capsule(bm, endc + side * R * 0.3 + (endc - p).normalized() * 0.03, endc - side * R * 0.3 + (endc - p).normalized() * 0.03, r, seg=12)
    def chain(start, pts_dir, n, bm, broken_last=False):
        p = Vector(start)
        out = []
        for i in range(n):
            d = pts_dir(i)
            p = p + Vector(d).normalized() * 0.105
            link_at(bm, p, d, i % 2 == 1, broken=(broken_last and i == n - 1))
            out.append(p)
        return out
    bm = bmesh.new()
    # left: sags towards centre then hangs straight down
    chain((-0.38, 0, z + 0.58), lambda i: (1, 0, -0.25 - 0.18 * i) if i < 3 else (0.12, 0, -1), 6, bm, broken_last=True)
    chain((0.38, 0, z + 0.58), lambda i: (-1, 0, -0.25 - 0.18 * i) if i < 3 else (-0.1, 0, -1), 5, bm)
    ob = to_obj(bm, "chain", gm)
    fuse(ob, 0.0035, smooth=3, factor=0.5)
    # the snapped link's open half and a broken piece fallen on the platform
    bm = bmesh.new()
    torus(bm, (0.03, -0.02, z + 0.025), 0.045, 0.013, axis=(0.1, 0.2, 1), segs=24, arc=(0.3, math.pi * 1.1), sx=1.6)
    to_obj(bm, "fallenbit", gold_mat())
    # "snap" spark marks
    bm = bmesh.new()
    for ang in (30, 70, 110, 150):
        a = math.radians(ang)
        o = Vector((0.0, -0.04, z + 0.43))
        capsule(bm, o + Vector((math.cos(a), 0, math.sin(a))) * 0.07, o + Vector((math.cos(a), 0, math.sin(a))) * 0.13, 0.008)
    to_obj(bm, "snaplines", gold_mat())

def shell_mat():
    if "shell" in MATS:
        return MATS["shell"]
    m, nt, b, out = new_mat("shell")
    col = hexlin(GOLD)
    b.inputs["Metallic"].default_value = 1.0
    b.inputs["Roughness"].default_value = 0.2
    b.inputs["Coat Weight"].default_value = 0.35
    b.inputs["Coat Roughness"].default_value = 0.05
    tc = node(nt, "ShaderNodeTexCoord")
    vor = node(nt, "ShaderNodeTexVoronoi", Scale=5.5, Randomness=0.35, _feature="DISTANCE_TO_EDGE")
    nt.links.new(tc.outputs["Object"], vor.inputs["Vector"])
    edge = math_node(nt, "LESS_THAN", vor.outputs["Distance"], 0.035)
    soft = math_node(nt, "MINIMUM", math_node(nt, "MULTIPLY", vor.outputs["Distance"], 6.0), 1.0)
    base = mix_rgb(nt, edge, col, (col[0] * 0.3, col[1] * 0.18, 0.0, 1))
    nt.links.new(base, b.inputs["Base Color"])
    bump = node(nt, "ShaderNodeBump", Strength=0.6, Distance=0.02)
    nt.links.new(soft, bump.inputs["Height"])
    nt.links.new(bump.outputs["Normal"], b.inputs["Normal"])
    MATS["shell"] = m
    return m

def top_turtle(z):
    R = Matrix.Rotation(math.radians(-18), 4, "Z")
    c = Vector((0.14, 0, z + 0.16))
    def W(v):   # turtle-local -> world
        return c + (R.to_3x3() @ Vector(v))
    def b(bm):
        # head on a straining, outstretched neck (walking left, towards the finish)
        capsule(bm, W((-0.2, 0, -0.02)), W((-0.36, 0, 0.08)), 0.07, 0.06)
        sphere(bm, W((-0.43, -0.005, 0.12)), 0.09, sc=(1.2, 0.95, 0.9))
        # stubby legs, mid-stride
        for (lx, ly, fx) in ((-0.17, -0.15, -0.27), (0.18, -0.15, 0.27), (-0.15, 0.15, -0.08), (0.18, 0.15, 0.12)):
            p0 = W((lx, ly, -0.04)); p1 = W((fx, ly * 1.15, 0)); p1.z = z + 0.04
            capsule(bm, p0, p1, 0.065, 0.058)
            f = W((fx - 0.03, ly * 1.15, 0)); f.z = z + 0.03
            sphere(bm, f, 0.06, sc=(1.4, 1.1, 0.6))
        capsule(bm, W((0.28, 0, -0.04)), W((0.38, 0, -0.1)), 0.035, 0.012)
        return c
    figure_obj("turtlebody", b)
    # domed shell with scute grooves, and a rim
    bm = bmesh.new()
    sphere(bm, c + Vector((0, 0, 0.0)), 0.31, sc=(1.0, 0.82, 0.78), rot=R, seg=64)
    sh = to_obj(bm, "shell", shell_mat())
    bm = bmesh.new(); sphere(bm, c + Vector((0, 0, -0.03)), 0.34, sc=(1.0, 0.86, 0.16), rot=R, seg=64)
    to_obj(bm, "rim", gold_mat("gold_fig", seam=True))
    blk = plastic_mat("black", "#111111", rough=0.3)
    # eyes: two black dots on the head (front-facing side)
    bm = bmesh.new()
    sphere(bm, W((-0.47, -0.075, 0.16)), 0.017); sphere(bm, W((-0.39, -0.085, 0.165)), 0.015)
    to_obj(bm, "eyes", blk)
    # sweat drops flying off the head
    tear = plastic_mat("tear", "#58B7FF", rough=0.05, transmission=0.85, coat=1.0)
    bm = bmesh.new()
    for (x, zz, s) in ((-0.33, 0.33, 1.0), (-0.24, 0.29, 0.75)):
        prof = [(0, 0)] + [(0.032 * s * math.sin(math.pi * u) ** 0.8 * (1 - 0.45 * u), 0.08 * s * u) for u in np.linspace(0.04, 1.0, 14)] + [(0, 0.084 * s)]
        lathe(bm, prof, M=T(*W((x, -0.05, zz))) @ Matrix.Rotation(math.radians(30), 4, "Y"), segs=24)
    to_obj(bm, "sweat", tear)
    # racing bib on the shell side facing camera, crooked, with gold safety pins
    bibM = T(*(W((0.03, -0.25, 0.06)))) @ R @ Matrix.Rotation(math.radians(-7), 4, "Y") @ Matrix.Rotation(math.radians(-20), 4, "X")
    bm = bmesh.new(); box(bm, (0, 0, 0), (0.24, 0.008, 0.17))
    bib = to_obj(bm, "bib", plastic_mat("bibpaper", "#F7F4EA", rough=0.55), smooth=False)
    bib.matrix_world = bibM
    text_obj("88", 0.14, bibM @ T(0, -0.006, -0.008) @ Matrix.Rotation(math.radians(90), 4, "X"), blk, extrude=0.002)
    bm = bmesh.new()
    for sx in (-1, 1):
        p = bibM @ Vector((sx * 0.095, -0.008, 0.07))
        capsule(bm, p + Vector((-0.02, 0, 0)), p + Vector((0.02, 0, 0)), 0.005, seg=8)
    to_obj(bm, "pins", gold_mat())
    # finish line just ahead of the nose: checkered strip on the stage + pole with a big checkered flag
    chk = image_mat("checker", checker_image(), rough=0.5)
    fx = -0.43
    uv_quad("finishline", 0.07, 0.32, T(fx, -0.0, z + 0.003) @ Matrix.Rotation(math.radians(-90), 4, "X") @ Matrix.Rotation(math.radians(90), 4, "Y"), chk)
    bm = bmesh.new()
    capsule(bm, (fx - 0.02, 0.05, z), (fx - 0.02, 0.05, z + 0.7), 0.014)
    sphere(bm, (fx - 0.02, 0.05, z + 0.71), 0.026)
    to_obj(bm, "flagpole", gold_mat())
    # wavy flag cloth
    me = bpy.data.meshes.new("flag"); vs, fs = [], []
    nu, nv = 16, 6
    for j in range(nv + 1):
        for i in range(nu + 1):
            u, v = i / nu, j / nv
            vs.append((fx - 0.02 - 0.3 * u, 0.05 + 0.03 * math.sin(u * 7) * u, z + 0.68 - 0.2 * v - 0.03 * u))
    for j in range(nv):
        for i in range(nu):
            a = j * (nu + 1) + i
            fs.append((a, a + 1, a + nu + 2, a + nu + 1))
    me.from_pydata(vs, [], fs); uv = me.uv_layers.new()
    for f in me.polygons:
        f.use_smooth = True
        for li in f.loop_indices:
            vi = me.loops[li].vertex_index
            uv.data[li].uv = ((vi % (nu + 1)) / nu * 0.5, 1 - (vi // (nu + 1)) / nv)
    me.materials.append(chk)
    ob = bpy.data.objects.new("flag", me); bpy.context.scene.collection.objects.link(ob)
    ob.modifiers.new("t", "SOLIDIFY").thickness = 0.004

def top_ghost(z):
    def b(bm):
        M = T(-0.2, 0, z) @ Matrix.Rotation(math.radians(-15), 4, "Z")
        man(bm, M,
            sh_r=(0.105, 0, 0.555), el_r=(0.18, -0.07, 0.44), ha_r=(0.27, -0.09, 0.43),
            el_l=(-0.14, 0, 0.42), ha_l=(-0.15, -0.02, 0.29),
            kn_l=(-0.065, 0, 0.2), an_l=(-0.075, 0.02, 0.045), kn_r=(0.06, -0.02, 0.2), an_r=(0.07, -0.03, 0.045), to_r=(0.075, -0.1, 0.025))
        return M
    fig, M = figure_obj("greeter", b)
    hand = M @ Vector((0.27, -0.09, 0.43))
    # bedsheet ghost: lathe dome with wavy hem; white plastic
    sheet = plastic_mat("sheet", "#F2F0EA", rough=0.4, coat=0.5)
    gx = 0.24
    bm = bmesh.new()
    prof = [(0, 0.82)] + [(0.17 * math.sin(t), 0.66 + 0.16 * math.cos(t)) for t in np.linspace(0.15, math.pi / 2, 8)] + \
           [(0.17 + 0.02 * u, 0.66 - 0.32 * u) for u in np.linspace(0.1, 1, 6)] + [(0.19 + 0.06 * u * u, 0.34 - 0.3 * u) for u in np.linspace(0.1, 1, 8)]
    me_bm = bm
    lathe(bm, prof + [(0.24, 0.03), (0.22, 0.03), (0.0, 0.03)], M=T(gx, 0.02, z), segs=96)
    # hem wave: displace verts near the bottom
    for v in bm.verts:
        lz = v.co.z - z
        if lz < 0.12:
            a = math.atan2(v.co.y - 0.02, v.co.x - gx)
            v.co.z += 0.03 * math.sin(a * 7) * (0.12 - lz) / 0.12
    # stubby arm reaching out to shake
    capsule(bm, Vector((gx - 0.12, -0.04, z + 0.5)), hand + Vector((0.04, 0.0, 0.0)), 0.045, 0.04)
    g = to_obj(bm, "ghost", sheet)
    fuse(g, 0.0045, smooth=3, factor=0.5)
    blk = plastic_mat("black", "#111111", rough=0.3)
    bm = bmesh.new()
    for sx in (-0.055, 0.05):
        sphere(bm, (gx + sx, -0.15, z + 0.66), 0.03, sc=(0.8, 0.5, 1.25))
    sphere(bm, (gx, -0.165, z + 0.56), 0.026, sc=(1, 0.5, 1.3))  # little 'o' mouth
    to_obj(bm, "ghosteyes", blk)

def top_tape(z):
    # "it was THIS big": arms spread wide, tape stretched between the hands, nothing in between
    def b(bm):
        M = T(0.0, 0.02, z)
        man(bm, M,
            sh_l=(-0.105, 0, 0.555), el_l=(-0.21, -0.03, 0.53), ha_l=(-0.31, -0.06, 0.53),
            sh_r=(0.105, 0, 0.555), el_r=(0.21, -0.03, 0.53), ha_r=(0.31, -0.06, 0.53),
            kn_l=(-0.07, 0, 0.2), an_l=(-0.09, 0, 0.045), to_l=(-0.11, -0.07, 0.025),
            kn_r=(0.07, 0, 0.2), an_r=(0.09, 0, 0.045), to_r=(0.11, -0.07, 0.025))
        return M
    fig, M = figure_obj("measurer", b)
    hl = M @ Vector((-0.31, -0.06, 0.53)); hr = M @ Vector((0.31, -0.06, 0.53))
    bm = bmesh.new(); box(bm, hl + Vector((-0.05, -0.03, 0.0)), (0.1, 0.07, 0.11))
    case = to_obj(bm, "tapecase", gold_mat(), smooth=False); bevel(case, 0.025, 4)
    bm = bmesh.new(); cyl(bm, hl + Vector((-0.05, -0.067, 0.0)), 0.03, 0.006, axis=(0, 1, 0), seg=24)
    to_obj(bm, "caselabel", plastic_mat("black", "#111111", rough=0.3), smooth=False)
    tp = image_mat("tape", tape_image(), rough=0.45)
    start = hl + Vector((0.0, -0.1, -0.03)); end = hr + Vector((0.0, -0.1, -0.03))
    pts = [start + (end - start) * u + Vector((0, 0, -0.015 * math.sin(math.pi * u))) for u in np.linspace(0, 1, 30)]
    me = bpy.data.meshes.new("blade"); vs, fs = [], []
    for p in pts:
        vs += [tuple(p + Vector((0, 0.004, -0.025))), tuple(p + Vector((0, -0.004, 0.025)))]
    for i in range(len(pts) - 1):
        fs.append((2 * i, 2 * i + 2, 2 * i + 3, 2 * i + 1))
    me.from_pydata(vs, [], fs); uv = me.uv_layers.new()
    for f in me.polygons:
        for li in f.loop_indices:
            vi = me.loops[li].vertex_index
            uv.data[li].uv = ((vi // 2) / (len(pts) - 1) * 0.6, vi % 2)
    me.materials.append(tp)
    ob = bpy.data.objects.new("blade", me); bpy.context.scene.collection.objects.link(ob)
    ob.modifiers.new("t", "SOLIDIFY").thickness = 0.003
    bm = bmesh.new(); box(bm, end + Vector((0.01, 0, 0)), (0.012, 0.016, 0.065))
    to_obj(bm, "hook", plastic_mat("steel", "#9A9A9A", rough=0.3), smooth=False)

def top_megaphone(z):
    def b(bm):
        M = T(0.18, 0, z) @ Matrix.Rotation(math.radians(-20), 4, "Z")
        man(bm, M,
            head=(-0.03, -0.02, 0.69), neck=(-0.02, 0, 0.6), chest=(-0.01, 0, 0.52),
            sh_l=(-0.1, 0, 0.555), el_l=(-0.2, -0.05, 0.5), ha_l=(-0.22, -0.05, 0.62),
            sh_r=(0.105, 0, 0.555), el_r=(0.03, -0.12, 0.5), ha_r=(-0.12, -0.1, 0.62),
            kn_l=(-0.09, -0.04, 0.2), an_l=(-0.13, -0.05, 0.045), to_l=(-0.17, -0.1, 0.025),
            kn_r=(0.08, 0.03, 0.2), an_r=(0.12, 0.05, 0.045), to_r=(0.12, -0.02, 0.025))
        return M
    fig, M = figure_obj("shouter", b)
    mouth = M @ Vector((-0.11, -0.06, 0.68))
    # megaphone held backwards: the wide bell is clamped over the face, narrow end points away
    axis = (M.to_3x3() @ Vector((-1, -0.05, 0.08))).normalized()
    bm = bmesh.new()
    lathe(bm, [(0.0, 0.0), (0.16, 0.0), (0.155, 0.015), (0.03, 0.36), (0.035, 0.38), (0.0, 0.385)], M=T(*(mouth + axis * 0.0)) @ align_z(axis), segs=64)
    to_obj(bm, "megaphone", gold_mat())
    # handle under it
    bm = bmesh.new(); capsule(bm, mouth + axis * 0.2, mouth + axis * 0.2 + Vector((0, 0, -0.1)), 0.02)
    to_obj(bm, "mhandle", gold_mat())
    # shout lines coming out of the tiny end
    bm = bmesh.new()
    tip = mouth + axis * 0.42
    for ang in (-25, 0, 25):
        d = (Matrix.Rotation(math.radians(ang), 3, "Y") @ axis)
        capsule(bm, tip + d * 0.03, tip + d * 0.09, 0.008)
    to_obj(bm, "shout", gold_mat())

def top_envelope(z):
    gm = gold_mat("gold_fig", seam=True)
    c = Vector((0, 0, z + 0.27))
    Rz = Matrix.Rotation(math.radians(6), 4, "Z") @ Matrix.Rotation(math.radians(-4), 4, "Y")
    bm = bmesh.new(); box(bm, (0, 0, 0), (0.7, 0.05, 0.46))
    env = to_obj(bm, "envelope", gm, smooth=False); env.matrix_world = T(*c) @ Rz; bevel(env, 0.012, 3)
    # embossed address lines + flap ridges on the back are hidden; front shows address lines
    bm = bmesh.new()
    for k, (Lx, zz) in enumerate(((0.3, -0.02), (0.26, -0.08), (0.2, -0.14))):
        box(bm, (-0.02 + Lx / 2 - 0.13, -0.028, zz), (Lx, 0.008, 0.022))
    ob = to_obj(bm, "address", gold_mat(), smooth=False); ob.matrix_world = T(*c) @ Rz; bevel(ob, 0.004, 1)
    st = uv_quad("stamp", 0.12, 0.15, T(*c) @ Rz @ T(0.25, -0.0265, 0.13), image_mat("stamp", stamp_image(), rough=0.5))
    st.active_material.blend_method = "CLIP" if hasattr(st.active_material, "blend_method") else None
    # make stamp alpha work (perforations)
    nt = st.active_material.node_tree
    tx = next(n for n in nt.nodes if n.type == "TEX_IMAGE"); b = next(n for n in nt.nodes if n.type == "BSDF_PRINCIPLED")
    nt.links.new(tx.outputs["Alpha"], b.inputs["Alpha"])
    # little stand behind (envelope stands upright on its edge on a gold foot)
    bm = bmesh.new(); box(bm, (0, 0.06, z + 0.02), (0.5, 0.18, 0.04))
    bevel(to_obj(bm, "envfoot", gold_mat(), smooth=False), 0.01, 2)
    # red wax-look seal on the front lower-left? no: sealed flap is at back; show a tiny corner of the flap tip peeking over the top
    bm = bmesh.new()
    capsule(bm, (-0.2, 0.03, 0.2), (0.0, 0.03, 0.05), 0.008); capsule(bm, (0.0, 0.03, 0.05), (0.2, 0.03, 0.2), 0.008)
    ob = to_obj(bm, "flapline", gold_mat()); ob.matrix_world = T(*c) @ Rz
    # cobweb strand from envelope corner to platform: never posted, gathering dust
    web = plastic_mat("web", "#FFFFFF", rough=0.3, emission=0.2)
    bm = bmesh.new()
    corner = T(*c) @ Rz @ Vector((-0.35, -0.03, -0.23))
    for (dx, dz) in ((-0.07, 0.17), (-0.02, 0.2), (-0.09, 0.08)):
        capsule(bm, corner, corner + Vector((dx, 0, dz)), 0.0018, seg=6)
    for t in (0.35, 0.7):
        pts = [corner + Vector((dx, 0, dz)) * t for (dx, dz) in ((-0.07, 0.17), (-0.02, 0.2), (-0.09, 0.08))]
        capsule(bm, pts[0], pts[1], 0.0015, seg=6); capsule(bm, pts[0], pts[2], 0.0015, seg=6)
    to_obj(bm, "web", web)

def top_four(z):
    gm = gold_mat()
    # tiny podium: single block marked 4
    bm = bmesh.new(); box(bm, (0, 0, z + 0.09), (0.36, 0.26, 0.18))
    bevel(to_obj(bm, "podium", gm, smooth=False), 0.01, 2)
    text_obj("4", 0.15, T(0, -0.132, z + 0.09) @ Matrix.Rotation(math.radians(90), 4, "X"), foil_mat("red"), extrude=0.008)
    # four identical figures crammed on it, two of them half off the edge
    poses = [(-0.13, 0.03, 8, {}), (-0.04, -0.06, -4, {}), (0.06, 0.05, 6, {}), (0.155, -0.03, 18,
             dict(an_r=(0.1, -0.02, 0.12), to_r=(0.12, -0.08, 0.12), kn_r=(0.09, -0.04, 0.22),
                  sh_r=(0.105, 0, 0.555), el_r=(0.2, 0, 0.62), ha_r=(0.24, 0, 0.73)))]
    for i, (x, y, rz, over) in enumerate(poses):
        def b(bm, x=x, y=y, rz=rz, over=over):
            M = T(x, y, z + 0.18) @ Matrix.Rotation(math.radians(rz), 4, "Y") @ S(0.62, 0.62, 0.62)
            o = dict(el_l=(-0.15, 0, 0.62), ha_l=(-0.17, 0, 0.75) if i % 2 == 0 else (-0.14, 0, 0.3))
            o.update(over)
            man(bm, M, **o)
        figure_obj("four_%d" % i, b, voxel=0.0035)

def top_blank(z):
    def b(bm):
        # ball on a little stem
        sphere(bm, (0, 0, z + 0.12), 0.12, seg=48)
        capsule(bm, (0, 0, z), (0, 0, z + 0.05), 0.05)
        # tripping victory figure: toe catches the ball, body pitched forward-left, arms flailing
        M = T(0.03, 0, z + 0.2) @ Matrix.Rotation(math.radians(-32), 4, "Y")
        P = man(bm, M,
                head=(0, -0.03, 0.70), neck=(0, -0.01, 0.6),
                sh_l=(-0.105, 0, 0.555), el_l=(-0.22, -0.03, 0.64), ha_l=(-0.3, -0.04, 0.76),
                sh_r=(0.105, 0, 0.555), el_r=(0.22, -0.05, 0.47), ha_r=(0.3, -0.07, 0.4),
                hi_l=(-0.055, 0, 0.36), kn_l=(-0.07, -0.05, 0.2), an_l=(-0.06, 0.0, 0.04), to_l=(-0.06, -0.07, 0.0),
                hi_r=(0.055, 0, 0.36), kn_r=(0.16, 0.04, 0.27), an_r=(0.28, 0.06, 0.24), to_r=(0.32, 0.03, 0.2))
        # robe skirt
        lathe(bm, [(0.0, 0.25), (0.11, 0.27), (0.085, 0.42), (0.0, 0.45)], M=M, segs=32)
        # wings: stacks of flattened feather ellipsoids, splayed back
        for s in (-1, 1):
            root = M @ Vector((s * 0.05, 0.07, 0.55))
            for k in range(5):
                ang = math.radians(25 + k * 14)
                L = 0.34 - k * 0.035
                tip = root + (M.to_3x3() @ Vector((s * math.sin(ang) * L * 0.8, 0.08 + k * 0.01, math.cos(ang) * L)))
                mid = (root + tip) / 2
                d = tip - root
                rot = align_z(d)
                sphere(bm, mid, L / 2, sc=(0.22, 0.07, 1.0), rot=rot, seg=16)
        # wreath flying out of the right hand
        torus(bm, M @ Vector((0.42, -0.05, 0.47)), 0.06, 0.018, axis=(0.6, -0.3, 0.6), segs=24)
        return M
    figure_obj("victory", b, voxel=0.004)
    bm = bmesh.new()
    for k in range(3):   # oops marks
        capsule(bm, (-0.25 - k * 0.03, -0.1, z + 0.85 + k * 0.05), (-0.3 - k * 0.03, -0.1, z + 0.92 + k * 0.06), 0.008)
    to_obj(bm, "oops", gold_mat())

# id -> (column style, foil, column height, upper lean deg, topper lean deg, topper fn)
SPECS = {
    "santa":       ("single", "red",    1.0,  2.0,  0.0, top_santa),
    "clock":       ("single", "blue",   1.0, -1.5,  3.0, top_clock),
    "crystalball": ("twin",   "purple", 0.95, 1.2,  0.0, top_crystalball),
    "checklist":   ("single", "green",  1.0, -2.0,  0.0, top_checklist),
    "magnifier":   ("single", "red",    1.0,  1.4,  0.0, top_magnifier),
    "padlock":     ("twin",   "blue",   0.9, -1.8,  0.0, top_padlock),
    "emptyframe":  ("single", "purple", 1.0,  2.5, -1.0, top_emptyframe),
    "brokenchain": ("twin",   "green",  0.9, -1.2,  0.0, top_brokenchain),
    "turtle":      ("short",  "green",  1.0,  1.6,  0.0, top_turtle),
    "ghost":       ("single", "purple", 1.0, -2.2,  0.0, top_ghost),
    "tape":        ("single", "blue",   1.0,  1.8,  0.0, top_tape),
    "megaphone":   ("single", "red",    1.0, -1.4,  0.0, top_megaphone),
    "envelope":    ("short",  "blue",   1.0,  2.6,  0.0, top_envelope),
    "four":        ("twin",   "red",    0.9, -2.4,  0.0, top_four),
    "blank":       ("single", "purple", 1.0,  1.3,  0.0, top_blank),
}

# id -> (stage width in world units, 0 = none; topper scale about the riser top)
LOOK = {
    "santa": (0.0, 1.35), "clock": (0.0, 1.3), "crystalball": (0.0, 1.25), "checklist": (0.0, 1.2),
    "magnifier": (0.9, 1.3), "padlock": (1.0, 1.15), "emptyframe": (0.0, 1.3), "brokenchain": (1.0, 1.2),
    "turtle": (1.0, 1.3), "ghost": (0.9, 1.3), "tape": (0.9, 1.3), "megaphone": (0.0, 1.3),
    "envelope": (0.0, 1.35), "four": (0.0, 1.35), "blank": (0.0, 1.35),
}

# ----------------------------------------------------------------------------- scene, lights, camera
CAM_Z, CAM_DIST, CAM_TILT, LENS = 0.84, 11.5, 3.0, 136.0

def setup_scene(scale, samples):
    sc = bpy.context.scene
    sc.render.engine = "CYCLES"
    prefs = bpy.context.preferences.addons["cycles"].preferences
    prefs.compute_device_type = "METAL"; prefs.get_devices()
    for d in prefs.devices:
        d.use = d.type == "METAL"
    sc.cycles.device = "GPU"
    sc.cycles.samples = samples
    sc.cycles.use_adaptive_sampling = True
    sc.cycles.adaptive_threshold = 0.02
    sc.cycles.use_denoising = True
    try:
        sc.cycles.denoiser = "OPENIMAGEDENOISE"
    except Exception:
        pass
    sc.cycles.max_bounces = 10; sc.cycles.transmission_bounces = 10; sc.cycles.glossy_bounces = 6
    sc.render.film_transparent = True
    sc.render.resolution_x, sc.render.resolution_y = W, H
    sc.render.resolution_percentage = scale
    sc.render.image_settings.file_format = "PNG"
    sc.render.image_settings.color_mode = "RGBA"
    sc.render.image_settings.compression = 90
    try:
        sc.view_settings.view_transform = "AgX"
        for lk in ("AgX - Medium High Contrast", "Medium High Contrast", "AgX - Punchy", "Punchy"):
            try:
                sc.view_settings.look = lk; break
            except Exception:
                pass
    except Exception:
        pass
    # world: dim warm shop interior, mostly for reflections
    wd = bpy.data.worlds.new("shop"); sc.world = wd
    try:
        wd.use_nodes = True
    except Exception:
        pass
    nt = wd.node_tree
    bg = next(n for n in nt.nodes if n.type == "BACKGROUND")
    tc = nt.nodes.new("ShaderNodeTexCoord"); sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    nt.links.new(tc.outputs["Generated"], sep.inputs[0])
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].position = 0.35; ramp.color_ramp.elements[0].color = (0.05, 0.03, 0.018, 1)
    ramp.color_ramp.elements[1].position = 0.62; ramp.color_ramp.elements[1].color = (0.32, 0.27, 0.22, 1)
    mr = nt.nodes.new("ShaderNodeMapRange"); mr.inputs["From Min"].default_value = -1; mr.inputs["From Max"].default_value = 1
    nt.links.new(sep.outputs["Z"], mr.inputs["Value"]); nt.links.new(mr.outputs[0], ramp.inputs["Fac"])
    nt.links.new(ramp.outputs["Color"], bg.inputs["Color"])
    bg.inputs["Strength"].default_value = 1.0
    # camera: long lens, slightly below centre looking slightly up
    cd = bpy.data.cameras.new("cam"); cd.lens = LENS; cd.sensor_fit = "VERTICAL"; cd.sensor_height = 36
    cam = bpy.data.objects.new("cam", cd)
    cam.location = (0, -CAM_DIST, CAM_Z)
    cam.rotation_euler = (math.radians(90 + CAM_TILT), 0, 0)
    sc.collection.objects.link(cam); sc.camera = cam
    # lights
    def area(name, loc, rot, size, energy, color, shape="RECTANGLE", sy=None):
        ld = bpy.data.lights.new(name, "AREA"); ld.energy = energy; ld.color = color
        ld.shape = shape; ld.size = size; ld.size_y = sy or size
        ob = bpy.data.objects.new(name, ld); ob.location = loc; ob.rotation_euler = [math.radians(a) for a in rot]
        sc.collection.objects.link(ob)
        return ob
    area("key", (-4.5, -6.5, 5.5), (52, 0, -36), 2.5, 1500, (1.0, 0.8, 0.58))
    area("fill", (5.5, -5.0, 2.0), (75, 0, 48), 4.0, 450, (1.0, 0.9, 0.8))
    area("rimL", (-3.0, 4.0, 3.5), (-60, 0, -35), 1.5, 500, (1.0, 0.85, 0.7))
    area("rimR", (3.2, 4.0, 2.5), (-65, 0, 35), 1.5, 400, (0.85, 0.9, 1.0))
    area("top", (0, 0.5, 6.5), (0, 0, 0), 2.0, 150, (1.0, 0.95, 0.9))
    # fluorescent strip: emissive tube above and in front, visible only in reflections
    def strip(name, loc, length, strength, axis="X", rgb=(0.82, 0.93, 1.0)):
        bm = bmesh.new()
        cyl(bm, loc, 0.05, length, axis=(1, 0, 0) if axis == "X" else (0, 0, 1), seg=16)
        ob = to_obj(bm, name, emit_mat(name, rgb, strength))
        ob.visible_camera = False; ob.visible_shadow = False
        ob.visible_diffuse = False; ob.visible_transmission = False; ob.visible_volume_scatter = False
        return ob
    strip("tube", (0, -3.0, 5.2), 7.0, 120.0)
    strip("tube2", (0, -3.35, 5.25), 7.0, 120.0)
    # warm reflection cards (counter top glow and side window) so the gold has body colour
    def card(name, loc, rot, sx, sy, rgb, strength):
        bm = bmesh.new(); box(bm, (0, 0, 0), (sx, 0.01, sy))
        ob = to_obj(bm, name, emit_mat(name, rgb, strength), smooth=False)
        ob.location = loc; ob.rotation_euler = [math.radians(a) for a in rot]
        ob.visible_camera = False; ob.visible_shadow = False
        ob.visible_diffuse = False; ob.visible_transmission = False; ob.visible_volume_scatter = False
        return ob
    card("cardL", (-4.0, -2.5, 2.0), (0, 0, -55), 3.0, 5.0, (1.0, 0.86, 0.66), 3.5)
    card("cardR", (4.2, -1.5, 1.8), (0, 0, 60), 1.0, 5.0, (1.0, 0.95, 0.88), 2.5)
    card("cardLow", (0, -4.5, -0.6), (-70, 0, 0), 6.0, 1.6, (0.7, 0.45, 0.25), 0.9)
    # floor: shadow catcher just around the base footprint
    bm = bmesh.new(); box(bm, (0, 0, -0.005), (1.6, 1.3, 0.01))
    fl = to_obj(bm, "floor", plastic_mat("floor", "#808080"), smooth=False)
    fl.is_shadow_catcher = True
    return cam

def plate_rect(cam, corners):
    sc = bpy.context.scene
    pts = []
    for c in corners:
        v = world_to_camera_view(sc, cam, c)
        pts.append((v.x * W, (1 - v.y) * H))
    xs = [p[0] for p in pts]; ys = [p[1] for p in pts]
    tl, tr = pts[0], pts[1]
    rot = math.degrees(math.atan2(tr[1] - tl[1], tr[0] - tl[0]))
    return {"x": round(min(xs), 1), "y": round(min(ys), 1), "width": round(max(xs) - min(xs), 1),
            "height": round(max(ys) - min(ys), 1), "rotation": round(rot, 2),
            "corners": [[round(p[0], 1), round(p[1], 1)] for p in pts]}

def floor_line(cam):
    sc = bpy.context.scene
    v = world_to_camera_view(sc, cam, Vector((0, -BASE_D / 2 - 0.015, 0)))
    return round((1 - v.y) * H, 1)

def screen_bbox(objs):
    sc = bpy.context.scene; bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()
    xs, ys = [], []
    for o in objs:
        if o.type not in ("MESH", "FONT", "CURVE"):
            continue
        oe = o.evaluated_get(dg)
        for c in oe.bound_box:
            v = world_to_camera_view(sc, sc.camera, o.matrix_world @ Vector(c))
            xs.append(v.x * W); ys.append((1 - v.y) * H)
    return min(xs), min(ys), max(xs), max(ys)

def build(tid):
    style, foil, height, lean, tlean, fn = SPECS[tid]
    sw, tsc = LOOK.get(tid, (0.0, 1.3))
    top, upper, corners = body(style, foil, height, sw)
    pivot = (0, 0, BASE_H + PLINTH_H)
    colz = BASE_H + PLINTH_H + 0.09
    topper = new_objs(lambda: fn(top, top - (top - colz) / tsc) if tid == "checklist" else fn(top))
    def apply_scale(f):
        Ms = T(0, 0, top) @ S(f, f, f) @ T(0, 0, -top)
        for o in topper:
            if o.parent is None:
                o.matrix_world = Ms @ o.matrix_world
    if tsc != 1.0:
        apply_scale(tsc)
    for it in range(12):
        x0, y0, x1, y1 = screen_bbox(topper)
        if y0 >= 70 and x0 >= 45 and x1 <= W - 45:
            break
        apply_scale(0.96); tsc *= 0.96
    print("FIT", tid, round(tsc, 3), [round(v) for v in screen_bbox(topper)])
    if tlean:
        rot_about(topper, (0, 0, top), tlean)
    rot_about(upper + topper, pivot, lean)
    return corners

def main():
    a = parse_args()
    os.makedirs(a["out"], exist_ok=True)
    pj = os.path.join(a["out"], "plates.json")
    plates = json.load(open(pj)) if os.path.exists(pj) else {}
    times = {}
    for tid in a["ids"]:
        bpy.ops.wm.read_factory_settings(use_empty=True)
        MATS.clear()
        t0 = time.time()
        cam = setup_scene(a["scale"], a["samples"])
        corners = build(tid)
        bpy.context.view_layer.update()
        sc = bpy.context.scene
        suffix = "" if a["scale"] == 100 else "_s%d" % a["scale"]
        sc.render.filepath = os.path.join(a["out"], tid + suffix + ".png")
        t1 = time.time()
        bpy.ops.render.render(write_still=True)
        t2 = time.time()
        times[tid] = {"build_s": round(t1 - t0, 1), "render_s": round(t2 - t1, 1)}
        plates.setdefault("_meta", {})
        plates["_meta"].update({"image": [W, H], "floor_y": floor_line(cam),
                                "note": "plate rect in pixels at 900x1400, top-left origin; corners TL,TR,BR,BL; rotation in degrees"})
        plates[tid] = plate_rect(cam, corners)
        print("TIMING", tid, times[tid], flush=True)
    with open(pj, "w") as f:
        json.dump(plates, f, indent=1)
    print("TIMES", json.dumps(times))

main()
