"""Turntable PNG sequences for the demo video, built from trophies.py (same camera, lights, materials).

Run: Blender --background --factory-startup --python tools/blender/turntable.py -- --id padlock
       [--samples 32] [--frames 1-75] [--out research/video/turn-padlock] [--seed 0] [--device CPU|GPU]

The trophy (and its shadow catcher) turns about the world Z axis; camera, lights, reflection
cards, tubes and world stay fixed, so reflections slide over the gold.
Stops (exit 3) if free disk < 1.5 GB or swap used > 8 GB, checked before every frame.
"""
import bpy, sys, os, math, time, types, subprocess, shutil
from mathutils import Matrix

HERE = os.path.dirname(os.path.abspath(__file__))
FPS = 30

# id -> (frame count, start deg, end deg, easing)
MOVES = {
    "padlock": (75, 0.0, 360.0, "inout"),
    "ghost":   (40, -70.0, 0.0, "out"),
    "blank":   (40, 70.0, 0.0, "out"),
}


def load_trophies():
    """Import trophies.py without running its module-level main()."""
    path = os.path.join(HERE, "trophies.py")
    src = open(path).read().rstrip()
    assert src.endswith("\nmain()"), "trophies.py no longer ends with main(); update turntable.py"
    mod = types.ModuleType("trophies"); mod.__file__ = path
    sys.modules["trophies"] = mod
    exec(compile(src[: -len("main()")], path, "exec"), mod.__dict__)
    return mod


def ease(t, kind):
    if kind == "inout":
        return (1 - math.cos(math.pi * t)) / 2          # slow start, slow stop
    return 1 - (1 - t) ** 3                             # ease-out cubic


def angle(tid, f):
    n, a0, a1, kind = MOVES[tid]
    t = (f - 1) / (n - 1)
    return a0 + (a1 - a0) * ease(t, kind)


def args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    a = {"samples": "32", "seed": "0", "device": "CPU"}
    for i in range(0, len(argv) - 1, 2):
        a[argv[i].lstrip("-")] = argv[i + 1]
    tid = a["id"]
    n = MOVES[tid][0]
    lo, hi = (a.get("frames") or "1-%d" % n).split("-")
    a["frames"] = range(int(lo), int(hi) + 1)
    a["out"] = a.get("out") or os.path.join(os.getcwd(), "research/video/turn-" + tid)
    return a


def guard():
    free = shutil.disk_usage("/System/Volumes/Data").free / 2**30
    sw = subprocess.run(["sysctl", "-n", "vm.swapusage"], capture_output=True, text=True).stdout
    used = float(sw.split("used = ")[1].split("M")[0]) / 1024
    if free < 1.5 or used > 8.0:
        print("GUARD STOP free=%.2fGB swap=%.2fGB" % (free, used), flush=True)
        sys.exit(3)
    return free, used


def main():
    a = args(); tid = a["id"]
    tr = load_trophies()
    bpy.ops.wm.read_factory_settings(use_empty=True)
    tr.MATS.clear()
    t0 = time.time()
    before = set(bpy.data.objects)
    cam = tr.setup_scene(100, int(a["samples"]))
    fixed = set(bpy.data.objects) - before - {bpy.data.objects["floor"]}
    tr.build(tid)
    sc = bpy.context.scene
    sc.cycles.seed = int(a["seed"])
    # CPU by default: on this 16 GB Mac a Metal render peaks at ~8.5 GB footprint and pushes
    # swap past the 8 GB limit; CPU peaks at ~2.7 GB at about the same speed (~10 s/frame)
    sc.cycles.device = a["device"]
    print("DEVICE", sc.cycles.device, "SAMPLES", sc.cycles.samples, flush=True)
    sc.render.fps = FPS
    if a.get("py"):
        exec(a["py"], {"bpy": bpy, "sc": sc})                       # test hook for render settings
    movers = [o for o in bpy.data.objects if o not in fixed and o.parent is None]
    base_m = {o.name: o.matrix_world.copy() for o in movers}
    os.makedirs(a["out"], exist_ok=True)
    print("BUILD", tid, round(time.time() - t0, 1), "s, movers", len(movers), flush=True)
    t1 = time.time()
    for f in a["frames"]:
        free, sw = guard()
        R = Matrix.Rotation(math.radians(angle(tid, f)), 4, "Z")
        for o in movers:
            o.matrix_world = R @ base_m[o.name]
        bpy.context.view_layer.update()
        sc.frame_current = f
        sc.render.filepath = os.path.join(a["out"], "%04d.png" % f)
        ts = time.time()
        bpy.ops.render.render(write_still=True)
        print("FRAME %d deg=%.2f %.1fs free=%.1fGB swap=%.2fGB" % (f, angle(tid, f), time.time() - ts, free, sw), flush=True)
    print("DONE", tid, len(a["frames"]), "frames", round(time.time() - t1, 1), "s", flush=True)


main()
