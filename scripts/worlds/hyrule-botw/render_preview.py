"""Render a world source JSON to a PNG for eyeballing (land, water, place
outlines, label dots). Usage: python3 -I render_preview.py <world.json> <out.png>"""
import json
import sys

from PIL import Image, ImageDraw

w = json.load(open(sys.argv[1]))
S = 0.1  # px per meter
xs, ys = [], []
for f in w["land"]:
    g = f["geometry"]
    for p in ([g["coordinates"]] if g["type"] == "Polygon" else g["coordinates"]):
        for x, y in p[0]:
            xs.append(x)
            ys.append(y)
x0, y1 = min(xs) - 100, max(ys) + 100
Wd = int((max(xs) - x0 + 100) * S)
Hd = int((y1 - min(ys) + 100) * S)
im = Image.new("RGB", (Wd, Hd), (20, 40, 80))
d = ImageDraw.Draw(im)


def tp(pt):
    return ((pt[0] - x0) * S, (y1 - pt[1]) * S)


def polys(g):
    return [g["coordinates"]] if g["type"] == "Polygon" else g["coordinates"]


for f in w["land"]:
    for p in polys(f["geometry"]):
        d.polygon([tp(q) for q in p[0]], fill=(200, 190, 150))
        for h in p[1:]:
            d.polygon([tp(q) for q in h], fill=(20, 40, 80))
for f in w.get("water", []):
    for p in polys(f["geometry"]):
        d.polygon([tp(q) for q in p[0]], fill=(70, 130, 200))
        for h in p[1:]:
            d.polygon([tp(q) for q in h], fill=(200, 190, 150))
colors = [(200, 0, 0), (0, 120, 0), (120, 0, 160), (200, 100, 0), (0, 0, 0)]
for i, f in enumerate(w["places"]):
    c = colors[i % len(colors)]
    for p in polys(f["geometry"]):
        for r in p:
            d.line([tp(q) for q in r], fill=c, width=1)
for f in w["labels"]:
    x, y = tp(f["geometry"]["coordinates"])
    r = 5 - f["properties"]["rank"]
    d.ellipse([x - r, y - r, x + r, y + r], fill=(0, 0, 0))
    if f["properties"]["rank"] <= 2:
        d.text((x + 4, y - 4), f["properties"]["name"], fill=(0, 0, 0))
im.save(sys.argv[2])
print(im.size)
