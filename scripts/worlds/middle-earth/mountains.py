"""Step 3: mountain-range polygons from the ME-DEM contour lines.

A range is the area enclosed by one contour level (LEVEL, default 7010.4 m
on the 5486.4 m sea-level datum, i.e. 5,000 ft above sea level; lower levels
merge the ranges with the Mordor and Rhovanion plateaus). Contour lines
at that level are drawn as barriers on a raster; every enclosed pocket that
also contains a higher contour is high ground. Pockets are then assigned to a
named range by the nearest seed point and traced to polygons.

Output: <work>/mountains.json {name: [[outer, holes...], ...]} raw meters.
Usage: python3 -I scripts/worlds/middle-earth/mountains.py [level]
"""
import json
import sys

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage
from skimage import measure

WORK = "/tmp/onto-worlds/middle-earth/work"
LEVEL = float(sys.argv[1]) if len(sys.argv) > 1 else 7010.4
RES = 500.0
SIZE = 2_000_000.0
N = int(SIZE / RES) + 3
SIMPLIFY = 1500.0
MIN_AREA = 150e6  # raw m^2 per pocket

# Seed points (raw km) along each range; a pocket joins the range of the
# nearest seed if that seed is within MAX_SEED_KM of the pocket.
RANGES = {
    "Misty Mountains": [(890, 1255), (930, 1150), (940, 1080), (900, 1000), (870, 935), (830, 870), (810, 830)],
    "White Mountains": [(810, 720), (840, 700), (880, 680), (930, 670), (980, 670), (1030, 660), (1070, 640), (750, 680)],
    "Blue Mountains": [(330, 1380), (300, 1300), (290, 1230), (280, 1150), (290, 1080), (300, 1000), (330, 990), (360, 980)],
    "Grey Mountains": [(970, 1270), (1050, 1280), (1100, 1280), (1150, 1280), (1220, 1275), (1260, 1285)],
    "Ash Mountains": [(1200, 725), (1250, 718), (1320, 712), (1400, 720), (1460, 730)],
    "Mountains of Shadow": [(1170, 695), (1180, 650), (1190, 600), (1210, 560), (1260, 550), (1330, 560), (1400, 570), (1480, 600)],
    "Iron Hills": [(1340, 1190), (1380, 1195), (1420, 1195)],
}
MAX_SEED_KM = 45.0


def to_px(x, y):
    return (x / RES + 1, (SIZE - y) / RES + 1)


def to_m(r, c):
    return ((c - 1) * RES, SIZE - (r - 1) * RES)


def elev(f):
    try:
        return float(str(f["properties"]["Elevation"]).replace(" m", ""))
    except (TypeError, ValueError, KeyError):
        return None


def ring_area(pts):
    a = 0.0
    for i in range(len(pts)):
        x1, y1 = pts[i - 1]
        x2, y2 = pts[i]
        a += (x1 + x2) * (y1 - y2)
    return a / 2


feats = json.load(open(f"{WORK}/Contours_18.geojson"))["features"]
bar = Image.new("L", (N, N), 0)
hi = Image.new("L", (N, N), 0)
db, dh = ImageDraw.Draw(bar), ImageDraw.Draw(hi)
for f in feats:
    e = elev(f)
    if e is None:
        continue
    pts = [to_px(x, y) for x, y in f["geometry"]["coordinates"]]
    if abs(e - LEVEL) < 1:
        db.line(pts, fill=1, width=1)
    elif e > LEVEL + 1:
        dh.line(pts, fill=1, width=1)
barrier = ndimage.binary_dilation(np.array(bar, bool))
higher = np.array(hi, bool)
lab, n = ndimage.label(~barrier)
sizes = np.bincount(lab.ravel())
bg = sizes[1:].argmax() + 1
has_hi = np.zeros(n + 1, bool)
has_hi[np.unique(lab[higher & (lab > 0)])] = True
pocket = (lab > 0) & (lab != bg) & has_hi[lab]
# Close the 1-2 px barrier seam back into the pockets.
mass = ndimage.binary_closing(pocket | (barrier & ndimage.binary_dilation(pocket, iterations=2)), iterations=2)
Image.fromarray((mass * 255).astype(np.uint8)).resize((1000, 1000)).save(f"{WORK}/mountain_mask.png")

comp, nc = ndimage.label(mass)
seeds = [(name, x * 1000, y * 1000) for name, pts in RANGES.items() for x, y in pts]
out = {k: [] for k in RANGES}
for i, sl in enumerate(ndimage.find_objects(comp), start=1):
    m = comp[sl] == i
    if m.sum() * RES * RES < MIN_AREA:
        continue
    rr, cc = np.nonzero(m)
    # nearest seed to any pixel of the pocket
    px = np.stack([(cc + sl[1].start - 1) * RES, SIZE - (rr + sl[0].start - 1) * RES], 1)
    best = None
    for name, sx, sy in seeds:
        dmin = np.min(np.hypot(px[:, 0] - sx, px[:, 1] - sy))
        if best is None or dmin < best[1]:
            best = (name, dmin)
    if best[1] > MAX_SEED_KM * 1000:
        continue
    sub = np.pad(m, 1)
    rings = []
    for c in measure.find_contours(sub.astype(float), 0.5):
        c = measure.approximate_polygon(c, tolerance=SIMPLIFY / RES)
        if len(c) < 4:
            continue
        pts = [to_m(r + sl[0].start - 1, q + sl[1].start - 1) for r, q in c]
        if pts[0] != pts[-1]:
            pts.append(pts[0])
        rings.append(pts)
    rings.sort(key=lambda r: -abs(ring_area(r)))
    outer = rings[0] if ring_area(rings[0]) > 0 else rings[0][::-1]
    holes = [h if ring_area(h) < 0 else h[::-1] for h in rings[1:] if abs(ring_area(h)) > MIN_AREA]
    out[best[0]].append([outer] + holes)
for k, v in out.items():
    a = sum(abs(ring_area(p[0])) - sum(abs(ring_area(h)) for h in p[1:]) for p in v)
    print(f"{k}: {len(v)} parts, {a / 1e6:.0f} km2 raw")
json.dump(out, open(f"{WORK}/mountains.json", "w"))
