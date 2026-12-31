"""Renders the trophies: python3 tools/blender/render.py [names] [samples] [scale]
Needs `pip install bpy shapely pillow`. Writes public/t/<name>.webp and <name>-s.webp."""
import os, sys, tempfile
import bpy
from PIL import Image
import lib, tops

ALL = 'padlock ghost clock checklist crystalball envelope turtle emptyframe four santa tape brokenchain megaphone magnifier blank'.split()
names = sys.argv[1].split(',') if len(sys.argv) > 1 else ALL
samples = int(sys.argv[2]) if len(sys.argv) > 2 else 96
scale = float(sys.argv[3]) if len(sys.argv) > 3 else 1
out = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'public', 't')
for n in names:
    lib.reset(); lib._m.clear(); lib.base(); getattr(tops, n)(); lib.stage((int(1000 * scale), int(1100 * scale)), samples)
    png = os.path.join(tempfile.gettempdir(), n + '.png')
    bpy.context.scene.render.filepath = png
    bpy.ops.render.render(write_still=True)
    im = Image.open(png)
    im.save(os.path.join(out, n + '.webp'), quality=88, method=6)
    im.resize((320, 352), Image.LANCZOS).save(os.path.join(out, n + '-s.webp'), quality=86, method=6)
