"""Exploration render of the raw GoTRelease layers (degree units).

Draws continents, islands, landscape polygons (with ids), label-region
polygons (outlined, with names) and major locations, cropped to a bbox.

Usage: python3 -I render_raw.py <GoTRelease dir> <out.png> minx miny maxx maxy [px_per_unit]
"""
import json
import os
import sys

from PIL import Image, ImageDraw

src, out = sys.argv[1], sys.argv[2]
minx, miny, maxx, maxy = map(float, sys.argv[3:7])
ppu = float(sys.argv[7]) if len(sys.argv) > 7 else 20.0
W, H = int((maxx - minx) * ppu), int((maxy - miny) * ppu)
img = Image.new("RGB", (W, H), (200, 220, 240))
d = ImageDraw.Draw(img)


def load(n):
    with open(os.path.join(src, n)) as f:
        return json.load(f)["features"]


def px(c):
    return ((c[0] - minx) * ppu, (maxy - c[1]) * ppu)


def polys(g):
    return [g["coordinates"]] if g["type"] == "Polygon" else g["coordinates"]


def fill(g, color, outline=None):
    for p in polys(g):
        d.polygon([px(c) for c in p[0]], fill=color, outline=outline)
        for h in p[1:]:
            d.polygon([px(c) for c in h], fill=(200, 220, 240))


def centroid(ring):
    xs = [c[0] for c in ring]
    ys = [c[1] for c in ring]
    return (sum(xs) / len(xs), sum(ys) / len(ys))


for f in load("got_continents.geojson"):
    fill(f["geometry"], (235, 228, 210), (90, 90, 90))
for f in load("got_islands.geojson"):
    fill(f["geometry"], (225, 215, 195), (90, 90, 90))
    p = polys(f["geometry"])[0][0]
    d.text(px(centroid(p)), "i%s %s" % (f["properties"]["id"], f["properties"]["name"] or ""), fill=(60, 60, 60))
for f in load("got_lakes.geojson"):
    fill(f["geometry"], (150, 190, 230))
colors = {"forest": (150, 200, 140), "mountain": (190, 160, 130)}
for f in load("got_landscape.geojson"):
    pr = f["properties"]
    fill(f["geometry"], colors.get(pr["type"], (220, 200, 120)))
    p = polys(f["geometry"])[0][0]
    d.text(px(centroid(p)), "L%s %s" % (pr["id"], pr["name"] or ""), fill=(0, 80, 0))
for f in load("got_regions.geojson"):
    pr = f["properties"]
    for p in polys(f["geometry"]):
        d.line([px(c) for c in p[0]], fill=(200, 0, 0), width=1)
    d.text(px(centroid(polys(f["geometry"])[0][0])), "R%s %s" % (pr["id"], pr["name"]), fill=(200, 0, 0))
for f in load("got_wall.geojson"):
    d.line([px(c) for c in f["geometry"]["coordinates"]], fill=(0, 0, 255), width=3)
for f in load("got_locations.geojson"):
    pr = f["properties"]
    if (pr["size"] or 0) >= 4 or pr["type"] == "Ruin":
        x, y = px(f["geometry"]["coordinates"])
        d.ellipse([x - 2, y - 2, x + 2, y + 2], fill=(0, 0, 0))
        d.text((x + 3, y - 5), pr["name"] or "?", fill=(0, 0, 0))
# degree grid every 5 units
gx = int(minx // 5 * 5)
while gx <= maxx:
    d.line([px((gx, miny)), px((gx, maxy))], fill=(170, 170, 200))
    d.text(px((gx, maxy - 0.2)), str(gx), fill=(0, 0, 120))
    gx += 5
gy = int(miny // 5 * 5)
while gy <= maxy:
    d.line([px((minx, gy)), px((maxx, gy))], fill=(170, 170, 200))
    d.text(px((minx + 0.1, gy)), str(gy), fill=(0, 0, 120))
    gy += 5
img.save(out)
print(out, W, H)
