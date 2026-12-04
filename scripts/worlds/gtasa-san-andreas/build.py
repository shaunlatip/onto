"""Build data/worlds-src/gtasa-san-andreas.json.

Inputs (downloaded to /tmp/onto-worlds/gtasa-san-andreas/raw/):
  map_2048.png   MTA:SA F11 radar map, 2048x2048 px covering game x,y -3000..3000
                 https://github.com/multitheftauto/mtasa-blue (Shared/data/MTA San Andreas/MTA/cgui/images/map_2048.png)
  samp-map-zones/map-zones.inc   SA zone boxes in game coordinates
                 https://github.com/kristoisberg/samp-map-zones

Usage: python3 -I scripts/worlds/gtasa-san-andreas/build.py <raw dir> <out json> [debug png]
Metadata (scale, checks, sources) comes from meta.json next to this script.

Game units are meters (1 unit = 1 m), so game x/y are written as-is (y is already north).
"""
import json
import os
import re
import sys

import numpy as np
from PIL import Image
from scipy import ndimage as ndi
from skimage import measure, morphology

RAW, OUT = sys.argv[1], sys.argv[2]
META = os.path.join(os.path.dirname(os.path.abspath(__file__)), "meta.json")
DEBUG = sys.argv[3] if len(sys.argv) > 3 else None

N = 2048
EXT = 3000.0
PX = 2 * EXT / N  # meters per pixel (2.93)
TOL = 0.8  # Douglas-Peucker tolerance in pixels


def to_xy(r, c):
    return (-EXT + (c + 0.5) * PX, EXT - (r + 0.5) * PX)


# ---------- land mask from the radar image ----------
im = np.asarray(Image.open(f"{RAW}/map_2048.png").convert("RGB")).astype(np.int16)
R, G, B = im[..., 0], im[..., 1], im[..., 2]
water = (G - R > 14) & (B - R > 14) & (np.abs(G - B) < 14) & (G < 150)
water = ndi.median_filter(water.astype(np.uint8), size=5).astype(bool)
land = ~water
# Cut bridges: thin parts of the land mask (lost by a ~55 m opening) that are
# grey asphalt or red-painted steel are bridges/piers, not ground. Thin strips
# of sand or grass (spits, breakwaters) stay.
thin = land & ~morphology.binary_opening(land, morphology.disk(9))
grey = (np.max(im, axis=2) - np.min(im, axis=2)) < 28
red = (R - G > 35) & (R - B > 35)
deck = morphology.binary_dilation(thin & (grey | red), morphology.disk(2)) & thin
land = land & ~deck
land = morphology.binary_opening(land, morphology.disk(2))
land = morphology.remove_small_objects(land, 600)  # < ~0.005 km2 islets
land = morphology.remove_small_holes(land, 2500)  # lakes < ~0.02 km2 filled


def ring_xy(contour, pad):
    pts = []
    for r, c in contour:
        x, y = to_xy(r - pad, c - pad)
        pts.append([int(round(x)), int(round(y))])
    # drop consecutive duplicates after rounding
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
    """Mask -> list of polygons [[outer], [hole], ...] in meters."""
    pad = 2
    lab, n = ndi.label(mask)
    if n == 0:
        return []
    sizes = ndi.sum(mask, lab, range(1, n + 1))
    polys = []
    for i, s in enumerate(sizes, start=1):
        if s < min_px:
            continue
        comp = lab == i
        sl = ndi.find_objects(comp.astype(np.uint8))[0]
        r0, c0 = sl[0].start, sl[1].start
        sub = comp[sl]
        filled = ndi.binary_fill_holes(sub)
        rings = []
        cs = measure.find_contours(np.pad(filled, pad).astype(float), 0.5)
        outer = max(cs, key=len)
        outer = measure.approximate_polygon(outer, tol)
        outer = outer + [r0, c0]
        ro = ring_xy(outer, pad)
        if len(ro) < 4:
            continue
        if ring_area(ro) < 0:
            ro.reverse()
        rings.append(ro)
        holes = filled & ~sub
        hl, hn = ndi.label(holes)
        hs = ndi.sum(holes, hl, range(1, hn + 1))
        for j, h in enumerate(hs, start=1):
            if h < min_hole_px:
                continue
            hc = measure.find_contours(np.pad(hl == j, pad).astype(float), 0.5)
            hc = measure.approximate_polygon(max(hc, key=len), tol) + [r0, c0]
            rh = ring_xy(hc, pad)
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
src = open(f"{RAW}/samp-map-zones/map-zones.inc").read()
names_block = src[src.index("MapZoneData[][E_MAP_ZONE_DATA]"):src.index("enum E_MAP_ZONE_AREA_DATA")]
zone_names = re.findall(r'\{!"([^"]+)",', names_block)
enum_block = src[src.index("enum MapZone {"):src.index("};", src.index("enum MapZone {"))]
enum_ids = re.findall(r"(ZONE_[A-Z0-9_]+)", enum_block)
assert len(enum_ids) == len(zone_names), (len(enum_ids), len(zone_names))
id2name = dict(zip(enum_ids, zone_names))
boxes = {}
for m in re.finditer(r"\{(ZONE_[A-Z0-9_]+),\s*([-\d.]+),\s*([-\d.]+),\s*[-\d.]+,\s*([-\d.]+),\s*([-\d.]+),", src):
    nm = id2name[m.group(1)]
    boxes.setdefault(nm, []).append(tuple(float(m.group(k)) for k in (2, 3, 4, 5)))

cols = np.arange(N)
xs = -EXT + (cols + 0.5) * PX
ys = EXT - (cols + 0.5) * PX


def zone_mask(nm):
    m = np.zeros((N, N), bool)
    for x0, y0, x1, y1 in boxes[nm]:
        cm = (xs >= x0) & (xs < x1)
        rm = (ys >= y0) & (ys < y1)
        m[np.ix_(rm, cm)] = True
    return m


CITY = ["Los Santos", "San Fierro", "Las Venturas"]
COUNTY = ["Red County", "Flint County", "Whetstone", "Bone County", "Tierra Robada"]
# (zone name, kind, parent, aliases)
DISTRICTS = [
    ("Downtown Los Santos", "district", "Los Santos", ["Downtown LS"]),
    ("Vinewood", "district", "Los Santos", []),
    ("Richman", "district", "Los Santos", []),
    ("Rodeo", "district", "Los Santos", []),
    ("Mulholland", "district", "Los Santos", []),
    ("Ganton", "district", "Los Santos", ["Grove Street"]),
    ("Idlewood", "district", "Los Santos", []),
    ("East Los Santos", "district", "Los Santos", []),
    ("Jefferson", "district", "Los Santos", []),
    ("El Corona", "district", "Los Santos", []),
    ("Willowfield", "district", "Los Santos", []),
    ("Los Santos International", "district", "Los Santos", ["LSIA", "Los Santos Airport"]),
    ("Ocean Docks", "district", "Los Santos", []),
    ("Verona Beach", "district", "Los Santos", []),
    ("Santa Maria Beach", "district", "Los Santos", []),
    ("Downtown", "district", "San Fierro", ["Downtown San Fierro"]),
    ("Doherty", "district", "San Fierro", []),
    ("Garcia", "district", "San Fierro", []),
    ("Chinatown", "district", "San Fierro", []),
    ("Ocean Flats", "district", "San Fierro", []),
    ("Easter Bay Airport", "district", "San Fierro", ["SFIA", "San Fierro Airport"]),
    ("The Strip", "district", "Las Venturas", ["Las Venturas Strip"]),
    ("Las Venturas Airport", "district", "Las Venturas", ["LVA"]),
    ("Redsands West", "district", "Las Venturas", []),
    ("Roca Escalante", "district", "Las Venturas", []),
    ("Angel Pine", "city", "Whetstone", []),
    ("Palomino Creek", "city", "Red County", []),
    ("Montgomery", "city", "Red County", []),
    ("Dillimore", "city", "Red County", []),
    ("Blueberry", "city", "Red County", []),
    ("Fort Carson", "city", "Bone County", []),
    ("Las Barrancas", "city", "Bone County", []),
    ("El Quebrados", "city", "Tierra Robada", []),
    ("Bayside", "city", "Tierra Robada", []),
    ("Las Payasadas", "city", "Tierra Robada", []),
    ("Mount Chiliad", "mountain", "Whetstone", ["Chiliad"]),
    ("Restricted Area", "district", "Bone County", ["Area 69"]),
    ("Avispa Country Club", "park", "San Fierro", []),
]
WATER_ZONES = {"San Andreas Sound", "Fishers Lagoon", "Los Santos Inlet", "Sherman Reservoir",
               "Flint Water", "San Fierro Bay"}
SKIP_LABEL = re.compile(r"Bridge|Span|Tunnel|Intersection|Thruway|Parkway|Station|Casino|Motel|"
                        r"Pink Swan|High Roller|Pirates|Visage|Camels Toe|Clowns Pocket|Emerald Isle|"
                        r"Come-A-Lot|Caligulas|Lil Probe|Big Ear|Four Dragons")

# SA-MP strings drop apostrophes; restore the in-game spelling.
DISPLAY = {"Fishers Lagoon": "Fisher's Lagoon", "Back o Beyond": "Back o' Beyond",
           "The Camels Toe": "The Camel's Toe", "Caligulas Palace": "Caligula's Palace",
           "The Clowns Pocket": "The Clown's Pocket"}

places = []
for nm in CITY:
    places.append((nm, "city", None, []))
for nm in COUNTY:
    places.append((nm, "county", None, []))
places += DISTRICTS

feat_places = []
for nm, kind, parent, aliases in places:
    m = zone_mask(nm) & land
    if not m.any():
        print("empty", nm)
        continue
    tot = m.sum()
    polys = trace(m, TOL, max(150, tot * 0.01), 2500)
    props = {"name": nm, "kind": kind}
    if parent:
        props["parent"] = parent
    if aliases:
        props["aliases"] = aliases
    feat_places.append({"type": "Feature", "properties": props, "geometry": geom(polys)})

# labels: every named zone, placed at the deepest point of its land (or water) part
rank1 = set(CITY)
rank2 = set(COUNTY) | {"Mount Chiliad"}
rank3 = {d[0] for d in DISTRICTS}
labels = []
for nm in zone_names:
    if SKIP_LABEL.search(nm) or nm not in boxes:
        continue
    zm = zone_mask(nm)
    is_water = nm in WATER_ZONES
    m = zm & (water if is_water else land)
    if m.sum() < 30:
        continue
    d = ndi.distance_transform_edt(np.pad(m, 1))[1:-1, 1:-1]
    r, c = np.unravel_index(np.argmax(d), d.shape)
    x, y = to_xy(r, c)
    if is_water:
        kind, rank = "water", 3
    elif nm in rank1:
        kind, rank = "city", 1
    elif nm in rank2:
        kind, rank = ("mountain" if nm == "Mount Chiliad" else "region"), 2
    elif nm in rank3:
        kind = "town" if nm in {d[0] for d in DISTRICTS if d[1] == "city"} else "region"
        rank = 3
    else:
        kind, rank = "region", 4
    if nm in ("Restricted Area", "The Sherman Dam", "Hunter Quarry", "Verdant Meadows", "The Big Ear"):
        kind = "landmark"
    labels.append({"type": "Feature", "properties": {"name": DISPLAY.get(nm, nm), "kind": kind, "rank": rank},
                   "geometry": {"type": "Point", "coordinates": [int(round(x)), int(round(y))]}})
land_polys = trace(land, TOL, 600, 2500)
land_polys.sort(key=lambda p: -abs(ring_area(p[0])))
land_feats = [{"type": "Feature", "properties": {}, "geometry": geom(land_polys)}]

with open(META) as f:
    world = json.load(f)  # id, name, franchise, scale, checks, sources
world.update({"land": land_feats, "places": feat_places, "labels": labels})
with open(OUT, "w") as f:
    json.dump(world, f, separators=(",", ":"))
print("land polys", len(land_polys), "verts", [sum(len(r) for r in p) for p in land_polys[:5]])
print("places", len(feat_places), "labels", len(labels))

if DEBUG:
    dbg = np.asarray(Image.open(f"{RAW}/map_2048.png").convert("RGB")).copy()
    edge = land ^ morphology.binary_erosion(land, morphology.disk(1))
    dbg[edge] = [255, 0, 0]
    dbg[~land] = (dbg[~land] * 0.5).astype(np.uint8)
    for nm in CITY + COUNTY + [d[0] for d in DISTRICTS]:
        zm = zone_mask(nm)
        dbg[zm ^ morphology.binary_erosion(zm)] = [255, 255, 0]
    Image.fromarray(dbg).save(DEBUG)
