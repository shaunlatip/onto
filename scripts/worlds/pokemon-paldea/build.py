"""Build data/worlds-src/pokemon-paldea.json.

Inputs (downloaded to /tmp/onto-worlds/pokemon-paldea/raw/):
  git clone https://github.com/Manu098vm/Tera-Finder   (GPL-3.0)
    TeraFinder.Plugins/Resources/paldea.jpg        1024 px in-game map
    TeraFinder.Core/Resources/raid_default/paldea_locations.json
  git clone https://github.com/LegoFigure11/RaidCrawler (GPL-3.0)
    RaidCrawler.Core/Structures/MapMagic.cs   image <-> game transform

Game -> image (both tools): px = x * W / 5000, py = (z + 5500) * W / 5000.
So the map image spans game x 0..5000 and z -5500..-500. z grows south.
We take 1 game unit = 1 m (see scale.basis), east = x, north = -z.

Usage: python3 -I scripts/worlds/pokemon-paldea/build.py
"""
import json
import os
import sys

import numpy as np
from PIL import Image
from scipy import ndimage
from scipy.spatial import cKDTree
from skimage.draw import polygon as draw_polygon

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import raster_vector as rv  # noqa: E402

RAW = "/tmp/onto-worlds/pokemon-paldea/raw"
IMG = RAW + "/Tera-Finder/TeraFinder.Plugins/Resources/paldea.jpg"
DENS = RAW + "/Tera-Finder/TeraFinder.Core/Resources/raid_default/paldea_locations.json"
OUT = os.path.join(HERE, "../../../data/worlds-src/pokemon-paldea.json")
PINS = os.path.join(HERE, "itemaps-pins.json")

UP = 2  # trace at 2x so the coast isn't stair-stepped
src = Image.open(IMG).convert("RGB")
W0 = src.size[0]
img = np.asarray(src.resize((W0 * UP, W0 * UP), Image.BICUBIC)).astype(float)
H, W = img.shape[:2]
U = 5000.0 / W  # game units (= m) per traced pixel


def to_m(x, y):
    return x * U, 5500.0 - y * U


def game_to_img(gx, gz):
    return gx / U, (gz + 5500.0) / U


def cdist(ref):
    return np.sqrt(((img - np.array(ref, float)) ** 2).sum(-1))


# ---- water / land ----------------------------------------------------------
water = np.minimum.reduce([cdist(c) for c in [(85, 149, 164), (58, 112, 136), (67, 121, 145), (100, 157, 168)]]) < 30
water = ndimage.binary_opening(water, rv.disk(1))
broad = ndimage.binary_opening(water, rv.disk(4 * UP))  # drop rivers < ~40 m wide
lab, n = ndimage.label(broad)
edge = set(np.unique(np.concatenate([lab[0], lab[-1], lab[:, 0], lab[:, -1]]))) - {0}
sea = np.isin(lab, list(edge))
sea = water & ndimage.binary_dilation(sea, rv.disk(3 * UP)) | sea
land_all = ~sea
lab, n = ndimage.label(land_all, structure=rv.EIGHT)
sizes = ndimage.sum(land_all, lab, range(1, n + 1))
land_all = np.isin(lab, [i + 1 for i, s in enumerate(sizes) if s >= 40 * UP * UP])

# inland lakes: broad water not connected to the sea, big enough to matter
lab, n = ndimage.label(broad & land_all)
sizes = ndimage.sum(broad, lab, range(1, n + 1))
lakes = np.isin(lab, [i + 1 for i, s in enumerate(sizes) if s >= 500 * UP * UP])
lakes = water & ndimage.binary_dilation(lakes, rv.disk(2 * UP)) & land_all
land = land_all & ~lakes

# ---- raid dens: registration check + area seeds -----------------------------
dens = json.load(open(DENS))
pts, areas = [], []
for key, (gx, gy, gz) in dens.items():
    a = int(key.split("-")[0])
    px, py = game_to_img(gx, gz)
    pts.append((py, px))
    areas.append(a)
pts = np.array(pts)
on = [land_all[min(H - 1, int(r)), min(W - 1, int(c))] for r, c in pts]
dsea = ndimage.distance_transform_edt(~land_all) * U
off_max = max([dsea[min(H - 1, int(r)), min(W - 1, int(c))] for r, c in pts] + [0])
print(f"dens on land: {sum(on)}/{len(on)}, worst offshore {off_max:.0f} m")

AREA = {
    1: ("South Province (Area One)", "South Province"),
    4: ("South Province (Area Two)", "South Province"),
    8: ("South Province (Area Three)", "South Province"),
    5: ("South Province (Area Four)", "South Province"),
    7: ("South Province (Area Five)", "South Province"),
    6: ("South Province (Area Six)", "South Province"),
    9: ("West Province (Area One)", "West Province"),
    11: ("West Province (Area Two)", "West Province"),
    12: ("West Province (Area Three)", "West Province"),
    10: ("Asado Desert", "West Province"),
    15: ("East Province (Area One)", "East Province"),
    16: ("East Province (Area Two)", "East Province"),
    14: ("East Province (Area Three)", "East Province"),
    13: ("Tagtree Thicket", "East Province"),
    21: ("North Province (Area One)", "North Province"),
    22: ("North Province (Area Two)", "North Province"),
    20: ("North Province (Area Three)", "North Province"),
    17: ("Glaseado Mountain", "North Province"),  # area17 + area19 are both Glaseado Mountain in game text
    19: ("Glaseado Mountain", "North Province"),
    18: ("Casseroya Lake", "North Province"),
}
KIND = {"Asado Desert": "desert", "Tagtree Thicket": "forest", "Glaseado Mountain": "mountain", "Casseroya Lake": "lake"}
names = sorted({v[0] for v in AREA.values()})
name_id = {nm: i + 1 for i, nm in enumerate(names)}
MESA = len(names) + 1
CRATER = len(names) + 2

# Pins (itemaps units) -> 1024 px map via an affine fit on town landmarks.
pj = json.load(open(PINS))
pin = {p[0]: p for p in pj["pins"]}
A, B = [], []
for nm, (ix, iy) in pj["landmarks"].items():
    _, _, ux, uy = pin[nm]
    A.append([ux, uy, 1.0])
    B.append([ix, iy])
A, B = np.array(A), np.array(B)
coef, *_ = np.linalg.lstsq(A, B, rcond=None)
res = np.sqrt(((A @ coef - B) ** 2).sum(1))
print("pin fit residual px (1024 map):", np.round(res, 1), "scale", np.round(coef[:2], 3).tolist())


def pin_img(nm):
    ix, iy = np.array([*pin[nm][2:], 1.0]) @ coef
    return ix * UP, iy * UP  # traced-image x, y


# Raid dens leave holes in some areas (no dens around Los Platos, for one).
# Add anchor seeds for towns whose area Bulbapedia states.
ANCHORS = [("Los Platos", 1), ("Cabo Poco", 1), ("Poco Path", 1), ("Poco Path Lighthouse", 1),
           ("Inlet Grotto", 1), ("Cortondo", 4), ("Alfornada", 6), ("Porto Marinada", 11),
           ("Montenevera", 19), ("Zapapico", 14)]
extra_pts, extra_areas = [], []
for nm, a in ANCHORS:
    x, y = pin_img(nm)
    extra_pts.append((y, x))
    extra_areas.append(a)
# road from Los Platos to the Mesagoza (South) Pokémon Center
(lx, ly), (mx, my) = pin_img("Los Platos"), pin_img("Mesagoza")
for t in (0.35, 0.6):
    extra_pts.append((ly + (my - ly) * t, lx + (mx - lx) * t))
    extra_areas.append(1)
pts = np.concatenate([pts, np.array(extra_pts)])
areas = areas + extra_areas

assign = land_all.copy()
tree = cKDTree(pts)
rr, cc = np.nonzero(assign)
_, idx = tree.query(np.stack([rr, cc], 1))
L = np.zeros((H, W), np.int32)
L[rr, cc] = [name_id[AREA[areas[i]][0]] for i in idx]

# the lake itself belongs to the Casseroya Lake area
lab, n = ndimage.label(lakes)
sizes = ndimage.sum(lakes, lab, range(1, n + 1))
casseroya = ndimage.binary_fill_holes(lab == (np.argmax(sizes) + 1))
L[casseroya & assign] = name_id["Casseroya Lake"]

# Great Crater of Paldea: the hatched crater floor plus ~60 m of inner rim
crater = np.minimum(cdist((92, 99, 109)), cdist((104, 112, 123))) < 22
crater = ndimage.binary_closing(crater, rv.disk(3 * UP))
lab, n = ndimage.label(crater)
sizes = ndimage.sum(crater, lab, range(1, n + 1))
crater = ndimage.binary_fill_holes(lab == (np.argmax(sizes) + 1))
crater = ndimage.binary_dilation(crater, rv.disk(12 * UP)) & assign
L[crater] = CRATER

# Mesagoza: the walled city inside its moat plus the academy hill, traced by
# hand from the 1024 px map (image px, x/y).
mesa_px = [(467, 722), (480, 711), (500, 711), (514, 720), (520, 738), (535, 747), (545, 768),
           (540, 793), (522, 809), (496, 815), (470, 812), (452, 800), (445, 781), (450, 760), (463, 745), (462, 732)]
r_, c_ = draw_polygon([p[1] * UP for p in mesa_px], [p[0] * UP for p in mesa_px], (H, W))
m = np.zeros((H, W), bool)
m[r_, c_] = True
L[m & assign] = MESA
all_names = names + ["Mesagoza", "Great Crater of Paldea"]

# light mode filter so Voronoi seams don't leave slivers
def tidy(mask):
    mask = ndimage.binary_opening(mask, rv.disk(2 * UP))
    return mask

rv.SIGMA = 0.8
TOL = 0.9  # px at 2x, ~2 m
features = []
label_feats = []


def place(mask, name, kind, parent=None, approx=True, aliases=None, rank=2, label=True):
    polys = rv.mask_to_polygons(mask, to_m, tol=TOL, min_px=60 * UP * UP, min_hole_px=200 * UP * UP)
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
    features.append({"type": "Feature", "properties": props, "geometry": g})
    if label:
        r, c = rv.interior_point(mask & land)
        x, y = to_m(c + 0.5, r + 0.5)
        lk = "mountain" if kind == "mountain" else ("water" if kind == "lake" and not land[r, c] else "region")
        label_feats.append(pt(name, lk, rank, x, y))


def pt(name, kind, rank, x, y):
    return {"type": "Feature", "properties": {"name": name, "kind": kind, "rank": rank},
            "geometry": {"type": "Point", "coordinates": [int(round(x)), int(round(y))]}}


ALIAS = {
    "Casseroya Lake": ["Lake Casseroya"],
    "Glaseado Mountain": ["Glaseado", "Dalizapa Passage"],
    "Asado Desert": ["Asado"],
}
for nm in names:
    _, prov = next(v for v in AREA.values() if v[0] == nm)
    kind = KIND.get(nm, "district")
    al = list(ALIAS.get(nm, []))
    if "(Area" in nm:
        word = nm.split("(Area ")[1].rstrip(")")
        num = {"One": 1, "Two": 2, "Three": 3, "Four": 4, "Five": 5, "Six": 6}[word]
        al.append(f"{prov} Area {num}")
    place(tidy(L == name_id[nm]), nm, kind, parent=prov, aliases=al or None, rank=3 if "(Area" in nm else 2,
          label=nm != "Casseroya Lake")  # the lake gets a water label below

for prov in ["South Province", "West Province", "East Province", "North Province"]:
    ids = [name_id[v[0]] for v in AREA.values() if v[1] == prov]
    place(tidy(np.isin(L, ids)), prov, "region", aliases=[prov.replace(" Province", " Paldea")], rank=1, label=True)

place(L == MESA, "Mesagoza", "city", aliases=["Naranja Academy", "Uva Academy"], rank=1, label=False)
place(tidy(L == CRATER), "Great Crater of Paldea", "region", aliases=["Area Zero", "Great Crater"], rank=1)

# Casseroya Lake water body (traced, not reconstructed)
water_feats = []
lp = rv.mask_to_polygons(lakes, to_m, tol=TOL, min_px=500 * UP * UP)
for poly in lp:
    water_feats.append({"type": "Feature", "properties": {"name": "lake"}, "geometry": {"type": "Polygon", "coordinates": poly}})

# ---- land ---------------------------------------------------------------
land_polys = rv.mask_to_polygons(land, to_m, tol=TOL, min_px=40 * UP * UP, min_hole_px=500 * UP * UP)
land_polys.sort(key=lambda p: -abs(rv.ring_area(p[0])))
land_feats = [{"type": "Feature", "properties": {"name": "Paldea"}, "geometry": rv.geometry(land_polys)}]

# ---- labels from itemaps pins ---------------------------------------------
RANK = {"City": 1, "Site": 3, "Shrine": 3, "Base": 4, "Titan": 4, "Gym": 4}
SKIP = {"Your House", "Nemona's House", "Larry's gym", "Brassius", "Katy's gym", "Iron Treads", "Area Zero",
        "Naranja/ Uva Academy", "Lake Casseroya", "Tagtree Thicket", "the flooded tower"}
RENAME = {"Pokemon League": "Pokémon League"}
for nm, kind, ux, uy in pj["pins"]:
    if nm in SKIP:
        continue
    ix, iy = np.array([ux, uy, 1.0]) @ coef
    x, y = to_m((ix) * UP, (iy) * UP)
    lk = "city" if nm == "Mesagoza" else ("town" if kind == "City" else "landmark")
    if nm == "Paldea's Highest Peak":
        lk = "mountain"
    label_feats.append(pt(RENAME.get(nm, nm), lk, RANK[kind], x, y))
ix, iy = np.array([*pin["Naranja/ Uva Academy"][2:], 1.0]) @ coef
label_feats.append(pt("Naranja Academy", "landmark", 2, *to_m(ix * UP, iy * UP)))
for nm, (ix, iy) in {"West Paldean Sea": (25, 640), "South Paldean Sea": (330, 1000), "East Paldean Sea": (985, 760),
                      "North Paldean Sea": (640, 45)}.items():
    label_feats.append(pt(nm, "water", 2, *to_m(ix * UP, iy * UP)))
r, c = rv.interior_point(lakes)
label_feats.append(pt("Casseroya Lake", "water", 2, *to_m(c + 0.5, r + 0.5)))

# coastal pins (lighthouses, Cabo Poco) can sit a few meters offshore after
# the affine fit; snap non-water labels to the nearest land pixel.
land_in = ndimage.binary_erosion(land, rv.disk(2))  # stay clear of the simplified coast
_, (nr, nc) = ndimage.distance_transform_edt(~land_in, return_indices=True)
for f in label_feats:
    if f["properties"]["kind"] == "water":
        continue
    x, y = f["geometry"]["coordinates"]
    c, r = int(x / U), int((5500.0 - y) / U)
    if not land_in[r, c]:
        r2, c2 = nr[r, c], nc[r, c]
        moved = ((r2 - r) ** 2 + (c2 - c) ** 2) ** 0.5 * U
        x2, y2 = to_m(c2 + 0.5, r2 + 0.5)
        f["geometry"]["coordinates"] = [int(round(x2)), int(round(y2))]
        print(f"snapped {f['properties']['name']} {moved:.0f} m onto land")

world = {
    "id": "pokemon-paldea",
    "name": "Paldea",
    "franchise": "Pokémon Scarlet and Violet",
    "franchiseShort": "Pokémon",
    "scale": {
        "basis": (
            "Coastline vectorized from the in-game map image shipped with Tera-Finder, registered to game "
            "coordinates with the RaidCrawler/Tera-Finder transform (the 1024 px image spans 5,000 game units "
            "on each side) and checked against 300 datamined Tera Raid den positions. One game unit is taken as "
            "one meter: no official unit exists, but an independent Pokédex-height measurement of the map "
            "(Sunowaddle, 2022) puts the map 8-10% wider per side than this, which fits 1 unit = 1 m given that "
            "method's error. Region outlines are reconstructed (nearest raid den per area), not game data."
        ),
        "confidence": "medium",
    },
    "checks": [],
    "sources": [
        {"label": "Tera-Finder (Manu098vm): Paldea map image and Tera Raid den coordinates", "href": "https://github.com/Manu098vm/Tera-Finder", "license": "GPL-3.0 (code); map art © Nintendo / Creatures / GAME FREAK"},
        {"label": "RaidCrawler (LegoFigure11): game-to-map transform (MapMagic.cs) and raid area names", "href": "https://github.com/LegoFigure11/RaidCrawler", "license": "GPL-3.0"},
        {"label": "Area ID to location names (sora10pls randomizer gist)", "href": "https://gist.github.com/sora10pls/07d69600241f3a47959b802560ab8900"},
        {"label": "itemaps: Pokémon Scarlet and Violet pin index (town and landmark positions)", "href": "https://itemaps.com/maps/pokemon-scarlet-violet"},
    ],
    "land": land_feats,
    "water": water_feats,
    "places": features,
    "labels": label_feats,
}

def poly_area(polys):
    return sum(abs(rv.ring_area(p[0])) - sum(abs(rv.ring_area(h)) for h in p[1:]) for p in polys)


land_km2 = poly_area(land_polys) / 1e6
allx = [x for p in land_polys for x, _ in p[0]]
ally = [y for p in land_polys for _, y in p[0]]
wx, wy = (max(allx) - min(allx)) / 1000, (max(ally) - min(ally)) / 1000
world["checks"] = [
    {
        "claim": "Sunowaddle (Reddit) scaled the map from Pokédex heights of Pokémon on the first battle court: 5,070.52 m wide × 4,715.58 m long, 23.91 km² (the bounding rectangle)",
        "source": "https://www.reddit.com/r/TruePokemon/comments/z81g54/how_i_measured_the_size_of_scarlet_and_violet_in/",
        "measured": f"land extent {wx:.2f} km × {wy:.2f} km (bounding rectangle {wx * wy:.1f} km², {wx / 5.07052 - 1:+.0%} and {wy / 4.71558 - 1:+.0%} per side); land area {land_km2:.2f} km² (validate.mjs)",
    },
    {
        "claim": "KnowGamePlay puts Paldea at roughly 30 km² of terrain (no method given)",
        "source": "https://knowgameplay.blog/pokemon-game-biggest-region-ranked",
        "measured": f"land {land_km2:.2f} km²; even the whole 5 km × 5 km map frame including sea is 25 km², so this figure looks like an overstatement",
    },
    {
        "claim": "Tera-Finder's 300 datamined Tera Raid den positions (game coordinates) should fall on land when drawn with the same transform",
        "source": "https://github.com/Manu098vm/Tera-Finder/blob/main/TeraFinder.Core/Resources/raid_default/paldea_locations.json",
        "measured": f"{sum(on)}/{len(on)} dens fall on traced land; the other {len(on) - sum(on)} are at most {off_max:.0f} m offshore",
    },
]
print(json.dumps(world["checks"], ensure_ascii=False, indent=1))
json.dump(world, open(OUT, "w"), ensure_ascii=False, separators=(",", ":"))
print("wrote", os.path.normpath(OUT), "places", len(features), "labels", len(label_feats))
