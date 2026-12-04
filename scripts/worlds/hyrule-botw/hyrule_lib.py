"""Shared raster/vector helpers for the Hyrule worlds (BOTW and TOTK).

Both games use the same field: game units are meters, x grows east, z grows
south. The objmap map textures cover x -6000..6000, z -5000..5000 at
3000 x 2500 px (4 m/px). The playable field (map units A-1..J-8, the extent
of every tower region and field-map area in the game data) is
x -5000..5000, z -4000..4000, i.e. 10 x 8 km.

Output coordinates are [x, y] meters with y = -z (north up).
"""
import json
import math

import numpy as np
from matplotlib.path import Path as MplPath
from PIL import Image
from scipy import ndimage as ndi
from skimage import draw, measure, morphology

MPP = 4.0                      # meters per texture pixel
X0, X1 = -5000.0, 5000.0       # playable field, game units (= meters)
Z0, Z1 = -4000.0, 4000.0
W = int((X1 - X0) / MPP)       # 2500
H = int((Z1 - Z0) / MPP)       # 2000


# ---------------------------------------------------------------- texture

def load_field_texture(path):
    """Load a 12 x 10 km objmap texture and crop it to the playable field."""
    im = np.asarray(Image.open(path).convert("RGB")).astype(np.int16)
    full_w = im.shape[1]
    mpp = 12000.0 / full_w
    assert abs(mpp - MPP) < 1e-6, f"expected 4 m/px texture, got {mpp}"
    c0 = int((X0 + 6000) / MPP)
    r0 = int((Z0 + 5000) / MPP)
    return im[r0:r0 + H, c0:c0 + W]


def water_mask(rgb):
    """Water on the objmap texture is blue-grey (b - r ~ +13..+20); land,
    snow, sand and lava all have b - r < -20."""
    return (rgb[..., 2] - rgb[..., 0]) > 5


def deep_sea_mask(rgb):
    """Open-ocean colour (33, 42, 46) - darker than lakes/shallows (52, 65, 70)."""
    d = rgb[..., 2] - rgb[..., 0]
    return (rgb[..., 0] < 42) & (d >= 9) & (d <= 17)


def sea_mask(rgb, open_radius=6):
    """Water connected to the open ocean along the east/south field edges.
    Opening first cuts rivers narrower than ~2 * open_radius px so the sea
    does not follow them inland."""
    water = water_mask(rgb)
    opened = morphology.binary_opening(water, morphology.disk(open_radius))
    lab, n = ndi.label(opened)
    deep = deep_sea_mask(rgb)
    edge = np.zeros_like(water)
    edge[:, -3:] = True       # east edge
    edge[-3:, :] = True       # south edge
    edge[:3, -800:] = True    # north edge, Akkala coast only
    out = np.zeros_like(water)
    # the open ocean: big components with deep-sea colour on the edge
    for i in np.unique(lab[edge & deep & opened]):
        if i and (lab == i).sum() * MPP * MPP > 0.2e6:
            out |= lab == i
    # shallow bays cut by the field edge (Faron Sea): any water component
    # that touches the south/east edge along more than 100 m
    se = np.zeros_like(water)
    se[:, -1] = True
    se[-1, :] = True
    for i in np.unique(lab[se & opened]):
        if i and (lab[se] == i).sum() * MPP > 100:
            out |= lab == i
    return out


def clean_land(land, min_island_m2=1500):
    land = morphology.remove_small_objects(land, int(min_island_m2 / (MPP * MPP)))
    # fill sea specks fully enclosed by land (lagoons < 0.02 km2)
    holes = ndi.binary_fill_holes(land) & ~land
    lab, n = ndi.label(holes)
    if n:
        sizes = ndi.sum(holes, lab, range(1, n + 1))
        small = np.isin(lab, np.nonzero(sizes * MPP * MPP < 0.02e6)[0] + 1)
        land = land | small
    return land


# ------------------------------------------------------------ coordinates

def game_to_px(x, z):
    """Game (x, z) -> fractional (col, row) in the field raster."""
    return (x - X0) / MPP - 0.5, (z - Z0) / MPP - 0.5


def px_to_xy(col, row):
    """Pixel (col, row) -> output meters [x, y] with y north."""
    x = X0 + (col + 0.5) * MPP
    z = Z0 + (row + 0.5) * MPP
    return x, -z


def pixel_of(x, z):
    c, r = game_to_px(x, z)
    return int(round(min(max(r, 0), H - 1))), int(round(min(max(c, 0), W - 1)))


# --------------------------------------------------------- rasterize/trace

def polys_of(geom):
    if geom["type"] == "Polygon":
        return [geom["coordinates"]]
    if geom["type"] == "MultiPolygon":
        return geom["coordinates"]
    raise ValueError(geom["type"])


def rasterize(geoms):
    """Rasterize game-coordinate GeoJSON polygons ([x, z] pairs) to the field."""
    m = np.zeros((H, W), bool)
    for g in geoms:
        for poly in polys_of(g):
            for k, ring in enumerate(poly):
                a = np.asarray([p[:2] for p in ring], float)
                cols, rows = game_to_px(a[:, 0], a[:, 1])
                rr, cc = draw.polygon(rows, cols, shape=(H, W))
                if k == 0:
                    m[rr, cc] = True
                else:
                    m[rr, cc] = False
    return m


def ring_area(r):
    a = np.asarray(r, float)
    x, y = a[:, 0], a[:, 1]
    return 0.5 * float(np.sum(x[:-1] * y[1:] - x[1:] * y[:-1]))


def trace(mask, tol_px=1.0, min_area_m2=2000.0):
    """Trace a boolean raster into GeoJSON polygon coordinates (meters, y north).
    Returns a list of polygons, each [outer, *holes], outer CCW, holes CW."""
    pad = np.pad(mask.astype(np.float32), 1)
    contours = measure.find_contours(pad, 0.5)
    rings = []
    for c in contours:
        if len(c) < 4:
            continue
        if not np.allclose(c[0], c[-1]):
            c = np.vstack([c, c[:1]])
        c = measure.approximate_polygon(c, tolerance=tol_px)
        if len(c) < 4:
            continue
        rows = c[:, 0] - 1
        cols = c[:, 1] - 1
        x, y = px_to_xy(cols, rows)
        xy = np.round(np.stack([x, y], 1))
        # drop consecutive duplicates after rounding
        keep = np.ones(len(xy), bool)
        keep[1:] = np.any(xy[1:] != xy[:-1], axis=1)
        xy = xy[keep]
        if len(xy) < 4 or not np.array_equal(xy[0], xy[-1]):
            if len(xy) >= 3:
                xy = np.vstack([xy, xy[:1]])
            else:
                continue
        if len(xy) < 4:
            continue
        a = ring_area(xy)
        if abs(a) < 1.0:
            continue
        rings.append(xy)
    if not rings:
        return []
    # classify rings by nesting depth (even = outer, odd = hole)
    paths = [MplPath(r[:-1]) for r in rings]
    areas = [abs(ring_area(r)) for r in rings]
    order = np.argsort(areas)[::-1]
    depth = {}
    parent = {}
    for idx in order:
        pt = _interior_probe(rings[idx])
        containers = [j for j in order if j != idx and areas[j] > areas[idx] and paths[j].contains_point(pt)]
        depth[idx] = len(containers)
        if containers:
            parent[idx] = min(containers, key=lambda j: areas[j])
    polys = {}
    for idx in order:
        if depth[idx] % 2 == 0:
            if areas[idx] >= min_area_m2:
                polys[idx] = [_orient(rings[idx], ccw=True)]
    for idx in order:
        if depth[idx] % 2 == 1:
            p = parent.get(idx)
            if p in polys and areas[idx] >= min_area_m2 / 4:
                polys[p].append(_orient(rings[idx], ccw=False))
    return [[r.astype(int).tolist() for r in rings_] for rings_ in polys.values()]


def _interior_probe(ring):
    # a vertex of the ring nudged slightly is fine for nesting tests against
    # other (non-touching) rings
    return ring[0]


def _orient(r, ccw):
    a = ring_area(r)
    if (a > 0) != ccw:
        return r[::-1]
    return r


def geometry(polys):
    if not polys:
        return None
    if len(polys) == 1:
        return {"type": "Polygon", "coordinates": polys[0]}
    return {"type": "MultiPolygon", "coordinates": polys}


def geom_area(geom):
    t = 0.0
    for p in polys_of(geom):
        t += abs(ring_area(p[0])) - sum(abs(ring_area(h)) for h in p[1:])
    return t


def count_vertices(geom):
    return sum(len(r) for p in polys_of(geom) for r in p)


def feature(geom, **props):
    return {"type": "Feature", "properties": props, "geometry": geom}


def point(x, z, **props):
    return {"type": "Feature", "properties": props,
            "geometry": {"type": "Point", "coordinates": [int(round(x)), int(round(-z))]}}


def component_at(mask, x, z, search_px=25):
    """Connected component of mask containing (or nearest to) game point."""
    lab, n = ndi.label(mask)
    r, c = pixel_of(x, z)
    if lab[r, c]:
        return lab == lab[r, c]
    r0, r1 = max(r - search_px, 0), min(r + search_px + 1, H)
    c0, c1 = max(c - search_px, 0), min(c + search_px + 1, W)
    win = lab[r0:r1, c0:c1]
    if not win.any():
        return None
    rr, cc = np.nonzero(win)
    d = (rr + r0 - r) ** 2 + (cc + c0 - c) ** 2
    k = np.argmin(d)
    return lab == win[rr[k], cc[k]]


def save(world, path):
    with open(path, "w") as f:
        json.dump(world, f, separators=(",", ":"))
