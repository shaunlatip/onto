"""Build data/worlds-src/gta4-liberty-city.json.

Inputs in <rawdir> (fetch.py):
  full_map.jpg   GTA IV in-game map, 6000 x 3800 (GTAvision, via interactive-game-maps)
  info.zon.txt   the game's info zones (common/data/info.zon)
  zone_names.lua display names for the zone GXT keys

Method:
  1. Classify pixels as water (flat steel blue), dark land, or other
     (roads/buildings). "Other" pixels take the class of the nearest
     water/land pixel, so roads on land stay land and bridges over water
     become water.
  2. Ocean = water connected to the image border; inland water kept as lakes.
  3. Game coordinates (meters) from the Leaflet constants of
     interactive-game-maps, checked against info.zon bridge/street boxes.
  4. Places: info.zon boxes rasterised (smallest box wins), unzoned land
     filled from the nearest zone, clipped to land, traced.

Usage: python3 -I build.py <rawdir> <out.json> [--explore]
"""
import json
import os
import re
import sys

import numpy as np
from scipy import ndimage
from skimage.morphology import disk

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(1, os.path.join(HERE, "..", "gta5-san-andreas"))
from common import PUBLISHED, load_rgb, load_zones, to_game, to_px  # noqa: E402
from geom import label_point, mask_to_polygons, polygons_to_geometry, ring_area  # noqa: E402

raw, out = sys.argv[1], sys.argv[2]
EXPLORE = "--explore" in sys.argv
P = PUBLISHED
PX_M2 = 1 / (P[0] * P[2])  # m² per pixel (~0.955)


def to_xy(cols, rows):
    return to_game(np.asarray(cols) + 0.5, np.asarray(rows) + 0.5, P)


def km2(n):
    return n * PX_M2 / 1e6


def m2px(m2):
    return m2 / PX_M2


# --- 1. classify -------------------------------------------------------------
img = load_rgb(os.path.join(raw, "full_map.jpg"))
H, W = img.shape[:2]
r, g, b = img[..., 0], img[..., 1], img[..., 2]
water = (b > r + 30) & (g > r + 20) & (b > 110)
dark = (np.max(img, axis=2) < 60) & ~water
cls = np.zeros((H, W), np.uint8)  # 0 other, 1 water, 2 land
cls[water] = 1
cls[dark] = 2
cls = ndimage.median_filter(cls, size=3)
other = cls == 0
idx = ndimage.distance_transform_edt(other, return_distances=False, return_indices=True)
cls = cls[idx[0], idx[1]]
wm = cls == 1

# Inside the game's bridge zones, drop land thinner than ~20 m (bridge decks
# and their outlines) so the islands come apart.
zones_all = load_zones(os.path.join(raw, "info.zon.txt"))
BRIDGES = {"BRALG", "BRBRO", "BREBB", "BRDBB", "HIBRG", "NOWOB", "LEAPE"}
bridge_box = np.zeros((H, W), bool)
for name, text, x1, y1, z1, x2, y2, z2 in zones_all:
    if text in BRIDGES:
        c0, r0 = to_px(min(x1, x2), max(y1, y2), P)
        c1, r1 = to_px(max(x1, x2), min(y1, y2), P)
        bridge_box[max(int(r0) - 15, 0):int(r1) + 15, max(int(c0) - 40, 0):int(c1) + 40] = True
land0 = ~wm
thin = land0 & ~ndimage.binary_opening(land0, structure=disk(15))
wm = wm | (thin & bridge_box)

opened = ndimage.binary_opening(wm, structure=disk(5))
lab, n = ndimage.label(opened)
border = np.unique(np.concatenate([lab[0], lab[-1], lab[:, 0], lab[:, -1]]))
seed = np.isin(lab, border[border > 0])
ocean = seed | (ndimage.binary_dilation(seed, structure=disk(7)) & wm)
land_all = ~ocean
lab, n = ndimage.label(land_all)
sizes = ndimage.sum(land_all, lab, index=np.arange(1, n + 1))
keep = np.zeros(n + 1, bool)
keep[1:] = sizes >= m2px(15000)  # drops moored ships and barges drawn on the map
land_all = keep[lab]

inland = wm & land_all
inland = ndimage.binary_opening(inland, structure=disk(2))
lab, n = ndimage.label(inland)
sizes = ndimage.sum(inland, lab, index=np.arange(1, n + 1))

# --- zones -------------------------------------------------------------------
names = dict(re.findall(r'AddTextEntry\("(\w+)",\s*"([^"]+)"\)', open(os.path.join(raw, "zone_names.lua")).read()))
zones = load_zones(os.path.join(raw, "info.zon.txt"))
SKIP = {"BOTU", "BRALG", "BRBRO", "BREBB", "BRDBB", "HIBRG", "NOWOB", "LEAPE"}
boxes = []
for name, text, x1, y1, z1, x2, y2, z2 in zones:
    if text in SKIP:
        continue
    xa, xb = sorted((x1, x2))
    ya, yb = sorted((y1, y2))
    boxes.append(((xb - xa) * (yb - ya), text, xa, ya, xb, yb))
boxes.sort(key=lambda t: -t[0])
codes = sorted({t[1] for t in boxes})
cidx = {c: i for i, c in enumerate(codes)}
owner = np.full((H, W), -1, np.int16)
for _, text, xa, ya, xb, yb in boxes:
    c0, r0 = to_px(xa, yb, P)
    c1, r1 = to_px(xb, ya, P)
    c0, c1 = int(np.clip(round(float(c0)), 0, W)), int(np.clip(round(float(c1)), 0, W))
    r0, r1 = int(np.clip(round(float(r0)), 0, H)), int(np.clip(round(float(r1)), 0, H))
    owner[r0:r1, c0:c1] = cidx[text]
# Fill land that no box covers from the nearest zoned pixel.
unz = owner < 0
zi = ndimage.distance_transform_edt(unz, return_distances=False, return_indices=True)
owner_full = owner[zi[0], zi[1]]

lakes = []
for i in np.argsort(-sizes):
    a = km2(sizes[i])
    if a < 0.004:
        break
    m = lab == i + 1
    ow = owner_full[m]
    top = codes[np.bincount(ow).argmax()]
    rr, cc = label_point(m)
    x, y = to_xy(cc, rr)
    lakes.append((m, a, top, float(x), float(y)))
    if EXPLORE:
        print("lake %.4f km² zone=%s at (%.0f, %.0f)" % (a, top, x, y))

LAKE_NAMES = {"MIDPA": "Middle Park Lake"}
named_lakes = [(LAKE_NAMES[t], m, a, x, y) for m, a, t, x, y in lakes if t in LAKE_NAMES]
lake_mask = np.zeros((H, W), bool)
for _, m, *_ in named_lakes:
    lake_mask |= m
land = land_all & ~lake_mask

if EXPLORE:
    lab2, n2 = ndimage.label(land)
    s2 = ndimage.sum(land, lab2, index=np.arange(1, n2 + 1))
    print("land %.3f km² (with lakes %.3f), components %d" % (km2(land.sum()), km2(land_all.sum()), n2))
    for i in np.argsort(-s2)[:15]:
        m = lab2 == i + 1
        ow = owner_full[m]
        print("  comp %.4f km² main zone %s" % (km2(s2[i]), codes[np.bincount(ow).argmax()]))
    from PIL import Image
    dbg = np.zeros((H, W, 3), np.uint8)
    dbg[land] = (90, 160, 90)
    dbg[ocean] = (20, 40, 120)
    dbg[lake_mask] = (255, 0, 255)
    dbg[wm & land_all & ~lake_mask] = (0, 200, 255)
    Image.fromarray(dbg).save(os.path.join(os.path.dirname(out), "debug_mask.png"))
    sys.exit(0)

# --- land ----------------------------------------------------------------------
land_polys = mask_to_polygons(land, to_xy, tol=1.2, min_px=m2px(4000), min_hole_px=m2px(3000))
land_polys.sort(key=lambda p: -abs(ring_area(np.array(p[0], float))))
land_feats = [{"type": "Feature", "properties": {"name": "Liberty City"},
               "geometry": polygons_to_geometry(land_polys)}]
water_feats = []
for nm, m, a, x, y in named_lakes:
    polys = mask_to_polygons(m, to_xy, tol=1.0, min_px=50, min_hole_px=1e9)
    water_feats.append({"type": "Feature", "properties": {"name": nm, "kind": "lake"},
                        "geometry": polygons_to_geometry(polys)})

# --- places --------------------------------------------------------------------
BOROUGH = {
    "Algonquin": ["CASGC", "CASGR", "CHITO", "CITH", "EAHOL", "EASON", "FISSN", "FISSO", "HATGA",
                  "LANCA", "LANCE", "LITAL", "LOWEA", "MIDPA", "MIDPE", "MIDPW", "NOHOL", "NORWO",
                  "PUGAT", "STARJ", "SUFFO", "THPRES", "THTRI", "THXCH", "TMEQU", "VASIH", "WESMI"],
    "Alderney": ["ACTIP", "ACTRR", "ALDCI", "ALSCF", "BERCH", "LEFWO", "NORMY", "PORTU", "TUDOR", "WESDY"],
    "Broker": ["BEECW", "BEGGA", "BOAB", "CERHE", "DOWTW", "ESHOO", "FIISL", "FIREP", "HOBEH",
               "OUTL", "ROTTH", "SCHOL", "SUTHS"],
    "Dukes": ["EISLC", "FRANI", "MEADH", "MEADP", "STEIN", "WILLI"],
    "Bohan": ["BOULE", "CHAPO", "FORSI", "INSTI", "LTBAY", "NRTGA", "STHBO"],
}
ISLANDS = {"Colony Island": "COISL", "Charge Island": "CHISL", "Happiness Island": "HAPIN"}
borough_of = {c: bname for bname, cs in BOROUGH.items() for c in cs}
for nm, c in ISLANDS.items():
    borough_of[c] = nm
missing = set(codes) - set(borough_of)
if missing:
    print("zones without borough:", sorted(missing))


def zmask(cs):
    return np.isin(owner_full, [cidx[c] for c in cs if c in cidx]) & land


def feat(name, kind, geom, parent=None, aliases=None, approx=False):
    p = {"name": name, "kind": kind}
    if parent:
        p["parent"] = parent
    if aliases:
        p["aliases"] = aliases
    if approx:
        p["approx"] = True
    return {"type": "Feature", "properties": p, "geometry": geom}


place_feats, place_masks = [], {}


def add_place(nm, kind, m, parent=None, aliases=None, approx=False, min_m2=3000):
    polys = mask_to_polygons(m, to_xy, tol=1.2, min_px=m2px(min_m2), min_hole_px=m2px(20000))
    if not polys:
        print("empty place", nm)
        return
    place_feats.append(feat(nm, kind, polygons_to_geometry(polys), parent, aliases, approx))
    place_masks[nm] = m


ALIASES = {"Algonquin": ["Manhattan"], "Broker": ["Brooklyn"], "Dukes": ["Queens"],
           "Bohan": ["Bronx", "The Bronx"], "Alderney": ["Alderney City state", "New Jersey"]}
for bname, cs in BOROUGH.items():
    m = zmask(cs)
    if bname == "Algonquin":
        m = m | lake_mask  # the park lake lies inside the borough
    add_place(bname, "region", m, None, ALIASES.get(bname))
for nm, c in ISLANDS.items():
    add_place(nm, "island", zmask([c]), None, ["Statue of Happiness"] if c == "HAPIN" else None)

PARENT_OVERRIDE = {}
for c in codes:
    if c in ISLANDS.values():
        continue
    nm = names.get(c, c)
    if nm == "Downtown":
        nm = "Downtown Broker"
    kind = "park" if c in ("MIDPA", "MEADP") else "district"
    m = zmask([c])
    if c == "MIDPA":
        m = m | lake_mask
    add_place(nm, kind, m, borough_of.get(c), None)

for nm, m, a, x, y in named_lakes:
    add_place(nm, "lake", m, "Algonquin")

# --- labels --------------------------------------------------------------------------
labels = []


def add_label(name, kind, rank, x, y):
    labels.append({"type": "Feature", "properties": {"name": name, "kind": kind, "rank": rank},
                   "geometry": {"type": "Point", "coordinates": [int(round(x)), int(round(y))]}})


def mask_label(name, kind, rank, m):
    rc = label_point(m)
    if rc is None:
        return
    x, y = to_xy(rc[1], rc[0])
    add_label(name, kind, rank, float(x), float(y))


RANK3 = {"Star Junction", "Middle Park", "Francis International Airport", "Hove Beach",
         "Firefly Island", "Alderney City", "The Exchange", "Chinatown", "Little Italy",
         "Northwood", "Meadows Park", "Downtown Broker", "Acter Industrial Park", "Steinway",
         "Port Tudor", "Fortside", "South Bohan", "Westdyke", "Berchem"}
for f in place_feats:
    p = f["properties"]
    nm, kind = p["name"], p["kind"]
    if kind == "lake":
        continue
    if kind == "region":
        m = place_masks[nm]
        if nm == "Dukes":  # keep the borough label off the airport label
            m = m & ~zmask(["FRANI"])
        mask_label(nm, "region", 1, m)
    elif kind == "island":
        mask_label(nm, "region", 2, place_masks[nm])
    else:
        mask_label(nm, "town", 3 if nm in RANK3 else 4, place_masks[nm] & land)
for nm, m, a, x, y in named_lakes:
    mask_label(nm, "water", 4, m)

# Water bodies between the islands: label at the widest open-water point
# inside a hand-picked game-coordinate window (meters).
WATER = [
    ("Humboldt River", 2, (-1000, -600, 200, 1100)),
    ("East River", 2, (150, 600, -300, 500)),
    ("Dukes Bay", 3, (1000, 1600, 1050, 1500)),
]
dist_ocean = ndimage.distance_transform_edt(ocean)
for nm, rank, (xa, xb, ya, yb) in WATER:
    c0, r0 = to_px(xa, yb, P)
    c1, r1 = to_px(xb, ya, P)
    sub = dist_ocean[int(r0):int(r1), int(c0):int(c1)]
    rr, cc = np.unravel_index(int(np.argmax(sub)), sub.shape)
    x, y = to_xy(cc + int(c0), rr + int(r0))
    add_label(nm, "water", rank, float(x), float(y))

doc = {
    "id": "gta4-liberty-city",
    "name": "Liberty City",
    "franchise": "Grand Theft Auto IV",
    "franchiseShort": "GTA IV",
    "scale": {
        "basis": "Coastline vectorized from the GTA IV in-game map (6000 × 3800 px, ~0.98 m/px) by water colour; "
                 "bridges drawn over water are dropped. Pixels map to game coordinates (1 unit = 1 m) with the "
                 "interactive-game-maps constants, which line up with the game's own info.zon bridge and street "
                 "boxes to within ~5 m at both ends of the map. Places are the info.zon boxes clipped to land.",
        "confidence": "high",
    },
    "checks": [
        {
            "claim": "KeWiS measured GTA IV by running half-mile units in game: land 8.06 km² (3.11 mi²), "
                     "total with water 16.14 km²",
            "source": "https://gtaforums.com/topic/821812-the-most-accurate-gta-map-comparison-ever/",
            "measured": "MEASURED_LAND",
        },
        {
            "claim": "Commodore_G, from the helicopter odometer and the paper map: 3.0 mi² (7.8 km²) of land, "
                     "6 mi² (15.5 km²) bounding rectangle",
            "source": "https://gamefaqs.gamespot.com/boards/933037-grand-theft-auto-iv/44843458",
            "measured": "MEASURED_EXTENT",
        },
        {
            "claim": "KeWiS per-borough land: Algonquin 2.2 km², Alderney 2.38 km², Broker 1.01 km², "
                     "Dukes 1.47 km², Bohan 0.78 km²",
            "source": "https://gtaforums.com/topic/821812-the-most-accurate-gta-map-comparison-ever/",
            "measured": "MEASURED_BOROUGHS",
        },
        {
            "claim": "info.zon bridge boxes (game coordinates) should sit on the bridges drawn on the map: "
                     "Dukes Bay Bridge box x 1402.8-1426.7, Broker Bridge box y -425 to -390, Hickey Bridge box y 1151-1183",
            "source": "https://github.com/0x52617665/GTAIVMissionScripts/blob/master/IV/info.zon.txt",
            "measured": "bridge decks fall inside each box; centre offsets under 5 m (overlay.py)",
        },
    ],
    "sources": [
        {"label": "GTA IV in-game map, 6000 px (GTAvision), as hosted by interactive-game-maps/grand_theft_auto_iv; "
                  "map art © Rockstar Games",
         "href": "https://github.com/interactive-game-maps/grand_theft_auto_iv",
         "license": "no license stated; game artwork © Rockstar Games"},
        {"label": "Game-to-map Leaflet constants and marker coordinates (ehgames.com via interactive-game-maps)",
         "href": "https://github.com/interactive-game-maps/grand_theft_auto_iv/blob/master/map_utils.js"},
        {"label": "GTA IV info.zon zone boxes (0x52617665/GTAIVMissionScripts)",
         "href": "https://github.com/0x52617665/GTAIVMissionScripts", "license": "no license stated; game data © Rockstar Games"},
        {"label": "Zone display names (cedricalpatch/liberty_city zone_names.lua)",
         "href": "https://github.com/cedricalpatch/liberty_city"},
    ],
    "land": land_feats,
    "water": water_feats,
    "places": place_feats,
    "labels": labels,
}

# Fill the measured strings from this build's own numbers.
land_km2 = sum(abs(ring_area(np.array(p[0], float))) - sum(abs(ring_area(np.array(h, float))) for h in p[1:])
               for p in land_polys) / 1e6
xs = [q[0] for p in land_polys for q in p[0]]
ys = [q[1] for p in land_polys for q in p[0]]
ex, ey = (max(xs) - min(xs)) / 1000, (max(ys) - min(ys)) / 1000


def geom_km2(geom):
    polys = [geom["coordinates"]] if geom["type"] == "Polygon" else geom["coordinates"]
    return sum(abs(ring_area(np.array(p[0], float))) - sum(abs(ring_area(np.array(h, float))) for h in p[1:])
               for p in polys) / 1e6


ba = {f["properties"]["name"]: geom_km2(f["geometry"]) for f in place_feats}
doc["checks"][0]["measured"] = "land polygon = %.2f km² (%.2f mi², validate.mjs)" % (land_km2, land_km2 / 2.589988)
doc["checks"][1]["measured"] = "land extent %.2f × %.2f km = %.1f km² bounding box; land %.2f km²" % (
    ex, ey, ex * ey, land_km2)
doc["checks"][2]["measured"] = ("Algonquin %.2f (+Colony %.2f, Happiness %.2f), Alderney %.2f, Broker %.2f, "
                                "Dukes %.2f (+Charge %.2f), Bohan %.2f km²" % (
                                    ba["Algonquin"], ba["Colony Island"], ba["Happiness Island"], ba["Alderney"],
                                    ba["Broker"], ba["Dukes"], ba["Charge Island"], ba["Bohan"]))
with open(out, "w") as f:
    json.dump(doc, f, separators=(",", ":"))
print("wrote", out, "land %.3f km²" % land_km2)
