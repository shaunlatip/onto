# Render a world source JSON (land, water, places, labels) to a PNG for visual checking.
# Usage: python3 -I render.py <world.json> <out.png> [width] [place-kind filter, e.g. region]
import json
import sys
import colorsys
from PIL import Image, ImageDraw

w = json.load(open(sys.argv[1]))
out = sys.argv[2]
W = int(sys.argv[3]) if len(sys.argv) > 3 else 1400
kind = sys.argv[4] if len(sys.argv) > 4 else None


def polys(g):
    return [g["coordinates"]] if g["type"] == "Polygon" else g["coordinates"]


xs, ys = [], []
for f in w["land"]:
    for p in polys(f["geometry"]):
        for x, y in p[0]:
            xs.append(x)
            ys.append(y)
x0, x1, y0, y1 = min(xs), max(xs), min(ys), max(ys)
s = (W - 40) / (x1 - x0)
H = int((y1 - y0) * s) + 40


def T(pt):
    return (20 + (pt[0] - x0) * s, 20 + (y1 - pt[1]) * s)


im = Image.new("RGB", (W, H), (25, 25, 30))
d = ImageDraw.Draw(im, "RGBA")
for f in w["land"]:
    for p in polys(f["geometry"]):
        d.polygon([T(q) for q in p[0]], fill=(200, 185, 150))
        for h in p[1:]:
            d.polygon([T(q) for q in h], fill=(25, 25, 30))
for f in w.get("water", []):
    for p in polys(f["geometry"]):
        d.polygon([T(q) for q in p[0]], fill=(70, 110, 170))
i = 0
for f in w["places"]:
    if kind and f["properties"]["kind"] != kind:
        continue
    if not kind and f["properties"]["kind"] == "region" and "parent" not in f["properties"]:
        continue
    r, g, b = colorsys.hsv_to_rgb((i * 0.381966) % 1, 0.75, 1)
    i += 1
    for p in polys(f["geometry"]):
        d.polygon([T(q) for q in p[0]], fill=(int(r * 255), int(g * 255), int(b * 255), 90),
                  outline=(0, 0, 0, 200))
for f in w["labels"]:
    x, y = T(f["geometry"]["coordinates"])
    rk = f["properties"]["rank"]
    d.ellipse((x - 2, y - 2, x + 2, y + 2), fill=(0, 0, 0))
    if rk <= 3:
        d.text((x + 3, y - 5), f["properties"]["name"], fill=(0, 0, 0) if rk > 1 else (120, 0, 0))
im.save(out)
print(im.size)
