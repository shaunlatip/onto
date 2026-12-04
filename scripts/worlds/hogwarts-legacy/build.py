"""Build data/worlds-src/hogwarts-legacy.json.

Inputs (in /tmp/onto-worlds/hogwarts-legacy/raw/, fetched by the .mjs scripts here):
  tiles/3/*.webp           hogwarts.th.gl Overland map tiles, zoom 3 (fetch_tiles.mjs 3)
  thgl-overland.html       hogwarts.th.gl Overland page: region outlines + tile transform
  thgl-overland-urls.txt   hogwarts.th.gl sitemap marker URLs, each ending "@<Y>:<X>"
                           (fetch_sitemap.mjs)

Game coordinates are Unreal units (cm). The map's lat is game Y, lng is game X.
Tile transform (th.gl): zoom-0 pixel = 0.00062822 * coord + offset, 512 px per
815,000 units, bounds X -3,499..811,499 and Y -709,499..105,499. Y grows down
the map (south), so east_m = X / 100 and north_m = -Y / 100.

Usage: python3 -I scripts/worlds/hogwarts-legacy/build.py
"""
import json
import os
import re
import sys
from urllib.parse import unquote

import numpy as np
from PIL import Image
from scipy import ndimage
from skimage.draw import polygon as draw_polygon

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import raster_vector as rv  # noqa: E402

RAW = "/tmp/onto-worlds/hogwarts-legacy/raw"
OUT = os.path.join(HERE, "../../../data/worlds-src/hogwarts-legacy.json")
Z = 3

n = 2 ** Z
mos = Image.new("RGB", (512 * n, 512 * n))
for ty in range(n):
    for tx in range(n):
        mos.paste(Image.open(f"{RAW}/tiles/{Z}/{ty}_{tx}.webp").convert("RGB"), (512 * tx, 512 * ty))
img = np.asarray(mos).astype(float)
H, W = img.shape[:2]
SPAN = 815000.0
X0, Y0 = -3499.0, -709499.0
UPP = SPAN / W  # game units per pixel (~199 cm)


def to_m(x, y):  # image coords -> meters
    gx = X0 + x * UPP
    gy = Y0 + y * UPP
    return gx / 100.0, -gy / 100.0


def game_to_img(gx, gy):
    return (gx - X0) / UPP, (gy - Y0) / UPP


R, G, B = img[..., 0], img[..., 1], img[..., 2]
Rs = np.maximum(R, 1)

# ---- playable footprint: everything that isn't the parchment background ----
paper = (B / Rs >= 0.52) & (B / Rs <= 0.86) & (G / Rs >= 0.80) & (G / Rs <= 0.98) & (R - B > 8)
paper = ndimage.binary_opening(paper, rv.disk(5))  # drop roads and paths
lab, nl = ndimage.label(paper)
edge = set(np.unique(np.concatenate([lab[0], lab[-1], lab[:, 0], lab[:, -1]]))) - {0}
outer = np.isin(lab, list(edge))
# the playable area casts a dark drop shadow onto the parchment; grow the
# parchment into those shadow pixels so they don't read as a thin strip of land
shadow = (B / Rs > 0.5) & (R < 115) & (G / Rs < 1.0) & (B < R)
outer = ndimage.binary_dilation(outer, iterations=14, mask=outer | shadow)
play = ~outer
# the parchment's frame, corner ornaments and compass rose are thin dark lines;
# keep only blobs that survive a ~12 m opening, then restore their edges
core = ndimage.binary_opening(play, rv.disk(6))
lab, nl = ndimage.label(core)
sizes = ndimage.sum(core, lab, range(1, nl + 1))
# real terrain is green/olive/brown with little blue; the frame ornaments are parchment ink
terrain = ((G - B) > 40) & (B / Rs < 0.5) | (B > R + 15)
tfrac = ndimage.mean(terrain, lab, range(1, nl + 1))
core = np.isin(lab, [i + 1 for i, (s, t) in enumerate(zip(sizes, tfrac)) if s >= 3000 and t > 0.3])
print("blobs kept:", [(int(s), round(float(t), 2)) for s, t in zip(sizes, tfrac) if s >= 3000])
play = play & ndimage.binary_dilation(core, rv.disk(8))
play = ndimage.binary_fill_holes(play)
print("playable footprint km2:", round(play.sum() * (UPP / 100) ** 2 / 1e6, 2))

# ---- water ------------------------------------------------------------------
water = (B > R + 15) & (B > 60) & play
water = ndimage.binary_opening(water, rv.disk(1))
water_b = ndimage.binary_opening(water, rv.disk(5))  # streams under ~20 m stay land
water_b = water & ndimage.binary_dilation(water_b, rv.disk(2))
land = play & ~water_b
land = ndimage.binary_opening(land, rv.disk(2))
lab, nl = ndimage.label(land, structure=rv.EIGHT)
sizes = ndimage.sum(land, lab, range(1, nl + 1))
land = np.isin(lab, [i + 1 for i, s in enumerate(sizes) if s >= 60])
holes = ndimage.binary_fill_holes(land) & ~land
hl, hn = ndimage.label(holes)
hs = ndimage.sum(holes, hl, range(1, hn + 1))
small = np.isin(hl, [i + 1 for i, s in enumerate(hs) if s < 300])
land |= small
lakes = ndimage.binary_fill_holes(land) & ~land  # enclosed water bodies

# ---- regions from th.gl -------------------------------------------------------
html = open(f"{RAW}/thgl-overland.html", encoding="utf8").read().replace('\\"', '"')
i = html.find('"regions":[')
regions, _ = json.JSONDecoder().raw_decode(html[i + len('"regions":'):])

NAMES = {
    "RegionNameNorthSwamp": ("North Ford Bog", "region", None, []),
    "RegionNameForbiddenForest": ("Forbidden Forest", "forest", None, ["The Forbidden Forest"]),
    "RegionNameHogsmeade": ("Hogsmeade Valley", "region", None, []),
    "RegionNameHogwartsArea": ("North Hogwarts Region", "region", None, []),
    "RegionNameMouthOfForbiddenForest": ("South Hogwarts Region", "region", None, []),
    "RegionNameHogwartsValley": ("Hogwarts Valley", "region", None, []),
    "RegionNameWestHogwarts": ("Feldcroft Region", "region", None, ["Feldcroft"]),
    "RegionNameSouthSwamp": ("South Sea Bog", "region", None, []),
    "RegionNameNorthCoast": ("Poidsear Coast", "region", None, ["Poidsear"]),
    "SubregionNameCoastlineEntrance": ("Coastal Cavern", "district", "Poidsear Coast", []),
    "RegionNameCoastLake": ("Marunweem Lake", "region", None, ["Marunweem"]),
    "RegionNameCoastArm": ("Manor Cape", "region", None, []),
    "RegionNameSouthCoast": ("Clagmar Coast", "region", None, ["Clagmar"]),
    "RegionNameHelmsdale": ("Cragcroftshire", "region", None, ["Cragcroft"]),
}

area_mask = land | lakes  # regions are clipped to land plus enclosed lakes
rv.SIGMA = 0.8
TOL = 1.0  # px (~2 m)
places, labels = [], []
region_masks = {}


def pt(name, kind, rank, x, y):
    return {"type": "Feature", "properties": {"name": name, "kind": kind, "rank": rank},
            "geometry": {"type": "Point", "coordinates": [int(round(x)), int(round(y))]}}


def add_place(mask, name, kind, parent=None, aliases=None, approx=True):
    polys = rv.mask_to_polygons(mask, to_m, tol=TOL, min_px=150, min_hole_px=400)
    g = rv.geometry(polys)
    if g is None:
        print("empty", name)
        return
    props = {"name": name, "kind": kind}
    if parent:
        props["parent"] = parent
    if aliases:
        props["aliases"] = aliases
    if approx:
        props["approx"] = True
    places.append({"type": "Feature", "properties": props, "geometry": g})


def raster_poly(ring_img):
    r_, c_ = draw_polygon([p[1] for p in ring_img], [p[0] for p in ring_img], (H, W))
    m = np.zeros((H, W), bool)
    m[r_, c_] = True
    return m


for reg in regions:
    nm, kind, parent, aliases = NAMES[reg["id"]]
    ring = [game_to_img(gx, gy) for gy, gx in reg["border"]]
    m = raster_poly(ring)
    region_masks[nm] = m
    if reg["id"].startswith("Subregion") or nm == "Marunweem Lake":  # the lake gets a water label
        continue
    cy, cx = reg["center"]
    labels.append(pt(nm, "region", 2, cx / 100.0, -cy / 100.0))

# Regions are drawn independently and overlap a little at their seams; give
# each overlapped pixel to one region (the first in the list) so areas add up.
RL = np.zeros((H, W), np.int16)
order = [reg for reg in regions if not reg["id"].startswith("Subregion")]
for k, reg in enumerate(order, start=1):
    nm = NAMES[reg["id"]][0]
    RL[(RL == 0) & region_masks[nm]] = k
RL[~area_mask] = 0
cover = (RL > 0).sum() / area_mask.sum()
print(f"th.gl region outlines cover {cover:.1%} of land+lakes; the rest goes to the nearest region")
# th.gl outlines leave gaps along the playable edge and between regions:
# give every uncovered land pixel to the nearest region.
dist, (ir, ic) = ndimage.distance_transform_edt(RL == 0, return_indices=True)
RL = np.where(area_mask & (dist * UPP / 100 <= 250), RL[ir, ic], 0)  # offshore islets stay unassigned
sub = region_masks["Coastal Cavern"] & area_mask
for k, reg in enumerate(order, start=1):
    nm, kind, parent, aliases = NAMES[reg["id"]]
    add_place(RL == k, nm, kind, parent, aliases or None)
add_place(sub, "Coastal Cavern", "district", "Poidsear Coast")

# Hogwarts castle and Hogsmeade village, traced by hand from the z3 map (px)
hogwarts_px = [(1780, 1180), (1820, 1177), (1837, 1207), (1827, 1237), (1853, 1240), (1880, 1250), (1888, 1283),
               (1883, 1320), (1867, 1347), (1837, 1347), (1820, 1337), (1817, 1363), (1790, 1363), (1790, 1337),
               (1780, 1323), (1783, 1297), (1777, 1280), (1763, 1277), (1737, 1260), (1735, 1243), (1747, 1213),
               (1767, 1200)]
hogsmeade_px = [(1925, 965), (1950, 945), (1985, 935), (2010, 925), (2025, 945), (2030, 970), (2025, 1000),
                (2000, 1025), (1965, 1020), (1935, 1005), (1922, 985)]
add_place(raster_poly(hogwarts_px) & land, "Hogwarts", "district", aliases=["Hogwarts Castle", "Hogwarts School of Witchcraft and Wizardry"])
add_place(raster_poly(hogsmeade_px) & land, "Hogsmeade", "city", parent="Hogsmeade Valley", aliases=["Hogsmeade Village"])

# Black Lake: the enclosed water body beside the castle (traced from the map)
ll, ln = ndimage.label(lakes)
cx, cy = game_to_img(372000, -440000)  # open water east of the castle
bl = ll == ll[int(cy), int(cx)]
if ll[int(cy), int(cx)] == 0:
    sys.exit("Black Lake seed is not in a lake")
add_place(bl, "Black Lake", "lake", approx=False, aliases=["The Black Lake", "Great Lake"])

# ---- labels from th.gl marker URLs (name ... @Y:X) -------------------------
urls = open(f"{RAW}/thgl-overland-urls.txt", encoding="utf8").read().split("\n")
pos = {}
for u in urls:
    m = re.match(r"https://hogwarts\.th\.gl/maps/Overland/([^/]+)/([^?]+)\?id=.*@(-?[\d.]+):(-?[\d.]+)$", u)
    if not m:
        continue
    typ, name, gy, gx = m.group(1), unquote(m.group(2)).replace("&apos;", "'"), float(m.group(3)), float(m.group(4))
    pos.setdefault((typ, name), (gx, gy))

for (typ, name), (gx, gy) in pos.items():
    if typ == "Hamlet":
        labels.append(pt(name, "village", 2, gx / 100, -gy / 100))
DUNGEONS = ["Castle Dungeon", "Cavern", "Tower Dungeon", "Sanctum", "Goblin Mine", "Cairn Dungeon", "Haunted Location"]
LANDMARKS = {"Clagmar Castle", "Rookwood Castle", "Poidsear Castle", "Falbarton Castle", "Korrow Ruins",
             "Marunweem Ruins", "San Bakar's Tower", "Marunweem Bridge", "Cragcroft Shore", "Coastal Mine",
             "Tomb of Treachery", "Feldcroft Catacomb", "Jackdaw's Tomb", "The Collector's Cave", "Mooncalf Den",
             "The Mine’s Eye", "Phoenix Mountain Cave", "Tower Tunnel", "Boathouse", "Greenhouses"}
def norm(s):
    s = s.replace("’", "'").lower()
    return s[4:] if s.startswith("the ") else s


seen = {norm(f["properties"]["name"]) for f in labels}
for (typ, name), (gx, gy) in sorted(pos.items()):
    if norm(name) in seen:
        continue
    if (typ == "Fast Travel Fireplace" and name in LANDMARKS) or typ in DUNGEONS:
        rank = 3 if "Castle" in name or name in {"Korrow Ruins", "San Bakar's Tower"} else 4
        labels.append(pt(name.replace("’", "'"), "landmark", rank, gx / 100, -gy / 100))
        seen.add(norm(name))

ft = {name: v for (typ, name), v in pos.items() if typ == "Fast Travel Fireplace"}
hx = np.mean([ft[k][0] for k in ["North Hogsmeade", "South Hogsmeade", "West Hogsmeade"]])
hy = np.mean([ft[k][1] for k in ["North Hogsmeade", "South Hogsmeade", "West Hogsmeade"]])
labels.append(pt("Hogsmeade", "town", 1, hx / 100, -hy / 100))
labels.append(pt("Hogwarts Castle", "landmark", 1, ft["Central Hall"][0] / 100, -ft["Central Hall"][1] / 100))
r, c = rv.interior_point(bl)
labels.append(pt("Black Lake", "water", 1, *to_m(c + 0.5, r + 0.5)))
# the big lake by Marunweem Bridge gets a water label too
mx, my = game_to_img(*ft["Marunweem Bridge"])
best, bd = None, 1e9
for k in range(1, ln + 1):
    comp = ll == k
    if comp.sum() < 5000 or k == ll[int(cy), int(cx)]:
        continue
    rr_, cc_ = np.nonzero(comp)
    d_ = np.min((rr_ - my) ** 2 + (cc_ - mx) ** 2)
    if d_ < bd:
        best, bd = comp, d_
r, c = rv.interior_point(best)
labels.append(pt("Marunweem Lake", "water", 2, *to_m(c + 0.5, r + 0.5)))

# check: each region-named fast-travel point should fall inside its region
checks_ft = {"North Ford Bog": "North Ford Bog", "South Feldcroft": "Feldcroft Region", "West Manor Cape": "Manor Cape",
             "Marunweem Lake": "Marunweem Lake", "South Clagmar Coast": "Clagmar Coast", "Cragcroft": "Cragcroftshire",
             "South Poidsear Coast": "Poidsear Coast",
             "Central Hogwarts Valley": "Hogwarts Valley", "East Hogsmeade Valley": "Hogsmeade Valley",
             "West Forbidden Forest": "Forbidden Forest", "East North Hogwarts Region": "North Hogwarts Region"}
for ftn, reg in checks_ft.items():
    gx, gy = ft[ftn]
    x, y = game_to_img(gx, gy)
    inside = [k for k, m in region_masks.items() if m[int(y), int(x)]]
    print(f"  {ftn:28s} -> {inside} {'ok' if reg in inside else 'MISMATCH'}")

# snap non-water labels onto land
land_in = ndimage.binary_erosion(land, rv.disk(3))  # stay clear of the simplified coast
_, (nr, nc) = ndimage.distance_transform_edt(~land_in, return_indices=True)
for f in labels:
    if f["properties"]["kind"] == "water":
        continue
    x, y = f["geometry"]["coordinates"]
    cimg, rimg = game_to_img(x * 100, -y * 100)
    r, c = int(rimg), int(cimg)
    if not land_in[r, c]:
        r2, c2 = nr[r, c], nc[r, c]
        x2, y2 = to_m(c2 + 0.5, r2 + 0.5)
        f["geometry"]["coordinates"] = [int(round(x2)), int(round(y2))]
        print(f"snapped {f['properties']['name']} {((r2 - r) ** 2 + (c2 - c) ** 2) ** 0.5 * UPP / 100:.0f} m onto land")

# ---- land + water features -------------------------------------------------
land_polys = rv.mask_to_polygons(land, to_m, tol=TOL, min_px=60, min_hole_px=400)
land_polys.sort(key=lambda p: -abs(rv.ring_area(p[0])))
water_feats = [{"type": "Feature", "properties": {"name": "lake"}, "geometry": {"type": "Polygon", "coordinates": p}}
               for p in rv.mask_to_polygons(lakes, to_m, tol=TOL, min_px=400)]

world = {
    "id": "hogwarts-legacy",
    "name": "The Highlands",
    "franchise": "Hogwarts Legacy",
    "franchiseShort": "Harry Potter",
    "scale": {
        "basis": (
            "Land vectorized from the game's Overland map as tiled by hogwarts.th.gl, whose tile transform places "
            "the map in the game's Unreal Engine coordinates; Unreal units are centimetres, so meters = units / 100. "
            "Region outlines, hamlets and fast-travel points are th.gl data in the same coordinates."
        ),
        "confidence": "high",
    },
    "checks": [],
    "sources": [
        {"label": "The Hidden Gaming Lair, Hogwarts Legacy interactive map (map tiles, region outlines, marker positions)", "href": "https://hogwarts.th.gl/maps/Overland", "license": "fan site data; map art © Warner Bros. Games / Avalanche Software"},
        {"label": "hogwarts.gg source (map texture bounds, Unreal coordinate conventions)", "href": "https://github.com/glazk0/hogwarts.gg", "license": "MIT"},
    ],
    "land": [{"type": "Feature", "properties": {"name": "The Highlands"}, "geometry": rv.geometry(land_polys)}],
    "water": water_feats,
    "places": places,
    "labels": labels,
}

def poly_area(polys):
    return sum(abs(rv.ring_area(p[0])) - sum(abs(rv.ring_area(h)) for h in p[1:]) for p in polys)


land_km2 = poly_area(land_polys) / 1e6
foot_km2 = play.sum() * (UPP / 100) ** 2 / 1e6
allx = [x for p in land_polys for x, _ in p[0]]
ally = [y for p in land_polys for _, y in p[0]]
ext = f"{(max(allx) - min(allx)) / 1000:.2f} km × {(max(ally) - min(ally)) / 1000:.2f} km"
world["checks"] = [
    {
        "claim": "PowerPyx measures the map at 7.65 km² (2.95 mi²) in total, about 20% of it water, so about 6.4 km² of land; north half 3.7 km × 1.4 km, south half 1.9 km × 1.3 km",
        "source": "https://www.powerpyx.com/hogwarts-legacy-full-world-map-revealed/",
        "measured": f"land {land_km2:.2f} km² ({land_km2 / 2.589988:.2f} mi², validate.mjs); playable footprint incl. lakes and sea {foot_km2:.1f} km²; extent {ext}",
    },
    {
        "claim": "Twinfinite gives a very rough estimate of around 5 mi² (about 13 km²)",
        "source": "https://twinfinite.net/guides/how-big-hogwarts-legacy-map-size-measured/",
        "measured": f"land {land_km2 / 2.589988:.2f} mi², footprint {foot_km2 / 2.589988:.2f} mi²: Twinfinite's figure is about {5 / (foot_km2 / 2.589988):.1f}× the footprint",
    },
    {
        "claim": "Unreal Engine units are centimetres; hogwarts.gg, a separate fan map, places the game's overland map texture (T_Map_OverlandPaper_D) on a 705,600-unit (7.06 km) square",
        "source": "https://github.com/glazk0/hogwarts.gg/blob/main/ui/map/HogwartsMap.tsx",
        "measured": "read by eye, the two offshore islands sit within about 40 m of the same game coordinates in the hogwarts.gg texture and the th.gl tiles, so the two registrations agree; Hogwarts castle traces at about 300 m × 370 m, inside the game's 441 m Hogwarts minimap square",
    },
]
print(json.dumps(world["checks"], ensure_ascii=False, indent=1))
json.dump(world, open(OUT, "w"), ensure_ascii=False, separators=(",", ":"))
print("wrote", os.path.normpath(OUT), "places", len(places), "labels", len(labels))
