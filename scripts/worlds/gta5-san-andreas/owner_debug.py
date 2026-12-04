"""Debug view: resolved popzone owner raster (smallest box wins) over the atlas.

Usage: python3 -I owner_debug.py <rawdir> <out.png> <x0> <y0> <x1> <y1>   (pixel crop at z4)
"""
import json
import os
import sys

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import FIT, to_px  # noqa: E402

raw, out = sys.argv[1], sys.argv[2]
X0, Y0, X1, Y1 = (int(v) for v in sys.argv[3:7])
N = 4096
Image.MAX_IMAGE_PIXELS = None
zones = json.load(open(os.path.join(raw, "zones.json")))
SKIP = {"BradT", "Oceana", "OCEANA", "IsHeistZone", "Prol", "CalafB"}
boxes = []
for zi, z in enumerate(zones):
    if z["Name"] in SKIP:
        continue
    for b in z["Bounds"]:
        x0, y0 = b["Minimum"]["X"], b["Minimum"]["Y"]
        x1, y1 = b["Maximum"]["X"], b["Maximum"]["Y"]
        boxes.append(((x1 - x0) * (y1 - y0), zi, x0, y0, x1, y1))
boxes.sort(key=lambda t: -t[0])
owner = np.full((N, N), -1, np.int16)
for _, zi, x0, y0, x1, y1 in boxes:
    c0, r1 = to_px(x0, y0, 4, *FIT)
    c1, r0 = to_px(x1, y1, 4, *FIT)
    c0, c1 = int(np.clip(round(float(c0)), 0, N)), int(np.clip(round(float(c1)), 0, N))
    r0, r1 = int(np.clip(round(float(r0)), 0, N)), int(np.clip(round(float(r1)), 0, N))
    owner[r0:r1, c0:c1] = zi
rng = np.random.default_rng(3)
pal = rng.integers(40, 255, size=(len(zones) + 1, 3)).astype(np.uint8)
pal[-1] = 0
atlas = np.asarray(Image.open(os.path.join(raw, "atlas_z4.png")).convert("RGB")).astype(float)
col = pal[owner].astype(float)
blend = (0.55 * atlas + 0.45 * col).astype(np.uint8)
crop = owner[Y0:Y1, X0:X1]
im = Image.fromarray(blend[Y0:Y1, X0:X1])
d = ImageDraw.Draw(im)
for zi in np.unique(crop):
    if zi < 0:
        continue
    m = crop == zi
    lab, n = ndimage.label(m)
    sizes = ndimage.sum(m, lab, index=np.arange(1, n + 1))
    for k in np.where(sizes > 300)[0]:
        rr, cc = np.where(lab == k + 1)
        d.text((cc.mean() - 10, rr.mean() - 5), zones[zi]["Name"], fill=(0, 0, 0))
im.save(out)
print(out, im.size)
