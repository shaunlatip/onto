"""Render a world source JSON to PNG for visual checking.

Usage: python3 -I render.py <world.json> <out.png> [maxside] [x0 y0 x1 y1 (meters)]
"""
import json
import sys

from PIL import Image, ImageDraw

w = json.load(open(sys.argv[1]))
out = sys.argv[2]
M = int(sys.argv[3]) if len(sys.argv) > 3 else 1400


def polys(g):
    return [g["coordinates"]] if g["type"] == "Polygon" else g["coordinates"]


xs, ys = [], []
for f in w["land"]:
    for p in polys(f["geometry"]):
        for x, y in p[0]:
            xs.append(x)
            ys.append(y)
if len(sys.argv) > 7:
    X0, Y0, X1, Y1 = (float(v) for v in sys.argv[4:8])
else:
    X0, X1, Y0, Y1 = min(xs), max(xs), min(ys), max(ys)
pad = 0.03 * max(X1 - X0, Y1 - Y0)
X0, X1, Y0, Y1 = X0 - pad, X1 + pad, Y0 - pad, Y1 + pad
s = M / max(X1 - X0, Y1 - Y0)
W, H = int((X1 - X0) * s), int((Y1 - Y0) * s)
im = Image.new("RGB", (W, H), (30, 60, 110))
d = ImageDraw.Draw(im)


def P(pt):
    return ((pt[0] - X0) * s, (Y1 - pt[1]) * s)


for f in w["land"]:
    for p in polys(f["geometry"]):
        d.polygon([P(q) for q in p[0]], fill=(120, 170, 110))
        for h in p[1:]:
            d.polygon([P(q) for q in h], fill=(30, 60, 110))
for f in w.get("water", []):
    for p in polys(f["geometry"]):
        d.polygon([P(q) for q in p[0]], fill=(60, 110, 190))
for f in w.get("lines", []):
    g = f["geometry"]
    lines = [g["coordinates"]] if g["type"] == "LineString" else g["coordinates"]
    for ln in lines:
        d.line([P(q) for q in ln], fill=(200, 200, 200), width=1)
for f in w["places"]:
    if f["properties"]["kind"] in ("county",):
        col = (255, 255, 0)
    elif f["properties"]["kind"] == "city":
        col = (255, 120, 0)
    else:
        col = (40, 40, 40)
    for p in polys(f["geometry"]):
        for r in p:
            d.line([P(q) for q in r], fill=col, width=1)
for f in w["labels"]:
    x, y = P(f["geometry"]["coordinates"])
    r = 4 - f["properties"]["rank"] + 1
    d.ellipse([x - r, y - r, x + r, y + r], fill=(200, 0, 0))
    if f["properties"]["rank"] <= 3 or M >= 1800:
        d.text((x + 4, y - 5), f["properties"]["name"], fill=(0, 0, 0))
im.save(out)
print(out, im.size)
