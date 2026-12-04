"""Build data/worlds-src/gta5-san-andreas.json.

Inputs (downloaded into <rawdir>, see fetch_tiles.py and README notes in
the output's `sources`):
  satelite_z4.png   GTA V in-game satellite map, 4096 px (VIRUXE/gtav-map-tiles)
  zones.json        popzone boxes (DurtyFree/gta-v-data-dumps)

Method:
  1. Classify water by colour on the satellite map; the ocean is the water
     connected to the image border, inland lakes are kept separately.
  2. Georeference with the affine fit from calibrate_fit.py (game units are
     meters, so game x/y go straight into the file).
  3. Places: rasterise the game's popzone boxes (smallest box wins, as the
     game's zone lookup does), clip to land, trace.

Usage: python3 -I build.py <rawdir> <out.json> [--explore]
"""
import json
import os
import sys

import numpy as np
from scipy import ndimage
from skimage.morphology import disk

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import FIT, load_rgb, to_game, to_px, water_mask  # noqa: E402
from geom import label_point, mask_to_polygons, polygons_to_geometry, ring_area  # noqa: E402

raw, out = sys.argv[1], sys.argv[2]
EXPLORE = "--explore" in sys.argv
Z = 4
N = 4096
MPP = 1 / (FIT[0] * 2 ** Z)  # meters per pixel, ~3.03
PX_M2 = MPP * (1 / (-FIT[2] * 2 ** Z))


def to_xy(cols, rows):
    # pixel centres: pixel (c, r) covers [c, c+1); contour coords are centres
    return to_game(np.asarray(cols) + 0.5, np.asarray(rows) + 0.5, Z, *FIT)


def km2(px):
    return px * PX_M2 / 1e6


# --- 1. land / water ------------------------------------------------------
sat = load_rgb(os.path.join(raw, "satelite_z4.png"))
wm = water_mask(sat)
wm = ndimage.median_filter(wm.astype(np.uint8), size=5).astype(bool)

# Ocean: water connected to the border. Open first so narrow rivers do not
# carry the ocean inland, then let it grow back to the true shoreline.
opened = ndimage.binary_opening(wm, structure=disk(6))
lab, n = ndimage.label(opened)
border = np.unique(np.concatenate([lab[0], lab[-1], lab[:, 0], lab[:, -1]]))
seed = np.isin(lab, border[border > 0])
ocean = seed | (ndimage.binary_dilation(seed, structure=disk(8)) & wm)
land_all = ~ocean
# drop specks of land (surf foam, buoys); keep rocks/islets over ~5,000 m²
lab, n = ndimage.label(land_all)
sizes = ndimage.sum(land_all, lab, index=np.arange(1, n + 1))
keep = np.zeros(n + 1, bool)
keep[1:] = sizes >= 5000 / PX_M2
land_all = keep[lab]

# Inland water bodies
inland = wm & land_all
inland = ndimage.binary_opening(inland, structure=disk(2))
lab, n = ndimage.label(inland)
sizes = ndimage.sum(inland, lab, index=np.arange(1, n + 1))

# --- zones raster -----------------------------------------------------------
zones = json.load(open(os.path.join(raw, "zones.json")))
SKIP = {"BradT", "Oceana", "OCEANA", "IsHeistZone", "Prol", "CalafB"}
boxes = []
for zi, z in enumerate(zones):
    if z["Name"] in SKIP:
        continue
    for b in z["Bounds"]:
        x0, y0 = b["Minimum"]["X"], b["Minimum"]["Y"]
        x1, y1 = b["Maximum"]["X"], b["Maximum"]["Y"]
        boxes.append(((x1 - x0) * (y1 - y0), zi, x0, y0, x1, y1))
boxes.sort(key=lambda t: -t[0])
owner = np.full((N, N), -1, np.int16)
for _, zi, x0, y0, x1, y1 in boxes:
    c0, r1 = to_px(x0, y0, Z, *FIT)
    c1, r0 = to_px(x1, y1, Z, *FIT)
    c0, c1 = int(np.clip(round(float(c0)), 0, N)), int(np.clip(round(float(c1)), 0, N))
    r0, r1 = int(np.clip(round(float(r0)), 0, N)), int(np.clip(round(float(r1)), 0, N))
    owner[r0:r1, c0:c1] = zi
zname = [z["Name"] for z in zones]

lakes = []
for i in np.argsort(-sizes):
    a = km2(sizes[i])
    if a < 0.03:
        break
    m = lab == i + 1
    ow = owner[m]
    ow = ow[ow >= 0]
    top = zname[np.bincount(ow).argmax()] if len(ow) else "-"
    r, c = label_point(m)
    x, y = to_xy(c, r)
    lakes.append((m, a, top, float(x), float(y)))
    if EXPLORE:
        print("lake %.3f km² zone=%s at (%.0f, %.0f)" % (a, top, x, y))

# Named inland waters, keyed by the zone they sit in.
LAKE_NAMES = {
    "Alamo": "Alamo Sea",
    "LAct": "Land Act Reservoir",
    "CHIL": "Lake Vinewood",
}
named_lakes = []
for m, a, top, x, y in lakes:
    if top in LAKE_NAMES and not any(nm == LAKE_NAMES[top] for nm, *_ in named_lakes):
        named_lakes.append((LAKE_NAMES[top], m, a, x, y))
lake_mask = np.zeros((N, N), bool)
for _, m, *_ in named_lakes:
    lake_mask |= m
land = land_all & ~lake_mask

if EXPLORE:
    print("land_all %.2f km², land (minus lakes) %.2f km²" % (km2(land_all.sum()), km2(land.sum())))
    for nm, m, a, x, y in named_lakes:
        print("named lake", nm, "%.2f km²" % a)
    from PIL import Image
    dbg = np.zeros((N, N, 3), np.uint8)
    dbg[land_all] = (90, 160, 90)
    dbg[ocean] = (20, 40, 120)
    dbg[wm & land_all] = (0, 200, 255)
    dbg[lake_mask] = (255, 0, 255)
    Image.fromarray(dbg).save(os.path.join(os.path.dirname(out), "debug_mask.png"))
    sys.exit(0)

# --- 2. land polygons ---------------------------------------------------------
land_polys = mask_to_polygons(land, to_xy, tol=1.2, min_px=5000 / PX_M2,
                              min_hole_px=0.08e6 / PX_M2)
land_polys.sort(key=lambda p: -abs(ring_area(np.array(p[0], float))))
land_feats = [{"type": "Feature", "properties": {"name": "San Andreas"},
               "geometry": polygons_to_geometry(land_polys)}]

water_feats = []
for nm, m, a, x, y in named_lakes:
    polys = mask_to_polygons(m, to_xy, tol=1.2, min_px=200, min_hole_px=1e9)
    water_feats.append({"type": "Feature", "properties": {"name": nm, "kind": "lake"},
                        "geometry": polygons_to_geometry(polys)})

# --- 3. places ------------------------------------------------------------------
BLAINE = {"Alamo", "ArmyB", "BradP", "BradT", "CalafB", "CANNY", "CCreak", "CMSW",
          "Desrt", "ELGorL", "Galfish", "GrapeS", "Harmo", "HumLab", "Jail", "Lago",
          "LAGO", "MTChil", "MTGordo", "MTJose", "NCHU", "PalCov", "Paleto", "PalFor",
          "Palmpow", "ProcoB", "RTRAK", "SanChia", "Sandy", "Slab", "WindF", "Zancudo"}
LS_CITY = {"AirP", "Alta", "Banning", "Beach", "Burton", "ChamH", "CHIL", "Cypre",
           "Davis", "Delbe", "DeLBe", "DelPe", "DelSol", "Downt", "DTVine", "East_V",
           "EBuro", "Elysian", "Golf", "Hawick", "Hors", "Koreat", "LegSqu", "LMesa",
           "LosPuer", "Mirr", "Morn", "Movie", "Murri", "PBluff", "PBOX", "RANCHO",
           "RGLEN", "Richm", "Rockf", "SKID", "Stad", "STRAW", "Termina", "TEXTI",
           "VCana", "Vesp", "Vine", "WVine", "ZP_ORT", "zQ_UAR", "Observ", "Galli"}

# (place name, kind, zone codes, parent, aliases)
PLACES = [
    ("Los Santos International Airport", "district", ["AirP"], "Los Santos", ["LSIA"]),
    ("Alta", "district", ["Alta"], "Los Santos", []),
    ("Banning", "district", ["Banning"], "Los Santos", []),
    ("Burton", "district", ["Burton"], "Los Santos", []),
    ("Chamberlain Hills", "district", ["ChamH"], "Los Santos", []),
    ("Cypress Flats", "district", ["Cypre"], "Los Santos", []),
    ("Davis", "district", ["Davis"], "Los Santos", []),
    ("Del Perro", "district", ["DelPe"], "Los Santos", []),
    ("Del Perro Beach", "district", ["Delbe", "DeLBe"], "Los Santos", []),
    # The game's own "Downtown", "Vinewood" and "Vespucci" popzones are thin
    # strips; the map labels these names over wider areas, so those three
    # places group neighbouring zones (approx).
    ("Downtown", "district", ["Downt", "PBOX", "LegSqu", "SKID", "TEXTI"], "Los Santos", ["Downtown Los Santos"]),
    ("Downtown Vinewood", "district", ["DTVine"], "Los Santos", []),
    ("East Vinewood", "district", ["East_V"], "Los Santos", []),
    ("El Burro Heights", "district", ["EBuro"], "Los Santos", []),
    ("Elysian Island", "district", ["Elysian"], "Los Santos", []),
    ("Hawick", "district", ["Hawick"], "Los Santos", []),
    ("La Mesa", "district", ["LMesa"], "Los Santos", []),
    ("La Puerta", "district", ["DelSol", "LosPuer"], "Los Santos", []),
    ("Little Seoul", "district", ["Koreat"], "Los Santos", ["Koreatown"]),
    ("Mirror Park", "district", ["Mirr"], "Los Santos", []),
    ("Mission Row", "district", ["SKID"], "Los Santos", []),
    ("Morningwood", "district", ["Morn"], "Los Santos", []),
    ("Murrieta Heights", "district", ["Murri"], "Los Santos", []),
    ("Pacific Bluffs", "district", ["PBluff"], "Los Santos", []),
    ("Pillbox Hill", "district", ["PBOX"], "Los Santos", []),
    ("Rancho", "district", ["RANCHO"], "Los Santos", []),
    ("Richman", "district", ["Richm", "RGLEN"], "Los Santos", ["Richman Glen"]),
    ("Rockford Hills", "district", ["Rockf"], "Los Santos", []),
    ("Strawberry", "district", ["STRAW"], "Los Santos", []),
    ("Terminal", "district", ["Termina"], "Los Santos", []),
    ("Vespucci", "district", ["Vesp", "VCana", "Beach"], "Los Santos", []),
    ("Vespucci Beach", "district", ["Beach"], "Los Santos", []),
    ("Vespucci Canals", "district", ["VCana"], "Los Santos", []),
    ("Vinewood", "district", ["Vine", "DTVine", "WVine", "East_V", "Hawick", "Alta"], "Los Santos", []),
    ("West Vinewood", "district", ["WVine"], "Los Santos", []),
    ("Vinewood Hills", "district", ["CHIL"], "Los Santos", []),
    ("Banham Canyon", "district", ["BhamCa", "BanhamCa"], "Los Santos County", []),
    ("Chumash", "district", ["CHU"], "Los Santos County", []),
    ("Tongva Hills", "district", ["TongvaH", "TongVaH"], "Los Santos County", []),
    ("Tongva Valley", "district", ["TongvaV"], "Los Santos County", []),
    ("Great Chaparral", "district", ["Greatc"], "Los Santos County", []),
    ("Tataviam Mountains", "mountain", ["Tatamo"], "Los Santos County", []),
    ("Palomino Highlands", "district", ["PalHigh"], "Los Santos County", []),
    ("Sandy Shores", "city", ["Sandy"], "Blaine County", []),
    ("Grapeseed", "city", ["GrapeS"], "Blaine County", []),
    ("Paleto Bay", "city", ["Paleto"], "Blaine County", ["Paleto"]),
    ("Harmony", "city", ["Harmo"], "Blaine County", []),
    ("North Chumash", "district", ["NCHU"], "Blaine County", []),
    ("Stab City", "district", ["Slab"], "Blaine County", []),
    ("Mount Chiliad", "mountain", ["MTChil"], "Blaine County", ["Chiliad"]),
    ("Mount Gordo", "mountain", ["MTGordo"], "Blaine County", []),
    ("Mount Josiah", "mountain", ["MTJose"], "Blaine County", []),
    ("San Chianski Mountain Range", "mountain", ["SanChia"], "Blaine County", ["San Chianski"]),
    ("Chiliad Mountain State Wilderness", "park", ["CMSW"], "Blaine County", []),
    ("Paleto Forest", "forest", ["PalFor"], "Blaine County", []),
    ("Raton Canyon", "district", ["CANNY"], "Blaine County", []),
    ("Grand Senora Desert", "desert", ["Desrt"], "Blaine County", ["Senora Desert"]),
    ("Fort Zancudo", "district", ["ArmyB"], "Blaine County", ["Zancudo"]),
    ("Lago Zancudo", "district", ["Lago", "LAGO"], "Blaine County", []),
    ("Ron Alternates Wind Farm", "district", ["WindF"], "Blaine County", ["Wind Farm"]),
]

zidx = {}
for i, z in enumerate(zones):
    zidx.setdefault(z["Name"], i)
    zidx[z["Name"]] = i
code_ids = {}
for i, z in enumerate(zones):
    code_ids.setdefault(z["Name"], []).append(i)


def zone_mask(codes):
    ids = [i for c in codes for i in code_ids.get(c, [])]
    return np.isin(owner, ids)


land_or_lake = land_all  # land including inland water: zones claim shoreline


def feat(name, kind, geom, parent=None, aliases=None, approx=False):
    p = {"name": name, "kind": kind}
    if parent:
        p["parent"] = parent
    if aliases:
        p["aliases"] = aliases
    if approx:
        p["approx"] = True
    return {"type": "Feature", "properties": p, "geometry": geom}


place_feats = []
place_masks = {}
# Aggregates (approximate: grouped from zones, county line follows Route 68)
blaine_m = zone_mask(sorted(BLAINE)) & land
ls_city_m = zone_mask(sorted(LS_CITY)) & land
ls_county_m = land & ~blaine_m
for nm, kind, m, parent, aliases in (
    ("Los Santos", "city", ls_city_m, "Los Santos County", ["LS"]),
    ("Los Santos County", "county", ls_county_m, None, []),
    ("Blaine County", "county", blaine_m, None, ["Blaine"]),
):
    m = ndimage.binary_closing(m, structure=disk(2)) & land
    polys = mask_to_polygons(m, to_xy, tol=1.5, min_px=0.02e6 / PX_M2, min_hole_px=0.3e6 / PX_M2)
    place_feats.append(feat(nm, kind, polygons_to_geometry(polys), parent, aliases, approx=True))
    place_masks[nm] = m

GROUPED = {"Downtown", "Vinewood", "Vespucci"}
for nm, kind, codes, parent, aliases in PLACES:
    m = zone_mask(codes) & land
    if nm in GROUPED:
        m = ndimage.binary_closing(m, structure=disk(2)) & land
    polys = mask_to_polygons(m, to_xy, tol=1.2, min_px=0.01e6 / PX_M2, min_hole_px=0.05e6 / PX_M2)
    if not polys:
        print("empty place", nm)
        continue
    place_feats.append(feat(nm, kind, polygons_to_geometry(polys), parent, aliases, approx=nm in GROUPED))
    place_masks[nm] = m

for nm, m, a, x, y in named_lakes:
    polys = mask_to_polygons(m, to_xy, tol=1.2, min_px=200, min_hole_px=1e9)
    place_feats.append(feat(nm, "lake", polygons_to_geometry(polys), "Blaine County" if nm == "Alamo Sea" else "Los Santos County"))
    place_masks[nm] = m

# --- 4. labels --------------------------------------------------------------------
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


RANK = {
    "Los Santos": 1, "Blaine County": 1, "Sandy Shores": 2, "Paleto Bay": 2,
    "Grapeseed": 2, "Mount Chiliad": 2, "Vinewood Hills": 2, "Downtown": 2,
    "Fort Zancudo": 2, "Grand Senora Desert": 2, "Vinewood": 2,
    "Los Santos International Airport": 2, "Del Perro": 3, "Vespucci": 3,
    "Rockford Hills": 3, "Harmony": 3, "Chumash": 3, "Mount Gordo": 3,
    "Mount Josiah": 3, "Paleto Forest": 3, "San Chianski Mountain Range": 3,
    "Tataviam Mountains": 3, "Great Chaparral": 3, "Palomino Highlands": 3,
    "Chiliad Mountain State Wilderness": 3, "Raton Canyon": 3, "Lago Zancudo": 3,
}
ZONE_REGIONS = {"Great Chaparral", "Palomino Highlands", "Raton Canyon", "Fort Zancudo",
                "Lago Zancudo", "Ron Alternates Wind Farm"}
LABEL_KIND = {"city": "city", "county": "region", "district": "town", "region": "region",
              "mountain": "mountain", "park": "region", "forest": "region", "desert": "region"}
for f in place_feats:
    p = f["properties"]
    nm = p["name"]
    if nm == "Los Santos County":
        continue
    if p["kind"] == "lake":
        continue
    kind = LABEL_KIND[p["kind"]]
    # Rural zones are boxes on the game's zone grid. As "district" places
    # their borders wait for zoom (a box drawn at world zoom reads as an
    # artifact), but they still label like regions.
    if nm in ZONE_REGIONS:
        kind = "region"
    if p["kind"] == "city":
        kind = "city" if nm == "Los Santos" else "town"
    if nm == "Los Santos":
        # interior point falls on Maze Bank Tower; put the city label mid-city
        add_label(nm, "city", 1, -550, -1250)
        continue
    mask_label(nm, kind, RANK.get(nm, 4), place_masks[nm])

for nm, m, a, x, y in named_lakes:
    mask_label(nm, "water", 2 if nm == "Alamo Sea" else 3, m)
add_label("Pacific Ocean", "water", 1, -3900, 1500)

# Landmarks: zones too small to be useful as search areas get a label at the
# zone's interior point (game data), clipped to land.
LANDMARK_ZONES = [
    ("Bolingbroke Penitentiary", "Jail", 3), ("Humane Labs and Research", "HumLab", 3),
    ("Palmer-Taylor Power Station", "Palmpow", 3), ("El Gordo Lighthouse", "ELGorL", 3),
    ("Galileo Observatory", "Observ", 3), ("Land Act Dam", "LDam", 4),
    ("Maze Bank Arena", "Stad", 4), ("Vinewood Racetrack", "Hors", 4),
    ("Richards Majestic", "Movie", 4), ("Legion Square", "LegSqu", 4),
    ("Los Santos Golf Club", "Golf", 4), ("N.O.O.S.E.", "Noose", 4),
    ("Davis Quartz", "zQ_UAR", 4), ("Braddock Pass", "BradP", 4),
    ("Cassidy Creek", "CCreak", 4), ("Galilee", "Galfish", 4),
    ("Procopio Beach", "ProcoB", 4), ("Paleto Cove", "PalCov", 4),
    ("Redwood Lights Track", "RTRAK", 4), ("Textile City", "TEXTI", 4),
    ("Galileo Park", "Galli", 4), ("Baytree Canyon", "Baytre", 4),
    ("Zancudo River", "Zancudo", 4),
]
for nm, code, rank in LANDMARK_ZONES:
    mask_label(nm, "landmark", rank, zone_mask([code]) & land)

# Well-known game coordinates (meters) for a few headline landmarks.
POINTS = [
    ("Maze Bank Tower", "landmark", 2, -75, -818),
    ("Vinewood Sign", "landmark", 2, 711, 1198),
    ("Del Perro Pier", "landmark", 3, -1663, -1126),
    ("Mount Chiliad summit", "mountain", 3, 501, 5604),
]
for p in POINTS:
    add_label(*p)

# --- write -------------------------------------------------------------------------
doc = {
    "id": "gta5-san-andreas",
    "name": "San Andreas",
    "franchise": "Grand Theft Auto V",
    "franchiseShort": "GTA V",
    "scale": {
        "basis": "Coastline vectorized from the in-game satellite map (4096 px, ~3.03 m/px) by water colour. "
                 "Pixels were tied to game coordinates (1 unit = 1 m) by fitting an affine transform to the "
                 "game's 61k path nodes (road nodes on land, boat nodes on water); it agrees with the community "
                 "grid tiles' 100-unit lines to 0.2%. Places are the game's popzone boxes clipped to land.",
        "confidence": "high",
    },
    "checks": [
        {
            "claim": "KeWiS measured GTA V by running half-mile units in game: land 48.15 km² (18.59 mi²), "
                     "total with surrounding water 75.84 km²",
            "source": "https://gtaforums.com/topic/821812-the-most-accurate-gta-map-comparison-ever/",
            "measured": "land polygon = 50.58 km² (19.53 mi², validate.mjs), +5%; rivers and canals count as land here",
        },
        {
            "claim": "Game Map Size lists GTA V at 49.6 km² of land, 76-80 km² with water depending on where the sea is cut",
            "source": "https://gamemapsize.com/",
            "measured": "land polygon = 50.58 km² (+2%); extent 7.61 × 11.10 km, bounding box 84.5 km²",
        },
        {
            "claim": "Common press figure: GTA V map is 81 km² (31 mi²), a total that includes water",
            "source": "https://www.thegamer.com/video-game-maps-sizes-graphic/",
            "measured": "bounding box of land = 7.61 × 11.10 km = 84.5 km²; land alone 50.58 km²",
        },
        {
            "claim": "KeWiS: Alamo Sea = 1.35 km² (0.52 mi²)",
            "source": "https://gtaforums.com/topic/821812-the-most-accurate-gta-map-comparison-ever/",
            "measured": "Alamo Sea lake polygon = 1.40 km² (validate.mjs)",
        },
        {
            "claim": "Game path nodes (road nodes on land, boat nodes on water) fix the pixel scale; the community "
                     "grid tiles draw a line every 100 game units",
            "source": "https://github.com/DurtyFree/gta-v-data-dumps",
            "measured": "fit gives 3.030 m/px (x) and 3.037 m/px (y) at 4096 px; grid tiles give 3.030 m/px; 99.4% of "
                        "59k road nodes fall on land",
        },
    ],
    "sources": [
        {"label": "GTA V in-game satellite map, 4096 px tile pyramid (VIRUXE/gtav-map-tiles); map art © Rockstar Games",
         "href": "https://github.com/VIRUXE/gtav-map-tiles", "license": "no license stated; game artwork © Rockstar Games"},
        {"label": "GTA V popzone boxes (zones.json) and path nodes (nodes.json), DurtyFree/gta-v-data-dumps",
         "href": "https://github.com/DurtyFree/gta-v-data-dumps", "license": "no license stated; game data © Rockstar Games"},
        {"label": "Leaflet calibration constants for the GTA V tiles (FiveDock), used as the starting fit",
         "href": "https://fivedock.dev/blog/gta-v-map-leaflet-fivem-nui"},
        {"label": "County line along Route 68 (gta.guide, State of San Andreas)",
         "href": "https://gta.guide/gta-5/locations/state-of-san-andreas"},
    ],
    "land": land_feats,
    "water": water_feats,
    "places": place_feats,
    "labels": labels,
}
with open(out, "w") as f:
    json.dump(doc, f, separators=(",", ":"))
print("wrote", out, "land px km² %.2f" % km2(land.sum()))
