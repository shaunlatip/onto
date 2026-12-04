"""Build data/worlds-src/gtavc-vice-city.json.

Inputs (in /tmp/onto-worlds/gtavc-vice-city/):
  base.png   plain GTA Wiki full map, made by compose.py from three
             <District>-GTAVC-MapFull.jpg files (3660 px square)
  raw/saxvcxlc/SAxVCxLC_source/base/data/info.zon   Vice City's info zones as
             shipped (translated by +8250, -8250) in the SAxVCxLC mod

Usage: python3 -I build.py <work dir> <out json> [debug png]
Metadata (scale, checks, sources) comes from meta.json next to this script.

Georeferencing: fit.py places the image frame by matching ~3,950 object
positions from Vice City's IPL map files to the drawn land (mean miss 0.6 px):
x -2222..1381, y -1911..1697 game units, about 0.985 m per pixel, x and y
scales within 0.15% of each other. Game units are meters.
"""
import json
import os
import sys

import numpy as np
from PIL import Image
from scipy import ndimage as ndi
from skimage import measure, morphology
from skimage.segmentation import watershed

WORK, OUT = sys.argv[1], sys.argv[2]
DEBUG = sys.argv[3] if len(sys.argv) > 3 else None
META = os.path.join(os.path.dirname(os.path.abspath(__file__)), "meta.json")

X0, X1, Y0, Y1 = -2222.0, 1381.0, -1911.0, 1697.0  # from fit.py
ZONE_DX, ZONE_DY = -8250.0, 8250.0  # undo the SAxVCxLC translation
TOL = 0.8  # Douglas-Peucker tolerance, pixels

img = Image.open(f"{WORK}/base.png").convert("RGB")
im = np.asarray(img).astype(np.int16)
N = im.shape[0]
PXX = (X1 - X0) / N
PXY = (Y1 - Y0) / N


def to_xy(r, c):
    return (X0 + (c + 0.5) * PXX, Y1 - (r + 0.5) * PXY)


# ---------- land mask ----------
R, G, B = im[..., 0], im[..., 1], im[..., 2]
water = (np.abs(R - 152) + np.abs(G - 202) + np.abs(B - 255)) < 60
water = ndi.median_filter(water.astype(np.uint8), size=5).astype(bool)
# The drop shadow along the coast is dark pixels next to water: not ground.
dark = np.max(im, axis=2) < 110
near_water = morphology.binary_dilation(water, morphology.disk(13))
land = ~water & ~(dark & near_water)
# Bridges and piers: parts of the mask narrower than ~50 m that are drawn in
# neutral greys/black (roads, decks). Thin green or sand strips stay.
thin = land & ~morphology.binary_opening(land, morphology.disk(26))
neutral = (np.max(im, axis=2) - np.min(im, axis=2)) < 30
deck = morphology.binary_dilation(thin & neutral, morphology.disk(3)) & thin
land = land & ~deck
# Short bridges are not caught above because the opening disk spans the gap.
# A neutral (road/deck) pixel with water within 70 px on both opposite sides,
# horizontally or vertically, is a bridge.
SPAN = 70
wl = np.zeros_like(water); wr = np.zeros_like(water)
wu = np.zeros_like(water); wd = np.zeros_like(water)
for k in range(1, SPAN + 1):
    wl[:, k:] |= water[:, :-k]
    wr[:, :-k] |= water[:, k:]
    wu[k:, :] |= water[:-k, :]
    wd[:-k, :] |= water[k:, :]
# Roads are pure black with light-grey edge stripes; rocky islets are grey
# with no black, so require black within 10 px.
near_black = morphology.binary_dilation(np.max(im, axis=2) < 25, morphology.disk(10))
span_deck = neutral & near_black & ((wl & wr) | (wu & wd))
land = land & ~morphology.binary_dilation(span_deck, morphology.disk(2))
land = morphology.binary_opening(land, morphology.disk(3))
land = morphology.remove_small_objects(land, 2000)  # < ~0.0025 km2
land = morphology.remove_small_holes(land, 8000)


def ring_xy(contour, off):
    pts = []
    for r, c in contour:
        x, y = to_xy(r - off[0], c - off[1])
        pts.append([int(round(x)), int(round(y))])
    out = [pts[0]]
    for p in pts[1:]:
        if p != out[-1]:
            out.append(p)
    if out[0] != out[-1]:
        out.append(out[0])
    return out


def ring_area(r):
    a = 0.0
    for i in range(len(r) - 1):
        a += r[i][0] * r[i + 1][1] - r[i + 1][0] * r[i][1]
    return a / 2


def trace(mask, tol, min_px, min_hole_px):
    pad = 2
    lab, n = ndi.label(mask)
    polys = []
    if n == 0:
        return polys
    sizes = ndi.sum(mask, lab, range(1, n + 1))
    objs = ndi.find_objects(lab)
    for i, s in enumerate(sizes, start=1):
        if s < min_px:
            continue
        sl = objs[i - 1]
        sub = lab[sl] == i
        off = (pad - sl[0].start, pad - sl[1].start)
        filled = ndi.binary_fill_holes(sub)
        cs = measure.find_contours(np.pad(filled, pad).astype(float), 0.5)
        ro = ring_xy(measure.approximate_polygon(max(cs, key=len), tol), off)
        if len(ro) < 4:
            continue
        if ring_area(ro) < 0:
            ro.reverse()
        rings = [ro]
        holes = filled & ~sub
        hl, hn = ndi.label(holes)
        hs = ndi.sum(holes, hl, range(1, hn + 1))
        for j, h in enumerate(hs, start=1):
            if h < min_hole_px:
                continue
            hc = measure.find_contours(np.pad(hl == j, pad).astype(float), 0.5)
            rh = ring_xy(measure.approximate_polygon(max(hc, key=len), tol), off)
            if len(rh) < 4:
                continue
            if ring_area(rh) > 0:
                rh.reverse()
            rings.append(rh)
        polys.append(rings)
    return polys


def geom(polys):
    if len(polys) == 1:
        return {"type": "Polygon", "coordinates": polys[0]}
    return {"type": "MultiPolygon", "coordinates": polys}


# ---------- zones ----------
zon = open(f"{WORK}/raw/saxvcxlc/SAxVCxLC_source/base/data/info.zon").read()
vc = zon[zon.index("#VC"):zon.index("#SA")]
boxes = {}  # GXT key -> boxes
sub = {}  # internal zone name -> boxes
for line in vc.splitlines():
    f = [s.strip() for s in line.split(",")]
    if len(f) != 10 or f[0] == "WHOLEVC":
        continue
    x0, y0, x1, y1 = float(f[2]) + ZONE_DX, float(f[3]) + ZONE_DY, float(f[5]) + ZONE_DX, float(f[6]) + ZONE_DY
    boxes.setdefault(f[9].upper(), []).append((x0, y0, x1, y1))
    sub.setdefault(f[0].upper(), []).append((x0, y0, x1, y1))

xs = X0 + (np.arange(N) + 0.5) * PXX
ys = Y1 - (np.arange(N) + 0.5) * PXY


def box_mask(bs):
    m = np.zeros((N, N), bool)
    for x0, y0, x1, y1 in bs:
        m[np.ix_((ys >= y0) & (ys < y1), (xs >= x0) & (xs < x1))] = True
    return m


def deepest_rc(m):
    d = ndi.distance_transform_edt(np.pad(m, 1))[1:-1, 1:-1]
    return np.unravel_index(np.argmax(d), d.shape)


# Leaf Links is an island, but the drawn bridge ramps leave it touching Vice
# Point. Split them at the narrowest neck (watershed on the distance map,
# seeded inside each zone) and open a 2 px channel there.
lab, n = ndi.label(land)
seed_ll = deepest_rc(box_mask(boxes["GOLFC"]) & land)
seed_vp = deepest_rc(box_mask(boxes["BEACH3"]) & land)
if lab[seed_ll] == lab[seed_vp]:
    comp = lab == lab[seed_ll]
    markers = np.zeros(land.shape, np.int32)
    markers[seed_ll] = 1
    markers[seed_vp] = 2
    ws = watershed(-ndi.distance_transform_edt(comp), markers, mask=comp)
    cut = (ws == 1) & morphology.binary_dilation(ws == 2, morphology.disk(2))
    land = land & ~cut

# The two big islands and the small ones, from the coastline itself.
lab, n = ndi.label(land)
sizes = ndi.sum(land, lab, range(1, n + 1))
order = np.argsort(-sizes) + 1
comp_x = {i: ndi.center_of_mass(land, lab, i)[1] for i in order[:2]}
mainland_id, beach_id = sorted(order[:2], key=lambda i: comp_x[i])
mainland = lab == mainland_id
beach_isl = lab == beach_id
small_isl = land & ~mainland & ~beach_isl

# (name, kind, parent, aliases, GXT keys, which land)
DISTRICTS = [
    ("Downtown", "district", "Vice City Mainland", ["Downtown Vice City"], ["DTOWN", "VCSTADI"], mainland),
    ("Little Haiti", "district", "Vice City Mainland", [], ["HAITI", "JUNKY"], mainland),
    ("Little Havana", "district", "Vice City Mainland", [], ["HAVANA"], mainland),
    ("Viceport", "district", "Vice City Mainland", ["Vice Port", "Docks"], ["XDOCKS"], mainland),
    ("Escobar International Airport", "district", "Vice City Mainland", ["Escobar International", "Airport"], ["A_PORT"], mainland),
    ("Fort Baxter Air Base", "district", "Vice City Mainland", ["Fort Baxter", "Army base"], ["ARMYBAS"], mainland),
    ("Ocean Beach", "district", "Vice City Beach", [], ["BEACH1"], beach_isl),
    ("Washington Beach", "district", "Vice City Beach", [], ["BEACH2"], beach_isl),
    ("Vice Point", "district", "Vice City Beach", [], ["BEACH3"], beach_isl),
    ("Starfish Island", "island", None, ["Starfish"], ["STARI"], small_isl),
    ("Prawn Island", "island", None, ["Prawn"], ["PORNI"], small_isl),
    ("Leaf Links", "island", None, ["Leaf Links Golf Club"], ["GOLFC"], small_isl),
]

feat_places = []
pmasks = {}
for nm, kind, island, aliases in [
    ("Vice City Mainland", "island", mainland, ["Mainland"]),
    ("Vice City Beach", "island", beach_isl, ["Beach", "Miami Beach"]),
]:
    pmasks[nm] = island
    feat_places.append({"type": "Feature",
                        "properties": {"name": nm, "kind": kind, "aliases": aliases},
                        "geometry": geom(trace(island, TOL, 2000, 8000))})

for nm, kind, parent, aliases, keys, within in DISTRICTS:
    zm = box_mask([b for k in keys for b in boxes[k]])
    if kind == "island":
        # whole small islands that the zone touches
        hit = np.unique(lab[zm & within])
        m = np.isin(lab, hit[hit > 0])
    else:
        m = zm & within
    pmasks[nm] = m
    props = {"name": nm, "kind": kind}
    if parent:
        props["parent"] = parent
    if aliases:
        props["aliases"] = aliases
    polys = trace(m, TOL, max(2000, m.sum() * 0.02), 8000)
    feat_places.append({"type": "Feature", "properties": props, "geometry": geom(polys)})


def deepest(m):
    d = ndi.distance_transform_edt(np.pad(m, 1))[1:-1, 1:-1]
    r, c = np.unravel_index(np.argmax(d), d.shape)
    x, y = to_xy(r, c)
    return [int(round(x)), int(round(y))]


labels = []


def add_label(name, kind, rank, pt):
    labels.append({"type": "Feature", "properties": {"name": name, "kind": kind, "rank": rank},
                   "geometry": {"type": "Point", "coordinates": pt}})


add_label("Vice City Mainland", "region", 1, deepest(mainland))
add_label("Vice City Beach", "region", 1, deepest(beach_isl))
for nm, kind, *_ in DISTRICTS:
    add_label(nm, "region", 2, deepest(pmasks[nm]))

# Landmarks named by Vice City's own info-zone names (zone name -> place).
LANDMARKS = {
    "CARYRD": "Sunshine Autos",
    "PORNSTU": "InterGlobal Films",
    "PRINTWK": "Print Works",
    "KAUFCAB": "Kaufman Cabs",
    "ICCREAM": "Cherry Popper Ice Cream Factory",
    "BOATYRD": "Boatyard",
    "JUNKY": "Junkyard",
    "TERMINL": "Escobar International Terminal",
}
for key, nm in LANDMARKS.items():
    m = box_mask(sub[key]) & land
    if m.sum() < 50:
        print("landmark off land", key)
        continue
    add_label(nm, "landmark", 3, deepest(m))

# Landmarks that have their own IPL map section: label at the median object
# position, snapped to the nearest land pixel.
IPL_DIR = f"{WORK}/raw/saxvcxlc/SAxVCxLC_source/base/data/maps/VC"
IPL_LANDMARKS = {
    "mall": "North Point Mall",
    "hotel": "Ocean View Hotel",
    "club": "Malibu Club",
    "lawyers": "Rosenberg's office",
    "stripclb": "Pole Position Club",
    "bank": "El Banco Corrupto Grande",
    "stadint": "Hyman Memorial Stadium",
    "mansion": "Vercetti Estate",
}
_, (near_r, near_c) = ndi.distance_transform_edt(~land, return_indices=True)
for sec, nm in IPL_LANDMARKS.items():
    pts = []
    inst = False
    for line in open(f"{IPL_DIR}/{sec}/{sec}.IPL", errors="ignore"):
        s = line.strip()
        if s in ("inst", "end", "cull", "zone", "pick", "path", "occl"):
            inst = s == "inst"
            continue
        f = [t.strip() for t in s.split(",")]
        if inst and len(f) >= 5:
            pts.append((float(f[3]) + ZONE_DX, float(f[4]) + ZONE_DY))
    x, y = np.median(np.array(pts), axis=0)
    c = int(np.clip((x - X0) / PXX, 0, N - 1))
    r = int(np.clip((Y1 - y) / PXY, 0, N - 1))
    r, c = near_r[r, c], near_c[r, c]
    x, y = to_xy(r, c)
    add_label(nm, "landmark", 3, [int(round(x)), int(round(y))])

land_polys = trace(land, TOL, 2000, 8000)
land_polys.sort(key=lambda p: -abs(ring_area(p[0])))
land_feats = [{"type": "Feature", "properties": {}, "geometry": geom(land_polys)}]

with open(META) as f:
    world = json.load(f)
world.update({"land": land_feats, "places": feat_places, "labels": labels})
with open(OUT, "w") as f:
    json.dump(world, f, separators=(",", ":"))
print("land polys", len(land_polys), "verts", [sum(len(r) for r in p) for p in land_polys[:6]])
print("places", len(feat_places), "labels", len(labels))

if DEBUG:
    dbg = np.asarray(img).copy()
    dbg[~land] = (dbg[~land] * 0.5).astype(np.uint8)
    edge = land ^ morphology.binary_erosion(land, morphology.disk(2))
    dbg[edge] = [255, 0, 0]
    for k, bs in boxes.items():
        zm = box_mask(bs)
        dbg[zm ^ morphology.binary_erosion(zm, morphology.disk(2))] = [200, 0, 200]
    Image.fromarray(dbg).resize((1830, 1830)).save(DEBUG)
