"""Fit the affine pixel<->game transform to the game's own path nodes.

Road nodes should sit on land, boat nodes on water. We blur the satellite
water mask into a soft probability and maximise agreement with Nelder-Mead,
starting from the published Leaflet constants.

Usage: python3 -I calibrate_fit.py <rawdir>
"""
import os
import sys

import numpy as np
from scipy import ndimage, optimize

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import AX, AY, BX, BY, load_nodes, load_rgb, to_px, water_mask  # noqa: E402

raw = sys.argv[1]
Z = 4
sat = load_rgb(os.path.join(raw, "satelite_z4.png"))
wm = water_mask(sat).astype(float)
soft = ndimage.gaussian_filter(wm, 2.0)
nodes = load_nodes(os.path.join(raw, "nodes", "nodes.json"))
road = nodes[(nodes[:, 3] == 0) & (nodes[:, 4] == 0)]
boat = nodes[nodes[:, 3] == 1]


def sample(px, py):
    return ndimage.map_coordinates(soft, [py, px], order=1, mode="nearest")


def loss(p):
    ax, bx, ay, by = p
    rx, ry = to_px(road[:, 0], road[:, 1], Z, ax, bx, ay, by)
    bxp, byp = to_px(boat[:, 0], boat[:, 1], Z, ax, bx, ay, by)
    return np.mean(sample(rx, ry)) + np.mean(1 - sample(bxp, byp))


def hard(p):
    ax, bx, ay, by = p
    out = []
    for pts, ww in ((road, 0), (boat, 1)):
        px, py = to_px(pts[:, 0], pts[:, 1], Z, ax, bx, ay, by)
        px = np.clip(np.round(px).astype(int), 0, 4095)
        py = np.clip(np.round(py).astype(int), 0, 4095)
        out.append(float(np.mean(wm[py, px] == ww)))
    return out


starts = {
    "published": [AX, BX, AY, BY],
    "grid": [0.330001 / 16, 1877.51 / 16, -0.33 / 16, 2762.0 / 16],
}
for name, p0 in starts.items():
    res = optimize.minimize(loss, p0, method="Nelder-Mead",
                            options={"xatol": 1e-7, "fatol": 1e-7, "maxiter": 4000,
                                     "initial_simplex": None})
    print(name, "start loss %.5f hard %s" % (loss(p0), hard(p0)))
    print(name, "fit   loss %.5f hard %s params %s" % (res.fun, hard(res.x), list(res.x)))
    print("   m/px at z4: x %.4f y %.4f" % (1 / (res.x[0] * 16), 1 / (-res.x[2] * 16)))
