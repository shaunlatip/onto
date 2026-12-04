"""Check the game -> image transform for the GTA IV in-game map.

Land markers (pigeons, car thefts, strangers, stunt jumps, seagulls, ...
from ehgames.com, game coordinates) should sit on land. We blur the land
mask and refit (sx, ox, sy, oy) with Nelder-Mead from the published
Leaflet constants, then report how far the fit moves.

Usage: python3 -I calibrate.py <rawdir>
"""
import os
import sys

import numpy as np
from scipy import ndimage, optimize

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import PUBLISHED, load_markers, load_rgb, to_px, water_mask  # noqa: E402

raw = sys.argv[1]
img = load_rgb(os.path.join(raw, "full_map.jpg"))
wm = ndimage.median_filter(water_mask(img).astype(np.uint8), 5).astype(float)
H, W = wm.shape
LAND = ["pigeons", "car_thefts", "strangers", "stunt_jumps", "window_cleaning_platforms",
        "seagulls_bogt", "seagulls_tlad"]
pts = np.vstack([load_markers(os.path.join(raw, "marker", f + ".js")) for f in LAND])
print("land markers:", len(pts))


def frac_water(p, blur):
    px, py = to_px(pts[:, 0], pts[:, 1], p)
    return ndimage.map_coordinates(blur, [py, px], order=1, mode="nearest")


def hard(p):
    px, py = to_px(pts[:, 0], pts[:, 1], p)
    px = np.clip(np.round(px).astype(int), 0, W - 1)
    py = np.clip(np.round(py).astype(int), 0, H - 1)
    return float(np.mean(wm[py, px] == 0))


print("published: on land %.4f" % hard(PUBLISHED))
for sigma in (8, 4, 2):
    blur = ndimage.gaussian_filter(wm, sigma)
    res = optimize.minimize(lambda p: np.mean(frac_water(p, blur)), PUBLISHED, method="Nelder-Mead",
                            options={"xatol": 1e-6, "fatol": 1e-8, "maxiter": 4000})
    p = res.x
    print("sigma %d fit: sx %.5f ox %.2f sy %.5f oy %.2f  on land %.4f  (sx/pub %.4f, sy/pub %.4f)" % (
        sigma, p[0], p[1], p[2], p[3], hard(p), p[0] / PUBLISHED[0], p[2] / PUBLISHED[2]))
# Square-pixel variant: one scale for both axes.
blur = ndimage.gaussian_filter(wm, 4)
sq = optimize.minimize(lambda q: np.mean(frac_water((q[0], q[1], q[0], q[2]), blur)),
                       [PUBLISHED[0], PUBLISHED[1], PUBLISHED[3]], method="Nelder-Mead",
                       options={"xatol": 1e-6, "fatol": 1e-8, "maxiter": 4000})
q = sq.x
print("square fit: s %.5f ox %.2f oy %.2f on land %.4f" % (q[0], q[1], q[2], hard((q[0], q[1], q[0], q[2]))))
