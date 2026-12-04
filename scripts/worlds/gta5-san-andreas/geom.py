"""Raster mask -> GeoJSON polygon helpers (numpy + scikit-image only)."""
import numpy as np
from scipy import ndimage
from skimage import measure


def ring_area(r):
    x, y = r[:, 0], r[:, 1]
    return 0.5 * np.sum(x * np.roll(y, -1) - np.roll(x, -1) * y)


def _trace(mask, tol):
    """Outer contour of a single filled component, as (row, col) array."""
    pad = np.pad(mask, 1).astype(float)
    cs = measure.find_contours(pad, 0.5)
    c = max(cs, key=len) - 1.0  # undo padding
    if tol > 0:
        c = measure.approximate_polygon(c, tol)
    return c


def mask_to_polygons(mask, to_xy, tol=1.0, min_px=50, min_hole_px=None, round_to=1):
    """Return a list of polygons [[outer, hole, ...], ...] in output coords.

    mask: bool array. to_xy(cols, rows) -> (x, y) arrays.
    Components smaller than min_px pixels are dropped; holes smaller than
    min_hole_px (default min_px) are filled.
    """
    if min_hole_px is None:
        min_hole_px = min_px
    lab, n = ndimage.label(mask)
    if n == 0:
        return []
    sizes = ndimage.sum(mask, lab, index=np.arange(1, n + 1))
    slices = ndimage.find_objects(lab)
    polys = []
    for i, sl in enumerate(slices):
        if sizes[i] < min_px:
            continue
        r0, c0 = sl[0].start, sl[1].start
        comp = lab[sl] == i + 1
        filled = ndimage.binary_fill_holes(comp)
        outer = _ring(_trace(filled, tol), r0, c0, to_xy, round_to, ccw=True)
        if outer is None:
            continue
        rings = [outer]
        holes = filled & ~comp
        hl, hn = ndimage.label(holes)
        if hn:
            hs = ndimage.sum(holes, hl, index=np.arange(1, hn + 1))
            hsl = ndimage.find_objects(hl)
            for j, hsli in enumerate(hsl):
                if hs[j] < min_hole_px:
                    continue
                hm = hl[hsli] == j + 1
                h = _ring(_trace(hm, tol), r0 + hsli[0].start, c0 + hsli[1].start, to_xy, round_to, ccw=False)
                if h is not None:
                    rings.append(h)
        polys.append(rings)
    return polys


def _ring(c, r0, c0, to_xy, round_to, ccw):
    rows = c[:, 0] + r0
    cols = c[:, 1] + c0
    x, y = to_xy(cols, rows)
    pts = np.stack([x, y], axis=1)
    pts = np.round(pts / round_to) * round_to
    # drop consecutive duplicates
    keep = np.ones(len(pts), bool)
    keep[1:] = np.any(np.diff(pts, axis=0) != 0, axis=1)
    pts = pts[keep]
    if len(pts) < 4:
        return None
    if np.any(pts[0] != pts[-1]):
        pts = np.vstack([pts, pts[:1]])
    if len(pts) < 4:
        return None
    a = ring_area(pts)
    if a == 0:
        return None
    if (a > 0) != ccw:
        pts = pts[::-1]
    out = pts.astype(int).tolist() if round_to >= 1 else pts.tolist()
    return out


def polygons_to_geometry(polys):
    if len(polys) == 1:
        return {"type": "Polygon", "coordinates": polys[0]}
    return {"type": "MultiPolygon", "coordinates": polys}


def label_point(mask):
    """Interior point farthest from the mask edge (row, col), largest component."""
    lab, n = ndimage.label(mask)
    if n == 0:
        return None
    sizes = ndimage.sum(mask, lab, index=np.arange(1, n + 1))
    big = lab == (int(np.argmax(sizes)) + 1)
    d = ndimage.distance_transform_edt(np.pad(big, 1))[1:-1, 1:-1]
    r, c = np.unravel_index(int(np.argmax(d)), d.shape)
    return r, c
