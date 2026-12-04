"""Build a Hyrule world source file (BOTW or TOTK) from objmap game_files.

Usage:
  python3 -I scripts/worlds/hyrule-botw/build_hyrule.py botw <raw gf dir> <out.json> [debug dir]
  python3 -I scripts/worlds/hyrule-botw/build_hyrule.py totk <raw gf dir> <out.json> [debug dir] --botw-gf <botw raw gf dir>

Inputs, downloaded with curl into /tmp/onto-worlds/<id>/raw/gf/ from
https://objmap.zeldamods.org/game_files/ (BOTW) and
https://objmap-totk.zeldamods.org/game_files/ (TOTK), same relative paths
(static.json is map_summary/MainField/static.json; text/ files are
text/StaticMsg/*.json):
  BOTW: maptex/base.png, ecosystem/MapTower.json, ecosystem/FieldMapArea.json,
        area_data.json, map_summary static.json, text/LocationMarker.json,
        objmap repo castle.json is not needed.
  TOTK: maptex/ground_z4.png (stitched by ../hyrule-totk/fetch_tiles.py),
        ecosystem/MapTower.json, ecosystem/Ground.json, area_data.json,
        static.json, text/LocationMarker.json. The BOTW static.json is read
        only to borrow marker types (water/mountain/...) for shared IDs.
"""
import json
import os
import sys
from collections import defaultdict
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage as ndi
from skimage import morphology

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import hyrule_lib as L  # noqa: E402

mode = sys.argv[1]
gf = Path(sys.argv[2])
out_path = Path(sys.argv[3])
debug = Path(sys.argv[4]) if len(sys.argv) > 4 and not sys.argv[4].startswith("--") else None
botw_gf = None
if "--botw-gf" in sys.argv:
    botw_gf = Path(sys.argv[sys.argv.index("--botw-gf") + 1])
assert mode in ("botw", "totk")

msg = json.loads((gf / "text/LocationMarker.json").read_text())
static = json.loads((gf / "static.json").read_text())["markers"]

# ------------------------------------------------------------------ land/sea
tex = gf / ("maptex/base.png" if mode == "botw" else "maptex/ground_z4.png")
rgb = L.load_field_texture(tex)
water = L.water_mask(rgb)
sea = L.sea_mask(rgb)
land = L.clean_land(~sea)
sea = ~land
inland = water & land
inland = morphology.binary_opening(inland, morphology.disk(1))
inland = morphology.remove_small_objects(inland, int(0.01e6 / 16))

land_polys = L.trace(land, tol_px=0.75, min_area_m2=1500)
land_polys.sort(key=lambda p: -abs(L.ring_area(p[0])))
land_geom = L.geometry(land_polys)
land_area = L.geom_area(land_geom)
main_verts = len(land_polys[0][0]) + sum(len(h) for h in land_polys[0][1:])
print(f"land: {len(land_polys)} polygons, {land_area/1e6:.2f} km2, main landmass {main_verts} vertices")

# ------------------------------------------------------------- water bodies
water_marks = []   # (name, x, z) of water-type markers, used to name lakes
for l in static["Location"]:
    mid = l["MessageID"]
    if mode == "botw":
        is_water = l.get("Type", l.get("PointerType")) == 0
    else:
        is_water = False
    if is_water:
        water_marks.append((msg.get(mid, mid).strip(), l["Translate"]["X"], l["Translate"]["Z"]))

botw_types = {}
if mode == "totk" and botw_gf:
    for l in json.loads((botw_gf / "static.json").read_text())["markers"]["Location"]:
        botw_types[l["MessageID"]] = l.get("Type", l.get("PointerType"))
    for l in static["Location"]:
        mid = l["MessageID"]
        if botw_types.get(mid) == 0 or mid in ("LakeHylia",):
            water_marks.append((msg.get(mid, mid).strip(), l["Translate"]["X"], l["Translate"]["Z"]))

lab, n = ndi.label(inland)
water_features = []
water_names_by_comp = defaultdict(list)
for name, x, z in water_marks:
    r, c = L.pixel_of(x, z)
    if lab[r, c]:
        water_names_by_comp[lab[r, c]].append(name)
sizes = ndi.sum(inland, lab, range(1, n + 1)) * 16
for i in range(1, n + 1):
    comp = lab == i
    polys = L.trace(comp, tol_px=1.0, min_area_m2=5000)
    if not polys:
        continue
    names = water_names_by_comp.get(i, [])
    props = {}
    if names:
        # most frequent marker name, first seen wins ties
        props["name"] = max(dict.fromkeys(names), key=names.count)
        if len(set(names)) > 1:
            props["names"] = sorted(set(names))
    props["kind"] = "lake"
    water_features.append(L.feature(L.geometry(polys), **props))
water_features.sort(key=lambda f: -L.geom_area(f["geometry"]))
print(f"water: {len(water_features)} features, {sum(L.geom_area(f['geometry']) for f in water_features)/1e6:.2f} km2")
for f in water_features[:12]:
    print("   ", round(L.geom_area(f["geometry"]) / 1e6, 3), f["properties"].get("name"), f["properties"].get("names", ""))

# ------------------------------------------------------------------ places
places = []
masks = {}


def add_place(name, kind, mask, approx=False, aliases=None, min_area_m2=3000, keep="all"):
    m = mask & land
    if keep == "largest":
        lab_, n_ = ndi.label(m)
        if n_ > 1:
            s = ndi.sum(m, lab_, range(1, n_ + 1))
            m = lab_ == (int(np.argmax(s)) + 1)
    polys = L.trace(m, tol_px=1.0, min_area_m2=min_area_m2)
    if not polys:
        print("  !! empty place", name)
        return
    props = {"name": name, "kind": kind}
    if aliases:
        props["aliases"] = aliases
    if approx:
        props["approx"] = True
    places.append(L.feature(L.geometry(polys), **props))
    masks[name] = m


# tower regions
tower_mask = {}
mt = json.loads((gf / "ecosystem/MapTower.json").read_text())
if mode == "botw":
    # order matches objmap's mapTowerAreas list (MapTower.json data index)
    order = ["Hebra", "Tabantha", "Gerudo Highlands", "Gerudo Wasteland", "Woodland",
             "Central Hyrule", "Great Plateau", "Dueling Peaks", "Lake Tower region",
             "Eldin", "Akkala", "Lanayru", "Hateno", "Faron", "Ridgeland"]
    tower_words = {"Gerudo Highlands": "Gerudo Tower", "Gerudo Wasteland": "Wasteland Tower",
                   "Central Hyrule": "Central Tower", "Lake Tower region": "Lake Tower"}
    for k, geoms in mt.items():
        name = order[int(k)]
        tw = tower_words.get(name, name + " Tower")
        aliases = [tw + " region"]
        if name == "Lake Tower region":
            aliases = ["Lake", "Lake region"]
        m = L.rasterize(geoms)
        tower_mask[name] = m
        # "Lake Tower region" overlaps the geographic Lake Hylia / Faron
        # areas; as a district its border only shows when zoomed in.
        add_place(name, "district" if name == "Lake Tower region" else "region", m, aliases=aliases)
else:
    for k, geoms in mt.items():
        title = geoms[0]["properties"]["title"]
        name = f"{title} Skyview Tower region"
        m = L.rasterize(geoms)
        tower_mask[name] = m
        # Skyview Tower regions overlap the geographic areas: district kind
        # keeps their borders off the world-zoom map.
        add_place(name, "district", m, approx=True, aliases=[f"{title} Skyview Tower", f"{title} tower"])

# field-map areas (game data)
if mode == "botw":
    ad = {a["AreaNumber"]: a for a in json.loads((gf / "area_data.json").read_text())}
    fa = json.loads((gf / "ecosystem/FieldMapArea.json").read_text())
    area_geoms = {int(k): v for k, v in fa.items()}
    area_name = {k: "MapArea_" + ad[k]["Area"] for k in area_geoms}
    area_climate = {k: ad[k]["Climate"] for k in area_geoms}
else:
    ad = json.loads((gf / "area_data.json").read_text())["Ground"]
    gr = json.loads((gf / "ecosystem/Ground.json").read_text())
    area_geoms, area_name, area_climate = {}, {}, {}
    for f in gr["features"]:
        k = f["properties"]["Area"]
        a = ad[str(k)]
        area_geoms[k] = [f["geometry"]]
        area_name[k] = a["Area"].split("/")[-1].split(".")[0]
        area_climate[k] = a.get("Climate")

by_area = defaultdict(list)
for k, gs in area_geoms.items():
    by_area[area_name[k]].extend(gs)

AREA_PLACES = [
    # (MapArea id, kind)
    ("MapArea_CentralHyrule", "region"),
    ("MapArea_HyruleHill", "region"),
    ("MapArea_LanayruWetlands", "region"),
    ("MapArea_LanayruWaterSources", "region"),
    ("MapArea_LiveMountain", "mountain"),
    ("MapArea_EastHateru", "region"),
    ("MapArea_WestHateru", "region"),
    ("MapArea_EldinCanyon", "region"),
    ("MapArea_EldinMountains", "mountain"),
    ("MapArea_HyruleForest", "forest"),
    ("MapArea_TabantaFrontier", "region"),
    ("MapArea_TamulOutback", "region"),
    ("MapArea_TamulPlateau", "region"),
    ("MapArea_FironeGrassland", "region"),
    ("MapArea_HeburaMountains", "mountain"),
    ("MapArea_DeathMountain", "mountain"),
    ("MapArea_GerudoDesert", "desert"),
]
if mode == "totk":
    AREA_PLACES.append(("MapArea_GerudoHighlands", "region"))
existing = {p["properties"]["name"] for p in places}
for aid, kind in AREA_PLACES:
    name = msg[aid].strip()
    if name in existing:
        name = name + " area"
    add_place(name, kind, L.rasterize(by_area[aid]))

# Korok Forest and Lost Woods: single field-map areas (14 = KorogForest
# climate in BOTW, 8 = LostWoodClimate); same ids/polygons in TOTK.
add_place("Korok Forest", "forest", L.rasterize(area_geoms[14]), keep="largest")
add_place("Lost Woods", "forest", L.rasterize(area_geoms[8]), keep="largest")

# Lake Hylia: the lake as drawn on the map. A wide opening cuts the rivers
# that feed it.
lakes = morphology.binary_opening(water & land, morphology.disk(12))
# The Hylia Bridge splits the lake in two on the map; take every opened
# water component that overlaps the game's HyliaLake field-map area.
hylia_area = L.rasterize(by_area["MapArea_HyliaLake"])
lab_l, _ = ndi.label(lakes)
ids = [i for i in np.unique(lab_l[hylia_area & lakes]) if i]
ids = [i for i in ids if ((lab_l == i) & hylia_area).sum() > 0.3 * (lab_l == i).sum()]
hylia = np.isin(lab_l, ids)
lake_polys = L.trace(hylia, tol_px=1.0, min_area_m2=5000)
places.append(L.feature(L.geometry(lake_polys), name="Lake Hylia", kind="lake"))
masks["Lake Hylia"] = hylia
lake_akkala = L.component_at(lakes, 3924, -1497)
if lake_akkala is not None and lake_akkala.sum() * 16 > 0.05e6:
    places.append(L.feature(L.geometry(L.trace(lake_akkala, 1.0, 5000)), name="Lake Akkala", kind="lake"))
    masks["Lake Akkala"] = lake_akkala

# Hyrule Castle: the moat is open to Castle Town on the south side, so the
# grounds are reconstructed as the convex hull of the game's "Hyrule Castle
# Moat" water markers (which sit in the moat all around the castle), minus
# the moat water itself.
from skimage.morphology import convex_hull_image  # noqa: E402
moat_pts = [tr_ for tr_ in ((l["Translate"]["X"], l["Translate"]["Z"]) for l in static["Location"]
                             if l["MessageID"] == "Hyrule_Out")]
hull_seed = np.zeros((L.H, L.W), bool)
for x, z in moat_pts:
    hull_seed[L.pixel_of(x, z)] = True
castle = convex_hull_image(hull_seed) & ~(water & land)
castle = morphology.binary_opening(castle, morphology.disk(2))
castle = L.component_at(castle, -254, -1000)
castle_area = castle.sum() * 16 if castle is not None else 0
print(f"castle: {len(moat_pts)} moat markers")
print(f"castle island: {castle_area/1e6:.3f} km2")
if debug:
    debug.mkdir(parents=True, exist_ok=True)
    img = rgb.astype(np.uint8).copy()
    ov = img.copy()
    ov[sea] = (0, 0, 160)
    ov[inland] = (0, 200, 255)
    ov[hylia] = (255, 0, 255)
    if castle is not None and castle_area < 2e6:
        ov[castle] = (255, 255, 0)
    Image.fromarray(((img * 0.4 + ov * 0.6)).astype(np.uint8)).save(debug / "overlay_full.png")
    Image.fromarray(((img * 0.4 + ov * 0.6)).astype(np.uint8)).resize((1250, 1000)).save(debug / "overlay.png")
    print("debug overlay", debug / "overlay.png")
if not (0.1e6 < castle_area < 1.2e6):
    raise SystemExit("castle moat trace failed; inspect debug image")
castle = ndi.binary_fill_holes(castle)
add_place("Hyrule Castle", "district", castle, approx=True, keep="largest",
          aliases=["Castle"])

# Eventide Island: land component at the Eventide marker
ev = L.component_at(land, 4605, 3647)
add_place("Eventide Island", "island", ev, aliases=["Eventide"])

# parents: tower region with the most overlap
for p in places:
    nm = p["properties"]["name"]
    if nm in tower_mask:
        continue
    m = masks.get(nm)
    if m is None:
        continue
    best, best_n = None, 0
    for tn, tm in tower_mask.items():
        k = int((m & tm).sum())
        if k > best_n:
            best, best_n = tn, k
    if best and best_n > 0.3 * m.sum():
        p["properties"]["parent"] = best

# ------------------------------------------------------------------ labels
labels = []
seen = set()


def add_label(name, kind, rank, x, z, force=False):
    name = name.strip()
    if not name or name in seen:
        return
    seen.add(name)
    if kind != "water":
        # markers just offshore (Lomei Labyrinth Island) snap to the nearest
        # land pixel within 300 m
        r, c = L.pixel_of(x, z)
        if not land[r, c]:
            if dist_to_land[r, c] * L.MPP > 300:
                print("  dropped off-land label", name)
                return
            r, c = near_land[0][r, c], near_land[1][r, c]
            x, y_ = L.px_to_xy(c, r)
            z = -y_
            print("  snapped label to land:", name)
    labels.append(L.point(x, z, name=name, kind=kind, rank=rank))


dist_to_land, near_land = ndi.distance_transform_edt(~land, return_indices=True)


def tr(l):
    t = l["Translate"]
    return t["X"], t["Z"]


SKIP = ("_Sky", "Sky", "MinusField", "Underground", "_Out")
locs = static["Location"]


def surface(l):
    mid = l["MessageID"]
    if any(s in mid for s in SKIP):
        return False
    if mode == "botw":
        return True
    # TOTK: sky islands sit at y > 900, the Depths at y < -200
    y = l["Translate"].get("Y", 0)
    return -200 < y < 900


# rank 1: the eight regions + Hyrule Castle
for l in locs:
    if l["MessageID"].startswith("MapRegion_") and surface(l):
        add_label(msg[l["MessageID"]], "region", 1, *tr(l))
for l in static["Place"]:
    if l["MessageID"] == "HyruleCastle":
        add_label("Hyrule Castle", "landmark", 1, *tr(l))
if "Hyrule Castle" not in seen:
    add_label("Hyrule Castle", "landmark", 1, -254, -1000)

# rank 2: villages, field-map area names
for l in static["Place"]:
    if l.get("Icon") == "Village":
        nm = msg[l["MessageID"]]
        kind = "town" if "Town" in nm or nm == "Lookout Landing" else "village"
        add_label(nm, kind, 2, *tr(l))
MOUNTAIN_AREAS = {"MapArea_DeathMountain", "MapArea_EldinMountains", "MapArea_HeburaMountains",
                  "MapArea_LiveMountain"}
WATER_AREAS = {"MapArea_FironeSea", "MapArea_HateruSea", "MapArea_LanayruSea", "MapArea_TamulSea",
               "MapArea_HyliaLake"}
for l in locs:
    mid = l["MessageID"]
    if mid.startswith("MapArea_") and surface(l):
        kind = "water" if mid in WATER_AREAS else "mountain" if mid in MOUNTAIN_AREAS else "region"
        add_label(msg[mid], kind, 2, *tr(l))
for l in locs:
    if l["MessageID"] == "HopesPlateau":
        add_label("Great Plateau", "region", 2, *tr(l))

# rank 3: towers, stables, labs, checkpoints, landmarks, big lakes
for l in static["Tower"]:
    nm = msg.get(l["MessageID"], l["MessageID"])
    add_label(nm, "landmark", 3, *tr(l))
for l in static["Place"]:
    if l.get("Icon") == "Hatago":
        nm = msg[l["MessageID"]]
        if nm == "Mini Stable":
            continue
        add_label(nm, "landmark", 3, *tr(l))
for l in static.get("Labo", []):
    add_label(msg[l["MessageID"]], "landmark", 3, *tr(l))
for l in static["Place"]:
    if l.get("Icon") in ("CheckPoint",):
        add_label(msg[l["MessageID"]], "landmark", 3, *tr(l))

LANDMARKS = [
    "Cohorint", "LostForest", "CastleTownMark", "SaihokuCastle", "NantanCastle", "LomeiIslands",
    "KingValley", "SouthGerudoLegacy", "Oasis", "SnowStatue", "ZoraBridge", "TabantaBridge",
    "GerudoFossil", "HeburaFossil", "AkkareZhai", "TimesShrine", "AncientTimeShrine",
    "KaturaCastle", "RonronCity", "ShinyarkiVillage", "HateruFort", "EastShrine", "TwinsMountain",
    "Assassin", "HyruleTemple", "PeridoBarrier", "DragonMarsh", "TabantaCrater",
    "LightningPlateau", "WetGarrison", "CentralExchange", "BigTree", "PostTownRuin",
    "GoronBridge", "Zora_Belvedere", "TabantaVillage", "HyruleLabo", "MarritaExchange",
]
for mid in LANDMARKS:
    for l in locs:
        if l["MessageID"] == mid and surface(l) and msg.get(mid):
            t = l.get("Type", l.get("PointerType")) if mode == "botw" else botw_types.get(mid)
            add_label(msg[mid], "mountain" if t == 7 else "landmark", 3, *tr(l))
            break
for f in water_features:
    nm = f["properties"].get("name")
    if nm and L.geom_area(f["geometry"]) > 0.08e6:
        # place the label at the marker inside this feature
        for name, x, z in water_marks:
            if name == nm:
                add_label(nm, "water", 3, x, z)
                break

# rank 4: mountains (BOTW marker type 7) and TOTK chasms
for l in locs:
    mid = l["MessageID"]
    t = l.get("Type", l.get("PointerType")) if mode == "botw" else botw_types.get(mid)
    sl = l.get("ShowLevel")
    if t == 7 and surface(l) and (mode == "totk" or sl in (2, 4)):
        add_label(msg.get(mid, mid), "mountain", 4, *tr(l))
if mode == "totk":
    for l in static.get("Chasm", []):
        add_label(msg[l["MessageID"]], "landmark", 4, *tr(l))
    # a few sky landmarks, placed over the ground they float above
    for mid in ["BeginningIsland", "ZonauThunderSkyIsland", "Rito_SkyHighIsland"]:
        for l in locs:
            if l["MessageID"] == mid:
                add_label(msg[mid] + " (sky)", "landmark", 3, *tr(l))
                break

while len(labels) > 200:  # spec: 30-200 labels; drop trailing rank-4 ones
    k = max(i for i, l in enumerate(labels) if l["properties"]["rank"] == 4)
    labels.pop(k)
print(f"labels: {len(labels)}", {r: sum(1 for l in labels if l['properties']['rank'] == r) for r in (1, 2, 3, 4)})

# ------------------------------------------------------------------ output
xs = [pt[0] for p in land_polys for pt in p[0]]
ys = [pt[1] for p in land_polys for pt in p[0]]
tower_total = sum(float(m.sum()) for m in tower_mask.values()) * 16 / 1e6
area_total = sum(L.geom_area(g) for gs in area_geoms.values() for g in gs) / 1e6
nums = {
    "land_km2": f"{land_area/1e6:.2f}",
    "land_mi2": f"{land_area/2.589988e6:.2f}",
    "extent": f"{(max(xs)-min(xs))/1000:.2f} km × {(max(ys)-min(ys))/1000:.2f} km",
    "towers_total": f"{tower_total:.1f}",
    "areas_total": f"{area_total:.1f}",
    "sea_km2": f"{80 - land_area/1e6:.2f}",
}
print(nums)
meta = {}
if "--meta" in sys.argv:
    meta = json.loads(Path(sys.argv[sys.argv.index("--meta") + 1]).read_text())
    for c in meta.get("checks", []):
        c["measured"] = c["measured"].format(**nums)
world = dict(meta)
world.update({
    "land": [L.feature(land_geom, name="Hyrule")],
    "water": water_features,
    "places": places,
    "labels": labels,
})
stats = {
    "land_km2": land_area / 1e6,
    "main_verts": main_verts,
    "places": {p["properties"]["name"]: L.geom_area(p["geometry"]) / 1e6 for p in places},
}
L.save(world, out_path)
if debug:
    (debug / "stats.json").write_text(json.dumps(stats, indent=1))
print("wrote", out_path)
