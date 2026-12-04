# Export data/worlds-src/rdr2.json from the masks built by masks.py + regions.py.
# Usage: python3 -I export.py <workdir> <collectors repo dir> <out.json>
#
# Pixel -> metres: the stitched map is zoom 4 of RDR2CollectorsMap's Leaflet CRS.Simple, so
# map lng = px / 16 and map lat = -py / 16. RDR2CollectorsMap places in-game coordinates with
#   lat = 0.01552 * gameY - 63.6,  lng = 0.01552 * gameX + 111.29
# and RAGE game units are metres, so gameX = (lng - 111.29) / 0.01552, gameY = (lat + 63.6) / 0.01552.
import json
import sys
import numpy as np
from PIL import Image
from scipy import ndimage as ndi
from skimage import measure

Image.MAX_IMAGE_PIXELS = None
work, repo, out = sys.argv[1:4]
K = 0.01552
LNG0, LAT0 = 111.29, -63.6
PX = 16.0  # pixels per map unit at zoom 4


def px_to_m(x, y):
    return (x / PX - LNG0) / K, (-y / PX - LAT0) / K


def ll_to_m(lat, lng):
    return (lng - LNG0) / K, (lat - LAT0) / K


land = np.asarray(Image.open(f"{work}/land.png")) > 0
water = (np.asarray(Image.open(f"{work}/water.png")) > 0) & land
districts = np.load(f"{work}/districts.npy")
major = np.load(f"{work}/majorwater.npy")
names = json.load(open(f"{work}/districts.json"))


def ring_area(r):
    a = 0.0
    for i in range(len(r)):
        x1, y1 = r[i - 1]
        x2, y2 = r[i]
        a += x1 * y2 - x2 * y1
    return a / 2


def trace(mask, tol=1.2, min_px=40, hole_px=400):
    """Mask -> list of polygons (GeoJSON coordinate arrays, metres)."""
    polys = []
    lab, n = ndi.label(mask)
    for i, sl in enumerate(ndi.find_objects(lab), start=1):
        comp = lab[sl] == i
        if comp.sum() < min_px:
            continue
        filled = ndi.binary_fill_holes(comp)
        rings = []
        for m, is_hole in [(filled, False)] + [
            (h, True) for h in _holes(filled & ~comp, hole_px)
        ]:
            pad = np.pad(m, 1)
            cs = measure.find_contours(pad.astype(np.float32), 0.5)
            if not cs:
                continue
            c = max(cs, key=len)
            c = measure.approximate_polygon(c, tol)
            if len(c) < 4:
                continue
            r = []
            for row, col in c:
                X, Y = px_to_m(col - 1 + sl[1].start, row - 1 + sl[0].start)
                r.append([round(X), round(Y)])
            if r[0] != r[-1]:
                r.append(r[0])
            # dedupe consecutive points after rounding
            rr = [r[0]] + [p for j, p in enumerate(r[1:], 1) if p != r[j - 1]]
            if len(rr) < 4:
                continue
            a = ring_area(rr)
            if (a < 0) != is_hole:  # outer CCW, holes CW
                rr.reverse()
            rings.append(rr)
        if rings:
            polys.append(rings)
    return polys


def _holes(hmask, hole_px):
    lab, n = ndi.label(hmask)
    for j in range(1, n + 1):
        h = lab == j
        if h.sum() >= hole_px:
            yield h


def geom(polys):
    if len(polys) == 1:
        return {"type": "Polygon", "coordinates": polys[0]}
    return {"type": "MultiPolygon", "coordinates": polys}


def feat(g, **props):
    return {"type": "Feature", "properties": props, "geometry": g}


STATES = ["New Hanover", "Lemoyne", "West Elizabeth", "New Austin", "Ambarino"]
ALIASES = {
    "Grizzlies West": ["Grizzlies"],
    "Grizzlies East": ["Grizzlies"],
    "Heartlands": ["The Heartlands"],
}

land_polys = trace(land, tol=0.7)
features_land = [feat(geom(land_polys), name="Red Dead Redemption 2 map")]

# Water: broad water plus every lake/river reach drawn on the map bigger than ~0.01 km².
water_polys = trace(water, tol=1.0, min_px=700, hole_px=2500)
features_water = [feat(geom([p]), kind="water") for p in water_polys]

places = []
for si, state in enumerate(STATES):
    ids = [i for i, (n, s) in enumerate(names, start=1) if s == state]
    m = np.isin(districts, ids)
    places.append(feat(geom(trace(m, tol=1.2, min_px=500)), name=state, kind="region"))
for i, (name, state) in enumerate(names, start=1):
    props = dict(name=name, kind="region", parent=state)
    if name in ALIASES:
        props["aliases"] = ALIASES[name]
    places.append(feat(geom(trace(districts == i, tol=1.2, min_px=500)), **props))


def comp_at(mask, pts):
    lab, _ = ndi.label(mask)
    ids = {int(lab[y, x]) for x, y in pts if lab[y, x]}
    return np.isin(lab, list(ids)) if ids else None


LAKES = [
    ("Flat Iron Lake", [(1720, 1360)], "Lemoyne"),
    ("Lake Owanjila", [(1145, 1115)], "West Elizabeth"),
    ("Lake Isabella", [(1354, 614)], "Ambarino"),
    ("O'Creagh's Run", [(2185, 650)], "Ambarino"),
    ("Lake Don Julio", [(940, 1814)], "New Austin"),
]
for name, pts, parent in LAKES:
    m = comp_at(water, pts)
    if m is None:
        print("lake seed missed:", name)
        continue
    if name == "Flat Iron Lake":
        # Flat Iron Lake drains into the Lannahechee with no drawn edge; cut it at the river mouths.
        m[:, 2000:] = False
        m[1500:, :] = False
        m = comp_at(m, pts)
    poly = trace(m, tol=1.0, min_px=200, hole_px=10**9)
    poly.sort(key=lambda p: -abs(ring_area(p[0])))
    places.append(feat(geom(poly[:1]), name=name, kind="lake", parent=parent, **({"approx": True} if name == "Flat Iron Lake" else {})))

# Sisika: the prison island in the Lannahechee.
sis = comp_at(land & ~major & (districts > 0), [(2600, 1160)])
places.append(feat(geom(trace(sis, min_px=200)), name="Sisika Island", kind="island",
                   parent="Bayou Nwa", aliases=["Sisika Penitentiary", "Sisika"]))

# Saint Denis: street grid read off the map, clipped to the shore. approx.
from PIL import ImageDraw  # noqa: E402

sd_poly = [(2347, 1290), (2415, 1275), (2450, 1265), (2500, 1260), (2540, 1275), (2550, 1300),
           (2550, 1420), (2330, 1420), (2330, 1365), (2347, 1325)]
canvas = Image.new("L", (land.shape[1], land.shape[0]), 0)
ImageDraw.Draw(canvas).polygon(sd_poly, fill=1)
sd = (np.asarray(canvas) > 0) & (districts > 0)
sd = ndi.binary_opening(sd, iterations=2)
places.append(feat(geom(trace(sd, min_px=200)), name="Saint Denis", kind="city",
                   parent="Lemoyne", approx=True, aliases=["St. Denis", "St Denis"]))

# Labels -------------------------------------------------------------------------------------
labels = []


def lab_px(name, kind, rank, x, y):
    X, Y = px_to_m(x, y)
    labels.append(feat({"type": "Point", "coordinates": [round(X), round(Y)]},
                       name=name, kind=kind, rank=rank))


# Fast-travel points from RDR2CollectorsMap (x = lat, y = lng).
FT = {
    "annesburg": ("Annesburg", "town", 2), "armadillo": ("Armadillo", "town", 2),
    "blackwater": ("Blackwater", "town", 2), "colter": ("Colter", "village", 3),
    "emerald": ("Emerald Ranch", "village", 3), "lagras": ("Lagras", "village", 3),
    "macfarlanes": ("MacFarlane's Ranch", "village", 3), "manzanita": ("Manzanita Post", "village", 3),
    "rhodes": ("Rhodes", "town", 2), "saint_denis": ("Saint Denis", "city", 1),
    "strawberry": ("Strawberry", "town", 2), "tumbleweed": ("Tumbleweed", "town", 2),
    "valentine": ("Valentine", "town", 2), "van_horn": ("Van Horn", "town", 2),
    "wapiti": ("Wapiti", "village", 3),
}
for ft in json.load(open(f"{repo}/data/fasttravels.json")):
    key = ft["text"].split(".", 1)[1]
    n, k, r = FT[key]
    X, Y = ll_to_m(ft["x"], ft["y"])
    labels.append(feat({"type": "Point", "coordinates": [round(X), round(Y)]}, name=n, kind=k, rank=r))

# Other names read off the Rockstar map at zoom 4 (pixel x, y).
MAP_LABELS = [
    ("Thieves Landing", "village", 3, 1400, 1580), ("Fort Wallace", "landmark", 3, 1895, 642),
    ("Fort Mercer", "landmark", 3, 726, 1857), ("Sisika Penitentiary", "landmark", 3, 2600, 1160),
    ("Bacchus Station", "landmark", 4, 1925, 598), ("Window Rock", "landmark", 4, 1735, 620),
    ("Donner Falls", "landmark", 4, 1940, 530), ("Heartland Oil Fields", "landmark", 3, 1900, 855),
    ("Citadel Rock", "landmark", 4, 1785, 890), ("Caliban's Seat", "landmark", 4, 1690, 945),
    ("Flatneck Station", "landmark", 4, 1720, 1110), ("Riggs Station", "landmark", 4, 1495, 1140),
    ("Wallace Station", "landmark", 4, 1435, 900), ("Twin Stack Pass", "landmark", 4, 1870, 940),
    ("Bard's Crossing", "landmark", 4, 1625, 1155), ("Quaker's Cove", "landmark", 4, 1470, 1500),
    ("Lakay", "village", 4, 2355, 1205), ("Caliga Hall", "landmark", 4, 2275, 1345),
    ("Emerald Station", "landmark", 4, 2180, 910), ("Eris Field", "landmark", 4, 2100, 1145),
    ("Southfield Flats", "landmark", 4, 2065, 1265), ("Braithwaite Manor", "landmark", 3, 2070, 1480),
    ("Bolger Glade", "landmark", 4, 2155, 1460), ("Brandywine Drop", "landmark", 4, 2450, 505),
    ("Calumet Ravine", "landmark", 4, 1905, 430), ("Cotorra Springs", "landmark", 4, 1810, 565),
    ("Twin Rocks", "landmark", 4, 794, 1536), ("Rathskeller Fork", "landmark", 4, 490, 1557),
    ("Benedict Point", "landmark", 4, 504, 1886), ("Plainview", "landmark", 4, 619, 1950),
    ("Rio Del Lobo Rock", "landmark", 4, 883, 1900), ("Mercer Station", "landmark", 4, 714, 1771),
    ("Mount Hagen", "mountain", 3, 1411, 683), ("Mount Shann", "mountain", 3, 1304, 1000),
    ("Three Sisters", "mountain", 4, 2180, 715), ("Glacier", "mountain", 3, 1419, 290),
    ("Spider Gorge", "landmark", 4, 1469, 457),
    ("Flat Iron Lake", "water", 1, 1720, 1360), ("Lannahechee River", "water", 2, 2260, 1560),
    ("San Luis River", "water", 2, 1150, 1810), ("Dakota River", "water", 3, 1560, 1010),
    ("Kamassa River", "water", 3, 2390, 800), ("Upper Montana River", "water", 4, 1330, 1240),
    ("Lower Montana River", "water", 4, 1300, 1560), ("Sea of Coronado", "water", 3, 140, 1886),
    ("Lake Owanjila", "water", 3, 1145, 1115), ("Lake Isabella", "water", 3, 1354, 614),
    ("O'Creagh's Run", "water", 3, 2185, 650), ("Lake Don Julio", "water", 3, 940, 1814),
    ("Barrow Lagoon", "water", 4, 1535, 620), ("Cairn Lake", "water", 4, 1520, 465),
    ("Elysian Pool", "water", 4, 2365, 780), ("Moonstone Pond", "water", 4, 2095, 735),
    ("Heartland Overflow", "water", 4, 2120, 860), ("Aurora Basin", "water", 4, 1110, 1380),
    ("Mattock Pond", "water", 4, 2100, 1245), ("Cattail Pond", "water", 4, 1505, 820),
]
for n, k, r, x, y in MAP_LABELS:
    lab_px(n, k, r, x, y)


# Region labels at a point inside each state/district (pole of inaccessibility on the raster).
def inner_point(mask):
    dt = ndi.distance_transform_edt(np.pad(mask, 1))[1:-1, 1:-1]
    y, x = np.unravel_index(np.argmax(dt), dt.shape)
    return x, y


def centroid_or_inner(mask):
    """State labels: area centroid when it falls inside, so they don't sit on a district label."""
    cy, cx = (int(round(v)) for v in ndi.center_of_mass(mask))
    return (cx, cy) if mask[cy, cx] else inner_point(mask)


for si, state in enumerate(STATES):
    ids = [i for i, (n, s) in enumerate(names, start=1) if s == state]
    x, y = centroid_or_inner(np.isin(districts, ids))
    lab_px(state, "region", 1, x, y)
for i, (name, _) in enumerate(names, start=1):
    x, y = inner_point(districts == i)
    lab_px(name, "region", 2, x, y)

# Lines -------------------------------------------------------------------------------------
lines = []


def simplify_ll(coords, tol_m=6.0):
    pts = np.array([ll_to_m(lat, lng) for lng, lat in coords])
    if len(pts) > 2:
        pts = measure.approximate_polygon(pts, tol_m)
    return [[round(x), round(y)] for x, y in pts]


rail = json.load(open(f"{repo}/data/geojson/railroads.json"))
rail_lines = [simplify_ll(f["geometry"]["coordinates"]) for f in rail["features"]]
lines.append(feat({"type": "MultiLineString", "coordinates": [l for l in rail_lines if len(l) > 1]},
                  kind="rail"))
road_lines = []
for st in ["ambarino", "new-hanover", "lemoyne", "west-elizabeth", "new-austin"]:
    g = json.load(open(f"{repo}/data/geojson/{st}.json"))
    for f in g["features"]:
        l = simplify_ll(f["geometry"]["coordinates"])
        if len(l) > 1:
            road_lines.append(l)
lines.append(feat({"type": "MultiLineString", "coordinates": road_lines}, kind="road"))

doc = {
    "id": "rdr2",
    "name": "Red Dead Redemption 2",
    "franchise": "Red Dead Redemption 2",
    "franchiseShort": "RDR2",
    "scale": {},
    "checks": [],
    "sources": [],
    "land": features_land,
    "water": features_water,
    "lines": lines,
    "places": places,
    "labels": labels,
}
meta = json.load(open(sys.argv[4])) if len(sys.argv) > 4 else {}
doc.update(meta)
with open(out, "w") as f:
    json.dump(doc, f, separators=(",", ":"))
print("wrote", out, "land polys", len(land_polys), "water polys", len(water_polys),
      "places", len(places), "labels", len(labels), "roads", len(road_lines))
