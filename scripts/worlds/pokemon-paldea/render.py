"""Render a world source JSON to a PNG for eyeballing against the source map.

Usage: python3 -I render.py <world.json> <out.png> [size_px]
"""
import json
import sys
import zlib

from PIL import Image, ImageDraw

w = json.load(open(sys.argv[1]))
out = sys.argv[2]
S = int(sys.argv[3]) if len(sys.argv) > 3 else 1400


def polys(g):
    return [g["coordinates"]] if g["type"] == "Polygon" else g["coordinates"]


xs, ys = [], []
for f in w["land"]:
    for p in polys(f["geometry"]):
        for x, y in p[0]:
            xs.append(x)
            ys.append(y)
x0, x1, y0, y1 = min(xs), max(xs), min(ys), max(ys)
pad = 0.03 * max(x1 - x0, y1 - y0)
x0 -= pad; y0 -= pad; x1 += pad; y1 += pad
k = S / max(x1 - x0, y1 - y0)
im = Image.new("RGB", (int((x1 - x0) * k), int((y1 - y0) * k)), (70, 120, 150))
d = ImageDraw.Draw(im, "RGBA")


def tr(ring):
    return [((x - x0) * k, (y1 - y) * k) for x, y in ring]


for f in w["land"]:
    for p in polys(f["geometry"]):
        d.polygon(tr(p[0]), fill=(205, 200, 170))
        for h in p[1:]:
            d.polygon(tr(h), fill=(70, 120, 150))
for f in w.get("water", []):
    for p in polys(f["geometry"]):
        d.polygon(tr(p[0]), outline=(20, 60, 200))
leaf = [f for f in w["places"] if f["properties"]["kind"] != "region" or "parent" in f["properties"]]
for f in w["places"]:
    h = zlib.crc32(f["properties"]["name"].encode())
    col = (h & 255, (h >> 8) & 255, (h >> 16) & 255)
    big = f["properties"]["kind"] == "region" and "parent" not in f["properties"] and f["properties"]["name"].endswith("Province")
    for p in polys(f["geometry"]):
        for r in p:
            if big:
                d.line(tr(r), fill=(0, 0, 0, 255), width=3)
            else:
                d.polygon(tr(r), fill=col + (60,), outline=col + (255,))
for f in w["labels"]:
    x, y = f["geometry"]["coordinates"]
    X, Y = (x - x0) * k, (y1 - y) * k
    r = 5 - f["properties"]["rank"]
    d.ellipse([X - r, Y - r, X + r, Y + r], fill=(200, 0, 0))
    d.text((X + 4, Y - 6), f["properties"]["name"], fill=(0, 0, 0))
im.save(out)
print(out, im.size)
