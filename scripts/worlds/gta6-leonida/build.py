"""Step 2: trace land, build places and labels, write the world source JSON.

usage: python3 -I scripts/worlds/gta6-leonida/build.py data/worlds-src/gta6-leonida.json
needs WORK/land.npy, lakes.npy, urban.npy from landmask.py

All place/label positions below are full-res poster pixels (5775 x 7900),
read off the official map. to_m() converts to meters (x east, y north).
"""
import json
import os
import sys

import numpy as np
from scipy import ndimage as ndi
from skimage.measure import approximate_polygon, find_contours
from skimage.morphology import disk

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import DS, M_PER_PX, WORK, to_m  # noqa: E402

OUT = sys.argv[1]
land = np.load(os.path.join(WORK, "land.npy"))
lakes = np.load(os.path.join(WORK, "lakes.npy"))
urban = np.load(os.path.join(WORK, "urban.npy"))
H, W = land.shape


def rc(px, py):
    """full-res px -> half-res (row, col), clamped."""
    return min(H - 1, max(0, int(py / DS))), min(W - 1, max(0, int(px / DS)))


# ---------------------------------------------------------------- tracing
def ring_area(r):
    a = 0.0
    for i in range(len(r)):
        x1, y1 = r[i - 1]
        x2, y2 = r[i]
        a += x1 * y2 - x2 * y1
    return a / 2


def to_ring(contour, y0, x0, tol):
    """skimage contour (row, col in padded crop) -> closed ring in meters."""
    c = approximate_polygon(contour, tolerance=tol)
    pts = []
    for r, col in c:
        hr, hc = r - 1 + y0, col - 1 + x0
        mx, my = to_m((hc + 0.5) * DS, (hr + 0.5) * DS)
        p = [int(round(mx)), int(round(my))]
        if not pts or p != pts[-1]:
            pts.append(p)
    if pts and pts[0] != pts[-1]:
        pts.append(list(pts[0]))
    if len(pts) < 4:
        return None
    return pts


def trace(mask, tol=1.5, min_px=40, min_hole=150):
    """Binary mask -> list of polygons [outer, *holes] in meters."""
    lab, n = ndi.label(mask)
    objs = ndi.find_objects(lab)
    polys = []
    for i, sl in enumerate(objs, start=1):
        if sl is None:
            continue
        sub = lab[sl] == i
        if sub.sum() < min_px:
            continue
        y0, x0 = sl[0].start, sl[1].start
        pad = np.pad(sub, 1).astype(np.uint8)
        cs = find_contours(pad, 0.5)
        if not cs:
            continue
        areas = [abs(ring_area(c)) for c in cs]
        oi = int(np.argmax(areas))
        outer = to_ring(cs[oi], y0, x0, tol)
        if outer is None:
            continue
        if ring_area(outer) < 0:
            outer.reverse()
        rings = [outer]
        for j, c in enumerate(cs):
            if j == oi or areas[j] < min_hole:
                continue
            h = to_ring(c, y0, x0, tol)
            if h is None:
                continue
            if ring_area(h) > 0:
                h.reverse()
            rings.append(h)
        polys.append(rings)
    return polys


def geom(polys):
    if not polys:
        return None
    if len(polys) == 1:
        return {"type": "Polygon", "coordinates": polys[0]}
    return {"type": "MultiPolygon", "coordinates": polys}


def feature(props, g):
    return {"type": "Feature", "properties": props, "geometry": g}


def nverts(polys):
    return sum(len(r) for p in polys for r in p)


# ------------------------------------------------------------- land
lab, n = ndi.label(land)
sizes = ndi.sum(land, lab, index=np.arange(1, n + 1))
main_id = int(np.argmax(sizes)) + 1
# Rivers that reach the sea split the mainland into several pieces. Group
# the pieces by closing narrow channels (about 60 m) and taking the largest
# cluster; its land is "mainland", everything else is offshore islands.
clab, _ = ndi.label(ndi.binary_closing(land, structure=disk(6)))
cs = ndi.sum(land, clab, index=np.arange(1, clab.max() + 1))
mainland = land & (clab == int(np.argmax(cs)) + 1)
main = lab == main_id  # largest single piece, used for park clipping
others = land & ~mainland

main_polys = trace(mainland, tol=2.0)
other_polys = trace(others, tol=1.0, min_px=40)
print("main landmass vertices", nverts(main_polys), "islands", len(other_polys),
      "island vertices", nverts(other_polys))
land_features = [
    feature({"name": "Leonida mainland"}, geom(main_polys)),
    feature({"name": "Islands and keys"}, geom(other_polys)),
]

# Leonida Keys: offshore components whose centroid lies south of y=6100 px.
cent = ndi.center_of_mass(land, lab, index=np.arange(1, n + 1))
keys_ids = [i + 1 for i, (cy, cx) in enumerate(cent)
            if i + 1 != main_id and cy * DS > 6100]
keys = np.isin(lab, keys_ids)


def component_at(px, py, mask=land):
    """Connected component of `mask` containing (or nearest to) a point."""
    clab, _ = ndi.label(mask)
    r, c = rc(px, py)
    if not mask[r, c]:
        _, (iy, ix) = ndi.distance_transform_edt(~mask, return_indices=True)
        r, c = iy[r, c], ix[r, c]
    return clab == clab[r, c]


def voronoi(seeds, region):
    """Assign region pixels to nearest seed group. seeds: [(group, px, py)]."""
    img = np.zeros(region.shape, np.int32)
    groups = []
    for g, px, py in seeds:
        if g not in groups:
            groups.append(g)
        r, c = rc(px, py)
        img[r, c] = groups.index(g) + 1
    dist, (iy, ix) = ndi.distance_transform_edt(img == 0, return_indices=True)
    near = img[iy, ix]
    return {g: region & (near == k + 1) for k, g in enumerate(groups)}, near, dist, groups


def poly_mask(pts):
    """Polygon in full-res px -> half-res mask."""
    from skimage.draw import polygon as dpoly
    m = np.zeros(land.shape, bool)
    rr, cc = dpoly([p[1] / DS for p in pts], [p[0] / DS for p in pts], land.shape)
    m[rr, cc] = True
    return m


places = []


def add_place(name, kind, mask, parent=None, approx=True, aliases=None, tol=2.0, min_px=40):
    polys = trace(mask, tol=tol, min_px=min_px)
    g = geom(polys)
    if g is None:
        print("EMPTY place", name)
        return
    props = {"name": name, "kind": kind}
    if parent:
        props["parent"] = parent
    if aliases:
        props["aliases"] = aliases
    if approx:
        props["approx"] = True
    places.append(feature(props, g))


# ------------------------------------------------------------- counties
county_seeds = [
    ("Lummox County", 2870, 1586), ("Lummox County", 2216, 1897),
    ("Lummox County", 3678, 1401), ("Lummox County", 2780, 1123),
    ("Lummox County", 2198, 1724), ("Lummox County", 2873, 1789),
    ("Lummox County", 3052, 1041), ("Lummox County", 2198, 1240),
    ("Kelly County", 2447, 3122), ("Kelly County", 2837, 2212),
    ("Kelly County", 2278, 3991), ("Kelly County", 1764, 2830),
    ("Kelly County", 2034, 3531), ("Kelly County", 2561, 2716),
    ("Kelly County", 2772, 3738), ("Kelly County", 1664, 4162),
    ("Kelly County", 1423, 2367), ("Kelly County", 1090, 3453),
    ("Leonard County", 4036, 2835), ("Leonard County", 3455, 1996),
    ("Leonard County", 3505, 3422), ("Leonard County", 3803, 1818),
    ("Leonard County", 3797, 3128), ("Leonard County", 4270, 2554),
    ("Leonard County", 3494, 2477),
    ("Vice-Dale County", 4166, 4525), ("Vice-Dale County", 2631, 4230),
    ("Vice-Dale County", 3566, 5350), ("Vice-Dale County", 3868, 4108),
    ("Vice-Dale County", 4918, 3864), ("Vice-Dale County", 3236, 5413),
    ("Vice-Dale County", 4189, 3422), ("Vice-Dale County", 3264, 4503),
    ("Vice-Dale County", 3492, 5987), ("Vice-Dale County", 3899, 5827),
    ("Mariana County", 2378, 5766), ("Mariana County", 2603, 5233),
    ("Mariana County", 2493, 5557), ("Mariana County", 2273, 4916),
    ("Mariana County", 3011, 5782), ("Mariana County", 1895, 5059),
]
county_region = land & ~keys
cmasks, _, _, _ = voronoi(county_seeds, county_region)
for name, m in cmasks.items():
    add_place(name, "county", m, approx=True, tol=2.0)

add_place("Leonida Keys", "region", keys, approx=True, aliases=["The Keys"], tol=1.2, min_px=20)

# ------------------------------------------------------------- cities
# Seeds for built-up places. "_" groups are neighbours that only compete
# for pixels so a city does not spill into the next town.
VC = "Vice City"
city_seeds = [
    # Vice City districts
    ("Downtown", 4051, 4223), ("Little Cuba", 3811, 4209),
    ("Crosstown", 4029, 3921), ("Rockridge", 3768, 3931),
    ("La Perle", 3923, 3668), ("Stockyard", 4175, 3552),
    ("Decor District", 4189, 3422), ("Bayside", 4149, 3730),
    ("Balsero", 3383, 3946), ("Salton", 3588, 4269),
    ("Tequesta", 3887, 4700),
    # other places
    ("_vcia", 3264, 4503), ("_southside", 3600, 5130), ("_peacock", 3837, 5050),
    ("_bluegrass", 3237, 4997), ("_flea", 3195, 3957),
    ("Belville", 3797, 3128), ("Ambrosia", 3208, 2819),
    ("Port Gellhorn", 1764, 2830), ("Capri", 1664, 4162),
    ("Millport", 3803, 1818), ("Waning Sands", 4270, 2554),
    ("Hamlet", 3236, 5413), ("Watson Bay", 2493, 5557),
    ("_draper", 1423, 2367), ("_leonard", 3505, 3422),
]
vice_beach = component_at(4918, 3864)
port_vc = component_at(4649, 4391)
mainland_urban = urban & ~vice_beach & ~keys
cm, near, dist, groups = voronoi(city_seeds, mainland_urban)
R = 1000 / DS  # max 1000 full-res px (1.67 mi) from a seed
near_ok = dist <= R


def clean(m, seed, close=6, keep_frac=0.15, max_d=450):
    """Close streets, then keep the built-up blob nearest the seed plus any
    other blob at least keep_frac of its size (drops rural specks)."""
    m = ndi.binary_closing(m, structure=disk(close))
    m = ndi.binary_fill_holes(m) & land
    lab2, n2 = ndi.label(m)
    if n2 == 0:
        return m
    s = ndi.sum(m, lab2, index=np.arange(1, n2 + 1))
    r, c = rc(*seed)
    _, (iy, ix) = ndi.distance_transform_edt(lab2 == 0, return_indices=True)
    first = lab2[iy[r, c], ix[r, c]]
    pt = np.ones_like(m)
    pt[r, c] = False
    dseed = ndi.distance_transform_edt(pt)
    dmin = ndi.minimum(dseed, lab2, index=np.arange(1, n2 + 1))
    keep = [first] + [i + 1 for i in range(n2)
                      if s[i] >= keep_frac * s[first - 1] and dmin[i] * DS <= max_d]
    return np.isin(lab2, keep)


districts = ["Downtown", "Little Cuba", "Crosstown", "Rockridge", "La Perle",
             "Stockyard", "Decor District", "Bayside", "Balsero", "Salton", "Tequesta"]
vc_mask = np.zeros_like(land)
for d in districts:
    vc_mask |= cm[d] & near_ok
vc_mask = clean(vc_mask, (3868, 4108), close=8, keep_frac=0.02, max_d=1200) & ~port_vc
dmasks, _, _, _ = voronoi([(d, *[s for s in city_seeds if s[0] == d][0][1:]) for d in districts], vc_mask)
add_place(VC, "city", vc_mask, parent="Vice-Dale County", aliases=["Vice", "VC"])
for d in districts:
    add_place(d, "district", dmasks[d], parent=VC)

add_place("Vice Beach", "city", vice_beach, parent="Vice-Dale County", approx=False,
          aliases=["Ocean Beach", "Washington Beach"], tol=1.5)
add_place("Port Vice City", "district", port_vc, parent=VC, approx=False, tol=1.5)

towns = {
    "Port Gellhorn": "Kelly County", "Ambrosia": "Kelly County",
    "Hamlet": "Vice-Dale County", "Capri": "Kelly County",
    "Millport": "Leonard County", "Belville": "Leonard County",
    "Waning Sands": "Leonard County", "Watson Bay": "Mariana County",
}
seed_of = {g: (px, py) for g, px, py in city_seeds}
for t, parent in towns.items():
    add_place(t, "city", clean(cm[t] & near_ok, seed_of[t]), parent=parent)

# ------------------------------------------------------------- islands
islands = [
    ("Draper Island", 1423, 2367, "Kelly County"),
    ("Starfish Island", 4534, 4058, "Vice-Dale County"),
    ("Dalton Island", 4994, 4698, "Vice-Dale County"),
    ("Gloriana Key", 4599, 4938, "Vice-Dale County"),
    ("Leaf Links", 4472, 3300, "Vice-Dale County"),
    ("Hyde Island", 3317, 911, "Lummox County"),
    ("Little Hardin Island", 4472, 1962, "Leonard County"),
    ("Key Lento", 3281, 6572, "Leonida Keys"),
    ("Goose Key", 1609, 6684, "Leonida Keys"),
]
for name, px, py, parent in islands:
    m = component_at(px, py)
    if m.sum() > 0.05 * land.sum():
        print("skip island (joined to mainland)", name)
        continue
    add_place(name, "island", m, parent=parent, approx=False, tol=1.2,
              aliases=["Mile Zero"] if name == "Goose Key" else None)

# ------------------------------------------------------------- parks, regions, lakes
kalaga = poly_mask([(2330, 1480), (2700, 1360), (3150, 1380), (3470, 1540),
                    (3520, 1950), (3300, 2170), (2900, 2300), (2500, 2330),
                    (2290, 2120), (2240, 1780)])
add_place("Mount Kalaga National Park", "park", kalaga & mainland, parent="Lummox County",
          aliases=["Mount Kalaga", "Kalaga"])
grass = poly_mask([(2050, 5120), (2700, 5080), (3020, 5280), (3110, 5700),
                   (3050, 6260), (2700, 6280), (2350, 6050), (2120, 5700)])
add_place("Grassrivers", "region", grass & land & ~keys, parent="Mariana County",
          aliases=["Grass Rivers"])
buck = poly_mask([(2550, 3480), (2900, 3420), (3120, 3600), (3100, 3900),
                  (2800, 3960), (2560, 3880), (2500, 3650)])
add_place("Buckskin Swamp", "region", buck & land, parent="Kelly County")
# Lake Leonida joins the sea through a river; cut narrow channels by opening
# the water mask, then take the open-water body under the lake label.
open_water = ndi.binary_opening(~land, structure=disk(12))
lake_l = component_at(3460, 2450, mask=open_water)
lake_l = ndi.binary_dilation(lake_l, structure=disk(12)) & ~land
add_place("Lake Leonida", "lake", lake_l, parent="Leonard County", approx=False, tol=1.2)

# ------------------------------------------------------------- labels
L = []


def lab_(name, kind, rank, px, py):
    L.append((name, kind, rank, px, py))


for n_, px, py in [("Lummox County", 2870, 1586), ("Kelly County", 2447, 3122),
                   ("Leonard County", 4036, 2835), ("Vice-Dale County", 4166, 4525),
                   ("Mariana County", 2378, 5766)]:
    lab_(n_, "region", 1, px, py)
lab_("Vice City", "city", 1, 3868, 4108)
lab_("Atlantic Ocean", "water", 1, 5047, 2514)
lab_("Gulf of Leonida", "water", 1, 735, 5040)
for n_, px, py in [("Vice Beach", 4918, 3864), ("Port Gellhorn", 1764, 2830),
                   ("Ambrosia", 3208, 2819), ("Hamlet", 3236, 5413)]:
    lab_(n_, "city", 2, px, py)
lab_("Leonida Keys", "region", 2, 2700, 6650)
lab_("Grassrivers", "region", 2, 2603, 5233)
lab_("Mount Kalaga National Park", "landmark", 2, 2873, 1789)
lab_("Lake Leonida", "water", 2, 3494, 2477)
lab_("Key Lento", "town", 2, 3281, 6572)
for n_, px, py in [("Capri", 1664, 4162), ("Millport", 3803, 1818),
                   ("Bonanza", 2780, 1123), ("Grayson", 2198, 1724),
                   ("Belville", 3797, 3128), ("Waning Sands", 4270, 2554),
                   ("Watson Bay", 2493, 5557), ("Southwind", 1895, 6745),
                   ("Draper Island", 1423, 2367)]:
    lab_(n_, "town", 3, px, py)
lab_("Mile Zero Air Station", "landmark", 3, 1598, 6869)
lab_("Vice City International Airport", "landmark", 3, 3264, 4503)
lab_("Port Vice City", "landmark", 3, 4649, 4391)
for n_, px, py in [("Downtown", 4051, 4223), ("Little Cuba", 3811, 4209),
                   ("Crosstown", 4029, 3921), ("Rockridge", 3768, 3931),
                   ("La Perle", 3923, 3668), ("Stockyard", 4175, 3552),
                   ("Decor District", 4189, 3422), ("Bayside", 4149, 3730),
                   ("Balsero", 3383, 3946), ("Salton", 3588, 4269),
                   ("Tequesta", 3887, 4700), ("Ocean Beach", 4972, 4125),
                   ("Washington Beach", 4994, 3512), ("Southside", 3600, 5130),
                   ("Peacock Bay", 3837, 5050), ("Bluegrass", 3237, 4997),
                   ("South Vice-Dale", 3566, 5350), ("West Vice-Dale County", 2631, 4230),
                   ("Big Pine", 2273, 4916), ("Pelican Valley", 3011, 5782),
                   ("Gellhorn", 2034, 3531), ("Frogswater", 2561, 2716),
                   ("Emerald Springs", 2655, 3320), ("Moreau", 2977, 1311),
                   ("Manifest Canyon", 2249, 2331), ("Belpoint", 1014, 4336),
                   ("Vinewood Beach", 4558, 2648), ("Sabal Palms", 4065, 2550),
                   ("Tequesta Retreat", 4206, 4679),
                   ("North Kelly County", 2837, 2212), ("South Kelly County", 2278, 3991),
                   ("North Leonard County", 3455, 1996), ("South Leonard County", 3505, 3422),
                   ("East Lummox County", 3678, 1401), ("South West Lummox County", 2216, 1897)]:
    lab_(n_, "village", 3 if "County" not in n_ else 4, px, py)
for n_, px, py in [("Starfish Island", 4534, 4058), ("Dalton Island", 4994, 4698),
                   ("Gloriana Key", 4599, 4938), ("Leaf Links", 4472, 3300),
                   ("Washington Island", 4788, 3422), ("Penmarch Isle", 4609, 3497),
                   ("Oldby Island", 4824, 3615), ("Rialto Islands", 4422, 3691),
                   ("Casanova Island", 4592, 3739), ("Catalan Island", 4314, 3806),
                   ("Vespucci Island", 4472, 3845), ("Waxman Island", 4451, 4209),
                   ("Salton Memorial Island", 4520, 3928), ("Catalan Key", 4206, 5071),
                   ("Hyde Island", 3317, 911), ("Saint Attaway Islands", 3052, 1041),
                   ("Frampton Islands", 3717, 1157), ("Featherstone Islands", 2198, 1240),
                   ("Little Hardin Island", 4472, 1962), ("Zephyr Islands", 1444, 2014),
                   ("Wild Hog Point", 1423, 3076), ("Crude Islands", 1090, 3453),
                   ("Sandbars", 790, 3200), ("Bobcat Key", 1895, 5059),
                   ("Corsair Key", 3899, 5827), ("Shoeless Keys", 3492, 5987),
                   ("Riquezas Keys", 1260, 6554), ("Permit Keys", 2104, 6662),
                   ("Goose Key", 1609, 6684), ("Maroon Key", 2599, 6790),
                   ("Abismo Key", 2599, 7049)]:
    lab_(n_, "region", 4 if n_ not in ("Starfish Island", "Dalton Island", "Draper Island") else 3, px, py)
for n_, px, py in [("Buckskin Swamp", 2772, 3738), ("Richard Barebone State Park", 4129, 2094),
                   ("Leonida State Prison", 2327, 3637), ("Breakwater Quarry", 2501, 4601),
                   ("Gellhorn Raceway", 1734, 3437), ("Wild Hog Airfield", 1537, 2968),
                   ("MacAlister Gold Mine", 2715, 1339), ("Tallaloko Lakeside Resort", 3484, 1451),
                   ("Mount Hailes Country Club", 3835, 2159), ("Ambrosia Raceway Park", 3117, 2419),
                   ("Thrillbilly Mud Club", 2772, 2480), ("Ambrosia Rodeo Association", 3052, 2611),
                   ("Allied Crystal", 3167, 2944), ("Howe Dairy", 2520, 2973),
                   ("Tucker's Citrus Farms", 2733, 3021), ("Father Scrumpy's Red Apple Orchard", 2016, 2293),
                   ("Chateau Cellerica", 3654, 3008), ("Evergreen Mall of Waning Sands", 4155, 2727),
                   ("Fleeca Field", 3670, 3849), ("Sahara Arena", 4166, 4072), ("FLAM", 4149, 3982),
                   ("Tisha-Wocka Flea Market", 3195, 3957), ("Sahara Network Data Center", 2658, 4900),
                   ("Henry J Edwards Airport", 2104, 5193), ("Paradise RV Park", 2718, 5366),
                   ("Hamlet Correctional Institution", 3179, 5310), ("Boone Speedway", 3166, 5512),
                   ("T.H. Power Station", 3634, 5616), ("Vice City Oceanarium", 4259, 4844),
                   ("Courtland Park", 4127, 4956)]:
    lab_(n_, "landmark", 4, px, py)
for n_, px, py, rk in [("Okchiloha Bay", 2520, 1022, 3), ("Moreau River", 3241, 1152, 4),
                       ("Partridge Bay", 3642, 923, 3), ("Lake Tallaloko", 3642, 1617, 4),
                       ("Millport Basin", 4275, 1795, 3), ("San Malo Bay", 1915, 1693, 3),
                       ("Draper Bay", 1463, 2720, 3), ("Borrachero Sound", 1306, 3236, 3),
                       ("Capri Sound", 1254, 3999, 3), ("Tortoise Lake", 1799, 4108, 4),
                       ("Nehrling River", 2197, 4373, 4), ("Three Toe Lake", 2766, 4389, 4),
                       ("Bobcat Bight", 1602, 4677, 3), ("Tola Bay", 1989, 4978, 4),
                       ("Catalan Bay", 4796, 4557, 3), ("Peregrine Bay", 3708, 5816, 4),
                       ("Wetman Bay", 2628, 5935, 4), ("Leonida Bay", 2171, 6007, 2),
                       ("Cottonmouth Lake", 2943, 6052, 4), ("Gambit Bay", 3240, 6212, 4),
                       ("Leonida Straits", 1724, 7402, 2)]:
    lab_(n_, "water", rk, px, py)

# Snap non-water labels that sit just off land (label text drawn beside
# small islands) onto the nearest land pixel.
core = ndi.binary_erosion(land, structure=disk(3))
_, (siy, six) = ndi.distance_transform_edt(~core, return_indices=True)
labels = []
seen = set()
for name, kind, rank, px, py in L:
    if name in seen:
        continue
    seen.add(name)
    r, c = rc(px, py)
    if kind != "water" and not core[r, c]:
        r, c = siy[r, c], six[r, c]
        px, py = (c + 0.5) * DS, (r + 0.5) * DS
    x, y = to_m(px, py)
    labels.append(feature({"name": name, "kind": kind, "rank": rank},
                          {"type": "Point", "coordinates": [int(round(x)), int(round(y))]}))

land_km2 = land.sum() * (M_PER_PX * DS) ** 2 / 1e6
print("raster land area km2", round(land_km2, 2), "places", len(places), "labels", len(labels))

# ------------------------------------------------------------- write
meta = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "meta.json")))
out = {
    "id": "gta6-leonida",
    "name": "Leonida",
    "franchise": "Grand Theft Auto VI",
    "franchiseShort": "GTA VI",
    "scale": meta["scale"],
    "checks": meta["checks"],
    "sources": meta["sources"],
    "land": land_features,
    "places": places,
    "labels": labels,
}
with open(OUT, "w") as f:
    json.dump(out, f, separators=(",", ":"))
print("wrote", OUT, os.path.getsize(OUT), "bytes")
