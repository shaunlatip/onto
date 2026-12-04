"""Debug render of raw ME-GIS layers with a 100 km grid, for choosing
region boundary vertices by eye. Not part of the build output.

Usage: python3 -I scripts/worlds/middle-earth/render.py x0 y0 x1 y1 px out.png [extra.geojson]
(bounds in raw km)
"""
import json
import sys

from PIL import Image, ImageDraw

WORK = "/tmp/onto-worlds/middle-earth/work"
x0, y0, x1, y1 = (float(v) * 1000 for v in sys.argv[1:5])
W = int(sys.argv[5])
OUT = sys.argv[6]
EXTRA = sys.argv[7] if len(sys.argv) > 7 else None
H = int(W * (y1 - y0) / (x1 - x0))
s = W / (x1 - x0)


def P(x, y):
    return ((x - x0) * s, (y1 - y) * s)


def load(n):
    with open(f"{WORK}/{n}.geojson") as f:
        return json.load(f)["features"]


def lines_of(g):
    t = g["type"]
    if t == "LineString":
        return [g["coordinates"]]
    if t == "MultiLineString":
        return g["coordinates"]
    if t == "Polygon":
        return g["coordinates"]
    if t == "MultiPolygon":
        return [r for p in g["coordinates"] for r in p]
    return []


img = Image.new("RGB", (W, H), (200, 220, 240))
d = ImageDraw.Draw(img)
land = json.load(open(f"{WORK}/land.json"))["polygons"]
for p in land:
    d.polygon([P(x, y) for x, y in p[0]], fill=(245, 240, 225))
    for h in p[1:]:
        d.polygon([P(x, y) for x, y in h], fill=(200, 220, 240))
for f in load("Forests"):
    for r in lines_of(f["geometry"])[:1]:
        d.polygon([P(x, y) for x, y in r], fill=(190, 220, 180))
for f in load("Contours_18"):
    try:
        e = float(str(f["properties"]["Elevation"]).replace(" m", ""))
    except (TypeError, ValueError):
        continue
    if e < 6000:
        continue
    col = (200, 160, 120) if e < 6700 else (150, 100, 70) if e < 7900 else (90, 50, 30)
    for r in lines_of(f["geometry"]):
        d.line([P(x, y) for x, y in r], fill=col, width=1)
for f in load("Rivers"):
    if f["properties"].get("TYPE") == "Stream" and not f["properties"].get("NAME"):
        continue
    for r in lines_of(f["geometry"]):
        d.line([P(x, y) for x, y in r], fill=(60, 110, 200), width=1)
for f in load("Lakes"):
    for r in lines_of(f["geometry"])[:1]:
        d.polygon([P(x, y) for x, y in r], fill=(120, 170, 230))
for f in load("Roads"):
    for r in lines_of(f["geometry"]):
        d.line([P(x, y) for x, y in r], fill=(200, 60, 60), width=1)
if EXTRA:
    # EXTRA may be a FeatureCollection in raw meters, or the built world file
    # (scaled by 2.0): then its places are drawn, divided back to raw.
    doc = json.load(open(EXTRA))
    div = 2.0 if "places" in doc else 1.0
    feats = doc.get("features") or doc["places"]

    def unscale(c):
        return [unscale(v) for v in c] if isinstance(c[0], list) else [c[0] / div, c[1] / div]

    for f in feats:
        f = {**f, "geometry": {**f["geometry"], "coordinates": unscale(f["geometry"]["coordinates"])}}
        for r in lines_of(f["geometry"]):
            d.line([P(x, y) for x, y in r], fill=(200, 0, 200), width=3)
        nm = f["properties"].get("name")
        if nm and f["geometry"]["type"] in ("Polygon", "MultiPolygon"):
            r = lines_of(f["geometry"])[0]
            cx = sum(p[0] for p in r) / len(r)
            cy = sum(p[1] for p in r) / len(r)
            d.text(P(cx, cy), nm, fill=(150, 0, 150))
# grid every 50 km, labelled every 100 km
g = 50_000
k = int(x0 // g) * g
while k <= x1:
    d.line([P(k, y0), P(k, y1)], fill=(150, 150, 150) if k % 100_000 else (60, 60, 60), width=1)
    if k % 100_000 == 0:
        d.text((P(k, y1)[0] + 2, 2), str(int(k / 1000)), fill=(0, 0, 0))
    k += g
k = int(y0 // g) * g
while k <= y1:
    d.line([P(x0, k), P(x1, k)], fill=(150, 150, 150) if k % 100_000 else (60, 60, 60), width=1)
    if k % 100_000 == 0:
        d.text((2, P(x0, k)[1] + 2), str(int(k / 1000)), fill=(0, 0, 0))
    k += g
names = {}
for layer in ("Combined_Placenames",):
    for f in load(layer):
        p = f["properties"]
        if p.get("ORIGIN") == "MERP" or not p.get("NAME"):
            continue
        if p.get("LAYER") in ("RiverNames", "VillageNames", "RoadNames", "BeaconNames"):
            continue
        x, y = f["geometry"]["coordinates"]
        if x0 <= x <= x1 and y0 <= y <= y1:
            px, py = P(x, y)
            d.ellipse([px - 2, py - 2, px + 2, py + 2], fill=(0, 0, 0))
            d.text((px + 3, py - 5), p["NAME"], fill=(0, 0, 0))
img.save(OUT)
print(OUT, W, H)
