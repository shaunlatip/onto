"""Debug: draw info.zon boxes and markers over the in-game map.

Usage: python3 -I overlay.py <rawdir> <out.png> <x0> <y0> <x1> <y1> [sx ox sy oy]
(crop in image pixels)
"""
import os
import sys

from PIL import Image, ImageDraw

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import PUBLISHED, load_markers, load_zones, to_px  # noqa: E402

raw, out = sys.argv[1], sys.argv[2]
X0, Y0, X1, Y1 = (int(v) for v in sys.argv[3:7])
p = tuple(float(v) for v in sys.argv[7:11]) if len(sys.argv) > 10 else PUBLISHED
im = Image.open(os.path.join(raw, "full_map.jpg")).convert("RGB")
d = ImageDraw.Draw(im)
for name, text, x1, y1, z1, x2, y2, z2 in load_zones(os.path.join(raw, "info.zon.txt")):
    if text in ("BOTU",):
        continue
    c0, r0 = to_px(min(x1, x2), max(y1, y2), p)
    c1, r1 = to_px(max(x1, x2), min(y1, y2), p)
    col = (255, 80, 80) if text.startswith("BR") or text in ("HIBRG", "NOWOB", "LEAPE") else (255, 255, 0)
    d.rectangle([float(c0), float(r0), float(c1), float(r1)], outline=col, width=1)
    d.text((float(c0) + 2, float(r0) + 2), text, fill=col)
for f, col in (("pigeons", (0, 255, 0)), ("under_bridges", (255, 0, 255)), ("seagulls_tlad", (0, 200, 255))):
    pts = load_markers(os.path.join(raw, "marker", f + ".js"))
    px, py = to_px(pts[:, 0], pts[:, 1], p)
    for a, b in zip(px, py):
        d.ellipse([a - 3, b - 3, a + 3, b + 3], outline=col, width=2)
im.crop((X0, Y0, X1, Y1)).save(out)
print(out)
