"""Raster mask -> GeoJSON polygon helpers (numpy, scipy, scikit-image only).

Pixel (row r, col c) has its centre at image coords (c + 0.5, r + 0.5).
`to_m(x_img, y_img) -> (east_m, north_m)` maps image coords to planar meters.
"""
import numpy as np
from scipy import ndimage
from skimage import measure

EIGHT = np.ones((3, 3), bool)


def ring_area(ring):
    a = 0.0
    n = len(ring)
    for i in range(n):
        x1, y1 = ring[i]
        x2, y2 = ring[(i + 1) % n]
        a += x1 * y2 - x2 * y1
    return a / 2.0


SIGMA = 0.0  # set >0 to trace a lightly blurred mask (smoother coast)


def _contour(mask, tol):
    """Longest outline of a padded boolean mask as (row, col) points."""
    f = np.pad(mask, 3).astype(float)
    if SIGMA > 0:
        f = ndimage.gaussian_filter(f, SIGMA)
    cs = measure.find_contours(f, 0.5)
    if not cs:
        return None
    c = max(cs, key=len)
    c = measure.approximate_polygon(c, tolerance=tol)
    return c - 3.0  # undo pad


def _to_ring(contour, r0, c0, to_m, ccw, nd):
    pts = []
    for r, c in contour:
        x, y = to_m(c + c0 + 0.5, r + r0 + 0.5)
        p = [round(x, nd) if nd else int(round(x)), round(y, nd) if nd else int(round(y))]
        if not pts or pts[-1] != p:
            pts.append(p)
    if len(pts) > 1 and pts[0] == pts[-1]:
        pts.pop()
    if len(pts) < 3:
        return None
    if (ring_area(pts) > 0) != ccw:
        pts.reverse()
    pts.append(list(pts[0]))
    return pts


def mask_to_polygons(mask, to_m, tol=1.0, min_px=50, min_hole_px=50, nd=0):
    """Return a list of polygons [[outer, hole, ...], ...] in meters."""
    lab, n = ndimage.label(mask, structure=EIGHT)
    polys = []
    for i, sl in enumerate(ndimage.find_objects(lab), start=1):
        if sl is None:
            continue
        sub = lab[sl] == i
        if sub.sum() < min_px:
            continue
        r0, c0 = sl[0].start, sl[1].start
        filled = ndimage.binary_fill_holes(sub)
        outer = _contour(filled, tol)
        if outer is None:
            continue
        ring = _to_ring(outer, r0, c0, to_m, True, nd)
        if ring is None:
            continue
        rings = [ring]
        holes = filled & ~sub
        hl, hn = ndimage.label(holes)
        for j, hsl in enumerate(ndimage.find_objects(hl), start=1):
            if hsl is None:
                continue
            hm = hl[hsl] == j
            if hm.sum() < min_hole_px:
                continue
            hc = _contour(hm, tol)
            if hc is None:
                continue
            hr = _to_ring(hc, r0 + hsl[0].start, c0 + hsl[1].start, to_m, False, nd)
            if hr is not None and len(hr) >= 4:
                rings.append(hr)
        polys.append(rings)
    return polys


def geometry(polys):
    if not polys:
        return None
    if len(polys) == 1:
        return {"type": "Polygon", "coordinates": polys[0]}
    return {"type": "MultiPolygon", "coordinates": polys}


def interior_point(mask):
    """Pixel (row, col) deepest inside the mask (max distance to edge)."""
    d = ndimage.distance_transform_edt(np.pad(mask, 1))[1:-1, 1:-1]
    r, c = np.unravel_index(np.argmax(d), d.shape)
    return r, c


def disk(radius):
    y, x = np.ogrid[-radius:radius + 1, -radius:radius + 1]
    return x * x + y * y <= radius * radius
