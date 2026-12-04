# Export data/worlds-src/skyrim.json from the rasters built by holds.py.
# Usage: python3 -I export.py <workdir> <sr-locs.json> <meta.json> <out.json>
# Game units -> metres: 70 units per metre (1 unit = 1.428 cm, Creation Kit convention).
import json
import sys
import numpy as np
from PIL import Image
from scipy import ndimage as ndi
from skimage import measure

work, locs_p, meta_p, out = sys.argv[1:5]
grid = json.load(open(f"{work}/grid.json"))
X0, Y1, RES = grid["X0"], grid["Y1"], grid["RES"]
UPM = 70.0
land = np.asarray(Image.open(f"{work}/land.png")) > 0
water = (np.asarray(Image.open(f"{work}/water.png")) > 0) & land
holds = np.load(f"{work}/holds.npy")
hold_names = json.load(open(f"{work}/holds.json"))


def px_to_m(col, row):
    return (X0 + (col + 0.5) * RES) / UPM, (Y1 - (row + 0.5) * RES) / UPM


def g_to_m(x, y):
    return x / UPM, y / UPM


def m_to_px(xm, ym):
    return int((xm * UPM - X0) / RES), int((Y1 - ym * UPM) / RES)


def ring_area(r):
    return sum(r[i - 1][0] * r[i][1] - r[i][0] * r[i - 1][1] for i in range(len(r))) / 2


def trace(mask, tol=0.8, min_px=30, hole_px=300):
    polys = []
    lab, _ = ndi.label(mask)
    for i, sl in enumerate(ndi.find_objects(lab), start=1):
        comp = lab[sl] == i
        if comp.sum() < min_px:
            continue
        filled = ndi.binary_fill_holes(comp)
        hl, hn = ndi.label(filled & ~comp)
        parts = [(filled, False)] + [(hl == j, True) for j in range(1, hn + 1) if (hl == j).sum() >= hole_px]
        rings = []
        for m, is_hole in parts:
            cs = measure.find_contours(np.pad(m, 1).astype(np.float32), 0.5)
            if not cs:
                continue
            c = measure.approximate_polygon(max(cs, key=len), tol)
            r = []
            for row, col in c:
                X, Y = px_to_m(col - 1 + sl[1].start, row - 1 + sl[0].start)
                p = [round(X), round(Y)]
                if not r or r[-1] != p:
                    r.append(p)
            if r[0] != r[-1]:
                r.append(r[0])
            if len(r) < 4:
                continue
            if (ring_area(r) < 0) != is_hole:
                r.reverse()
            rings.append(r)
        if rings:
            polys.append(rings)
    return polys


def geom(polys):
    return {"type": "Polygon", "coordinates": polys[0]} if len(polys) == 1 else \
        {"type": "MultiPolygon", "coordinates": polys}


def feat(g, **props):
    return {"type": "Feature", "properties": props, "geometry": g}


land_polys = trace(land, tol=0.5, min_px=60)
features_land = [feat(geom(land_polys), name="Skyrim")]
water_polys = trace(water, tol=0.8, min_px=400)
features_water = [feat(geom([p]), kind="water") for p in water_polys]

places = []
for i, name in enumerate(hold_names, start=1):
    props = dict(name=name, kind="region", approx=True)
    if name.startswith("The "):
        props["aliases"] = [name[4:]]
    places.append(feat(geom(trace(holds == i, tol=0.8, min_px=300)), **props))

locs = json.load(open(locs_p))["locations"]
byname = {}
for l in locs:
    byname.setdefault(l["name"], l)


def comp_at(mask, xm, ym):
    lab, _ = ndi.label(mask)
    c, r = m_to_px(xm, ym)
    best = None
    for dr in range(-6, 7):
        for dc in range(-6, 7):
            rr, cc = r + dr, c + dc
            if 0 <= rr < mask.shape[0] and 0 <= cc < mask.shape[1] and lab[rr, cc]:
                best = lab[rr, cc]
                break
        if best:
            break
    return (lab == best) if best else None


LAKES = [("Lake Ilinalta", "Falkreath Hold"), ("Lake Honrich", "The Rift"), ("Lake Geir", "The Rift")]
for name, parent in LAKES:
    l = byname[name]
    m = comp_at(water, *g_to_m(float(l["x"]), float(l["y"])))
    if m is None:
        print("lake not found:", name)
        continue
    places.append(feat(geom(trace(m, tol=0.8, min_px=100, hole_px=10**9)[:1]), name=name, kind="lake",
                       parent=parent))

# Labels ---------------------------------------------------------------------------------
labels = []


def add(name, kind, rank, xm, ym):
    labels.append(feat({"type": "Point", "coordinates": [round(xm), round(ym)]}, name=name, kind=kind,
                       rank=rank))


BIG = {"Whiterun", "Solitude", "Windhelm", "Riften", "Markarth"}
SPECIAL = {"Throat of the World": ("mountain", 1), "High Hrothgar": ("landmark", 2),
           "College of Winterhold": ("landmark", 3), "Sky Haven Temple": ("landmark", 3),
           "Blackreach": None}
ICON = {  # iconType -> (kind, rank)
    2: ("village", 3), 3: ("village", 4), 28: ("village", 3), 11: ("landmark", 3),
    8: ("landmark", 4), 6: ("landmark", 4), 7: ("landmark", 4), 12: ("mountain", 4),
    18: ("landmark", 4), 0: ("water", 3), 45: ("landmark", 3),
}
CITY_ICONS = {36, 38, 40, 42, 44, 46, 48, 50, 52}
seen = set()
dropped = []
for l in locs:
    n, it = l["name"], l["iconType"]
    if "(CC)" in n or n == "Thieves Guild":  # Creation Club add-ons; the Ratway entrance
        continue
    n = n.replace(" (HF)", "").replace(" (DG)", "").replace(" (DB)", "")
    if n in seen:
        continue
    if n in SPECIAL:
        if SPECIAL[n] is None:
            continue
        kind, rank = SPECIAL[n]
    elif it in CITY_ICONS:
        kind, rank = ("city", 1) if n in BIG else ("town", 2)
    elif it in ICON:
        kind, rank = ICON[it]
    else:
        continue
    xm, ym = g_to_m(float(l["x"]), float(l["y"]))
    c, r = m_to_px(xm, ym)
    on_land = 0 <= r < land.shape[0] and 0 <= c < land.shape[1] and land[r, c]
    if kind != "water" and not on_land:
        dropped.append(n)
        continue
    seen.add(n)
    add(n, kind, rank, xm, ym)


def inner_point(mask):
    dt = ndi.distance_transform_edt(np.pad(mask, 1))[1:-1, 1:-1]
    r, c = np.unravel_index(np.argmax(dt), dt.shape)
    return px_to_m(c, r)


for i, name in enumerate(hold_names, start=1):
    add(name, "region", 1, *inner_point(holds == i))
add("Sea of Ghosts", "water", 2, *g_to_m(20000, 140000))

lines = []
doc = {
    "id": "skyrim", "name": "Skyrim", "franchise": "The Elder Scrolls V: Skyrim", "franchiseShort": "Skyrim",
    "scale": {}, "checks": [], "sources": [],
    "land": features_land, "water": features_water, "places": places, "labels": labels,
}
doc.update(json.load(open(meta_p)))
json.dump(doc, open(out, "w"), separators=(",", ":"))
print("land polys", len(land_polys), "water", len(water_polys), "places", len(places), "labels", len(labels))
print("dropped off-land labels:", len(dropped), dropped[:30])
