"""Approximate Essos regions that the GoTRelease data has no polygons for.

Each region is (land mask) AND (a clip shape), minus earlier regions where
listed. Clip shapes are either hand-drawn boxes in source map units (the
GoTRelease degree grid) or a GoTRelease label-region polygon. The result is
traced at RES map units, simplified, and written as GeoJSON in source map
units. build.mjs scales it to meters with everything else.

All of these are reconstructions (approx: true in the output):
- Valyria: Essos land and islands south of the Demon Road cities
  (Mantarys, Tolos) and west of the Gulf of Grief.
- Slaver's Bay: the Ghiscari coast of Meereen, Yunkai and Astapor, between
  the bay and the mountains to the east.
- Lhazar: south of the Dothraki Sea, east of those mountains, north of the
  Red Waste.
- The Red Waste: the GoTRelease "The Red Waste" label polygon cut to land.
- The Disputed Lands: the GoTRelease label polygon cut to land.

Usage: python3 -I essos_regions.py <GoTRelease dir> <out.geojson>
"""
import json
import os
import sys

import numpy as np
from skimage.draw import polygon as fill_poly
from skimage.measure import approximate_polygon, find_contours

src, out = sys.argv[1], sys.argv[2]
RES = 0.02  # map units per pixel (about 2.2 km at the final scale)
MINX, MINY, MAXX, MAXY = 26.0, -40.0, 93.0, 22.0
W = int(round((MAXX - MINX) / RES))
H = int(round((MAXY - MINY) / RES))


def load(n):
    with open(os.path.join(src, n)) as f:
        return json.load(f)["features"]


def polys(g):
    return [g["coordinates"]] if g["type"] == "Polygon" else g["coordinates"]


def raster(rings_or_geoms):
    m = np.zeros((H, W), dtype=bool)
    for g in rings_or_geoms:
        for p in polys(g):
            for k, ring in enumerate(p):
                xs = np.array([c[0] for c in ring])
                ys = np.array([c[1] for c in ring])
                rr, cc = fill_poly((MAXY - ys) / RES, (xs - MINX) / RES, (H, W))
                m[rr, cc] = k == 0  # outer ring fills, holes clear
    return m


def box(x0, y0, x1, y1):
    return {"type": "Polygon", "coordinates": [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]]}


def shape(coords):
    return {"type": "Polygon", "coordinates": [coords + [coords[0]]]}


continents = {f["properties"]["name"]: f["geometry"] for f in load("got_continents.geojson")}
islands = [f["geometry"] for f in load("got_islands.geojson")]
regions = {f["properties"]["name"]: f["geometry"] for f in load("got_regions.geojson")}
landscape = {f["properties"]["name"]: f["geometry"] for f in load("got_landscape.geojson") if f["properties"]["name"]}

essos = raster([continents["Essos"]])
essos_and_isles = essos | raster(islands)
dothraki = raster([landscape["The Dothraki Sea"]])

red_waste = essos & raster([regions["The Red Waste"]])
slavers_bay = essos & raster([shape([[62.5, -8.8], [68.6, -8.8], [68.6, -16.8], [62.5, -16.8]])])
defs = [
    ("Valyria", essos_and_isles & raster([box(50.0, -30.0, 62.5, -11.8)]),
     {"aliases": ["Valyrian Peninsula", "Valyrian Freehold", "Old Valyria"]}),
    ("Slaver's Bay", slavers_bay,
     {"aliases": ["Bay of Dragons", "Ghiscari coast", "Meereen", "Yunkai", "Astapor"]}),
    ("Lhazar", essos & raster([shape([[68.0, -5.0], [78.5, -5.0], [78.5, -9.5], [70.5, -12.5], [68.0, -11.0]])])
     & ~dothraki & ~red_waste & ~slavers_bay,
     {"aliases": ["Lhazareen", "Lamb Men"]}),
    ("The Red Waste", red_waste, {"aliases": ["Red Waste"]}),
    ("The Disputed Lands", essos & raster([regions["The Disputed Lands"]]), {"aliases": ["Disputed Lands"]}),
]


def trace(mask):
    """Outer rings of a mask as map-unit coordinates (holes dropped)."""
    padded = np.pad(mask.astype(float), 1)
    rings = []
    for c in find_contours(padded, 0.5):
        c = approximate_polygon(c, tolerance=0.6)
        if len(c) < 4:
            continue
        ring = [[round(MINX + (col - 1) * RES, 4), round(MAXY - (row - 1) * RES, 4)] for row, col in c]
        if ring[0] != ring[-1]:
            ring.append(ring[0])
        a = 0.0
        for i in range(len(ring) - 1):
            a += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1]
        if abs(a / 2.0) < 0.01:  # drop specks under ~120 km2
            continue
        if a < 0:
            ring.reverse()  # outer rings counter-clockwise
        rings.append(ring)
    # A ring inside another ring is a hole in the mask; drop it.
    return [r for r in rings if not any(o is not r and inside(r[0], o) for o in rings)]


def inside(pt, ring):
    x, y = pt
    hit = False
    j = len(ring) - 1
    for i in range(len(ring)):
        xi, yi = ring[i]
        xj, yj = ring[j]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            hit = not hit
        j = i
    return hit


features = []
for name, mask, extra in defs:
    rings = trace(mask)
    px = int(mask.sum())
    print("%-20s %7d px  %d ring(s)" % (name, px, len(rings)))
    props = {"name": name}
    props.update(extra)
    features.append({
        "type": "Feature",
        "properties": props,
        "geometry": {"type": "MultiPolygon", "coordinates": [[r] for r in rings]},
    })

with open(out, "w") as f:
    json.dump({"type": "FeatureCollection", "features": features}, f)
print("wrote", out)
