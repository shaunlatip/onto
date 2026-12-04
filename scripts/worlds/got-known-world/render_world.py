"""QA render of a world source file (planar meters, y north).

Draws land, water, lines, place outlines (approx places dashed-ish in red,
others in dark blue) and labels with names, optionally cropped to a bbox in
km and filtered to label ranks <= max_rank.

Usage: python3 -I render_world.py <world.json> <out.png> [minx_km miny_km maxx_km maxy_km] [px_per_km] [max_rank]
"""
import json
import sys

from PIL import Image, ImageDraw

world = json.load(open(sys.argv[1]))
out = sys.argv[2]


def polys(g):
    return [g["coordinates"]] if g["type"] == "Polygon" else g["coordinates"]


xs, ys = [], []
for f in world["land"]:
    for p in polys(f["geometry"]):
        for x, y in p[0]:
            xs.append(x / 1000)
            ys.append(y / 1000)
if len(sys.argv) >= 7:
    minx, miny, maxx, maxy = map(float, sys.argv[3:7])
else:
    minx, miny, maxx, maxy = min(xs), min(ys), max(xs), max(ys)
ppk = float(sys.argv[7]) if len(sys.argv) > 7 else 1600.0 / (maxx - minx)
max_rank = int(sys.argv[8]) if len(sys.argv) > 8 else 4
W, H = int((maxx - minx) * ppk) + 1, int((maxy - miny) * ppk) + 1
img = Image.new("RGB", (W, H), (190, 212, 235))
d = ImageDraw.Draw(img)


def px(c):
    return ((c[0] / 1000 - minx) * ppk, (maxy - c[1] / 1000) * ppk)


for f in world["land"]:
    for p in polys(f["geometry"]):
        d.polygon([px(c) for c in p[0]], fill=(238, 232, 214), outline=(110, 110, 110))
for f in world.get("water", []):
    for p in polys(f["geometry"]):
        d.polygon([px(c) for c in p[0]], fill=(150, 190, 230))
colors = {"river": (90, 140, 210), "road": (170, 120, 80), "wall": (0, 0, 255)}
for f in world.get("lines", []):
    g = f["geometry"]
    ls = [g["coordinates"]] if g["type"] == "LineString" else g["coordinates"]
    for l in ls:
        d.line([px(c) for c in l], fill=colors.get(f["properties"]["kind"], (0, 0, 0)), width=3 if f["properties"]["kind"] == "wall" else 1)
for f in world["places"]:
    pr = f["properties"]
    col = (200, 30, 30) if pr.get("approx") else (30, 30, 140)
    for p in polys(f["geometry"]):
        for r in p:
            d.line([px(c) for c in r], fill=col, width=1)
for f in world["labels"]:
    pr = f["properties"]
    if pr["rank"] > max_rank:
        continue
    x, y = px(f["geometry"]["coordinates"])
    col = {"water": (0, 60, 160), "region": (150, 0, 0), "mountain": (110, 60, 0)}.get(pr["kind"], (0, 0, 0))
    d.ellipse([x - 2, y - 2, x + 2, y + 2], fill=col)
    d.text((x + 3, y - 5), "%s%s" % (pr["name"], "" if pr["rank"] > 1 else " *"), fill=col)
img.save(out)
print(out, W, H)
