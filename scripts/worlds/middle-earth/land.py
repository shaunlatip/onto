"""Step 2: build land polygons from ME-GIS Coastline2 lines (raw meters).

The coastline layer is a set of LineStrings with small gaps and frame-edge
closures, so it is polygonized on a raster: draw the lines at RES m/px,
close gaps with a 1 px dilation, flood the sea from a point in Belegaer,
cut large lakes out as holes, then trace the land boundary and simplify.

Output: <work>/land.json  {"polygons": [[outer, hole, ...], ...]} in raw
meters (y north), plus <work>/land_mask.png for eyeballing.

Usage: python3 -I scripts/worlds/middle-earth/land.py [workDir]
"""
import json
import sys

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage
from skimage import measure

WORK = sys.argv[1] if len(sys.argv) > 1 else "/tmp/onto-worlds/middle-earth/work"
RES = 250.0           # raw meters per pixel
SIZE = 2_000_000.0    # raw map frame is 0..2,000,000 m on both axes
N = int(SIZE / RES) + 3   # one px pad on each side + slack
SEA_SEED = (80_000.0, 1_030_000.0)   # "Belegaer" label point
SIMPLIFY = 450.0      # Douglas-Peucker tolerance, raw meters
MIN_ISLAND = 4e6      # drop islands under 4 km^2 raw (16 km^2 at 2x)
LAKE_HOLE_MIN = 150e6  # cut lakes over 150 km^2 raw as holes in land


def to_px(x, y):
    # column = x, row = flipped y; +1 for the pad
    return (x / RES + 1, (SIZE - y) / RES + 1)


def to_m(r, c):
    return ((c - 1) * RES, SIZE - (r - 1) * RES)


def load(name):
    with open(f"{WORK}/{name}.geojson") as f:
        return json.load(f)["features"]


def ring_area(pts):
    a = 0.0
    for i in range(len(pts)):
        x1, y1 = pts[i - 1]
        x2, y2 = pts[i]
        a += (x1 + x2) * (y1 - y2)
    return a / 2


def main():
    img = Image.new("L", (N, N), 0)
    d = ImageDraw.Draw(img)
    # Coastline2 has the mainland coast but no islands; the islands
    # (Tolfalas, Himling, Tol Fuin, ...) are closed sea-level contours
    # (5486.4 m = 18,000 ft datum) in Contours_18.
    sea_level = [f for f in load("Contours_18")
                 if str(f["properties"].get("Elevation") or "").replace(" m", "").strip()
                 and abs(float(str(f["properties"]["Elevation"]).replace(" m", "")) - 5486.4) < 0.01]
    print("sea-level contours:", len(sea_level))
    for f in load("Coastline2") + sea_level:
        g = f["geometry"]
        lines = [g["coordinates"]] if g["type"] == "LineString" else g["coordinates"]
        for line in lines:
            d.line([to_px(x, y) for x, y in line], fill=1, width=1)
    coast = np.array(img, dtype=bool)
    coast = ndimage.binary_dilation(coast, structure=np.ones((3, 3), bool))

    open_ = ~coast
    labels, n = ndimage.label(open_)  # 4-connectivity
    sc, sr = to_px(*SEA_SEED)
    sea_id = labels[int(sr), int(sc)]
    assert sea_id != 0, "sea seed fell on a coastline pixel"
    sea = labels == sea_id
    # Give the coastline pixels back to the sea side by one step so the
    # boundary sits on the drawn line rather than 1 px offshore.
    sea = sea | (ndimage.binary_dilation(sea) & coast & ~ndimage.binary_erosion(coast))
    land = ~sea
    land[0, :] = land[-1, :] = land[:, 0] = land[:, -1] = False

    # Lakes: cut big ones as holes.
    lake_img = Image.new("L", (N, N), 0)
    ld = ImageDraw.Draw(lake_img)
    for f in load("Lakes"):
        g = f["geometry"]
        polys = [g["coordinates"]] if g["type"] == "Polygon" else g["coordinates"]
        for p in polys:
            if abs(ring_area(p[0])) < LAKE_HOLE_MIN:
                continue
            ld.polygon([to_px(x, y) for x, y in p[0]], fill=1)
            for h in p[1:]:
                ld.polygon([to_px(x, y) for x, y in h], fill=0)
    lakes = np.array(lake_img, dtype=bool)
    land &= ~lakes

    Image.fromarray((land * 255).astype(np.uint8)).resize((2000, 2000)).save(f"{WORK}/land_mask.png")

    comp, ncomp = ndimage.label(land)
    print("land components:", ncomp, "sea px", int(sea.sum()), "land km2 raw", land.sum() * RES * RES / 1e6)
    polygons = []
    slices = ndimage.find_objects(comp)
    for i, sl in enumerate(slices, start=1):
        if sl is None:
            continue
        r0, c0 = sl[0].start - 1, sl[1].start - 1
        sub = np.pad(comp[sl] == i, 1)
        if sub.sum() * RES * RES < MIN_ISLAND:
            continue
        contours = measure.find_contours(sub.astype(float), 0.5)
        rings = []
        for c in contours:
            c = measure.approximate_polygon(c, tolerance=SIMPLIFY / RES)
            if len(c) < 4:
                continue
            pts = [to_m(r + r0, cc + c0) for r, cc in c]
            if pts[0] != pts[-1]:
                pts.append(pts[0])
            rings.append(pts)
        if not rings:
            continue
        rings.sort(key=lambda r: -abs(ring_area(r)))
        outer = rings[0]
        if ring_area(outer) < 0:
            outer = outer[::-1]
        holes = []
        for h in rings[1:]:
            if abs(ring_area(h)) < MIN_ISLAND:
                continue
            if ring_area(h) > 0:
                h = h[::-1]
            holes.append(h)
        polygons.append([outer] + holes)
    polygons.sort(key=lambda p: -abs(ring_area(p[0])))
    verts = sum(len(r) for p in polygons for r in p)
    print("polygons:", len(polygons), "vertices:", verts,
          "largest:", len(polygons[0][0]), "verts,", abs(ring_area(polygons[0][0])) / 1e6, "km2 raw")
    with open(f"{WORK}/land.json", "w") as f:
        json.dump({"polygons": polygons}, f)


main()
