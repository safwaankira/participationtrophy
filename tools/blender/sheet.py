"""Contact sheet: all trophies on walnut shelves (#4A2C1A), 1800 px wide, 3 shelves x 5.

Run: Blender --background --factory-startup --python tools/blender/sheet.py -- [assets/trophies]
"""
import bpy, sys, os, json
import numpy as np

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
D = argv[0] if argv else os.path.join(os.getcwd(), "assets/trophies")
IDS = ["santa", "clock", "crystalball", "checklist", "magnifier", "padlock", "emptyframe",
       "brokenchain", "turtle", "ghost", "tape", "megaphone", "envelope", "four", "blank"]
COLS, CW, CH = 5, 360, 560
SHELF = 34          # plank thickness
GAP = 18            # air above each row
meta = json.load(open(os.path.join(D, "plates.json")))["_meta"]
floor = meta["floor_y"] * CW / 900.0
rows = (len(IDS) + COLS - 1) // COLS
RH = GAP + CH
Wd, Hd = COLS * CW, rows * RH + 40

rng = np.random.default_rng(7)
walnut = np.array([0x4A, 0x2C, 0x1A]) / 255.0
y = np.arange(Hd)[:, None]; x = np.arange(Wd)[None, :]
grain = 0.06 * np.sin(x / 9.0 + 3 * np.sin(y / 70.0) + 2 * np.sin(x / 130.0)) + 0.04 * np.sin(x / 2.3 + y / 400.0)
bg = np.clip(walnut[None, None, :] * (0.78 + grain[..., None]), 0, 1)   # back wall: darker walnut
for r in range(rows):
    top = int(r * RH + GAP + floor)
    plank = walnut * (1.1 + 0.07 * np.sin(np.arange(Wd) / 5.0 + 2 * np.sin(np.arange(Wd) / 90.0)))[:, None]
    bg[top:top + SHELF, :, :] = np.clip(plank[None, :, :], 0, 1)
    bg[top:top + 3, :, :] = np.clip(walnut * 1.6, 0, 1)                 # lit front edge
    sh = bg[top + SHELF:top + SHELF + 10]
    sh *= np.linspace(0.45, 1.0, 10)[:len(sh), None, None]  # shadow under plank

for i, tid in enumerate(IDS):
    p = os.path.join(D, tid + ".png")
    if not os.path.exists(p):
        continue
    img = bpy.data.images.load(p)
    img.scale(CW, CH)
    a = np.array(img.pixels[:], dtype=np.float32).reshape(CH, CW, 4)[::-1]
    r, c = divmod(i, COLS)
    y0, x0 = r * RH + GAP, c * CW
    al = a[..., 3:4]
    bg[y0:y0 + CH, x0:x0 + CW, :] = a[..., :3] * al + bg[y0:y0 + CH, x0:x0 + CW, :] * (1 - al)

out = bpy.data.images.new("sheet", Wd, Hd, alpha=False)
rgba = np.ones((Hd, Wd, 4), np.float32); rgba[..., :3] = bg
out.pixels.foreach_set(rgba[::-1].ravel())
out.filepath_raw = os.path.join(D, "sheet.jpg"); out.file_format = "JPEG"
sc = bpy.context.scene; sc.view_settings.view_transform = "Standard"; sc.view_settings.look = "None"
sc.render.image_settings.file_format = "JPEG"; sc.render.image_settings.quality = 88
out.save_render(os.path.join(D, "sheet.jpg"), scene=sc)
print("SHEET", Wd, Hd)
