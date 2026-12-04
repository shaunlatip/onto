"""Debug view: popzone boxes drawn over the atlas map (city crop).

Usage: python3 -I zones_debug.py <rawdir> <out.png> <code> [<code> ...]
Draws every box of the given zone codes (outline) with its z-range.
"""
import json
import os
import sys

from PIL import Image, ImageDraw

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import FIT, to_px  # noqa: E402

raw, out = sys.argv[1], sys.argv[2]
codes = set(sys.argv[3:])
Image.MAX_IMAGE_PIXELS = None
im = Image.open(os.path.join(raw, "atlas_z4.png")).convert("RGB")
d = ImageDraw.Draw(im)
zones = json.load(open(os.path.join(raw, "zones.json")))
cols = [(255, 0, 0), (0, 0, 255), (0, 160, 0), (200, 0, 200), (255, 120, 0), (0, 160, 160)]
k = 0
bb = [1e9, 1e9, -1e9, -1e9]
for z in zones:
    if z["Name"] not in codes:
        continue
    c = cols[k % len(cols)]
    k += 1
    for b in z["Bounds"]:
        x0, y0 = b["Minimum"]["X"], b["Minimum"]["Y"]
        x1, y1 = b["Maximum"]["X"], b["Maximum"]["Y"]
        c0, r1 = to_px(x0, y0, 4, *FIT)
        c1, r0 = to_px(x1, y1, 4, *FIT)
        d.rectangle([float(c0), float(r0), float(c1), float(r1)], outline=c, width=2)
        d.text((float(c0) + 3, float(r0) + 3), "%s z%.0f..%.0f" % (z["Name"], b["Minimum"]["Z"], b["Maximum"]["Z"]), fill=c)
        bb = [min(bb[0], c0), min(bb[1], r0), max(bb[2], c1), max(bb[3], r1)]
pad = 60
im = im.crop((int(bb[0]) - pad, int(bb[1]) - pad, int(bb[2]) + pad, int(bb[3]) + pad))
im.save(out)
print(out, im.size)
