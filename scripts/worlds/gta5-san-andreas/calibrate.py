"""Check the pixel <-> game calibration for the GTA V tiles.

1. Grid tiles: find the red x=0 / y=0 axes and the blue 100-unit lines, fit
   pixels-per-unit and origin directly.
2. Satellite tiles: project the game's path nodes (DurtyFree nodes.json) and
   measure how many road nodes land on land and boat nodes on water, for the
   published constants and small perturbations of them.

Usage: python3 -I calibrate.py <rawdir>
"""
import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import AX, AY, BX, BY, load_nodes, load_rgb, to_px, water_mask  # noqa: E402

raw = sys.argv[1]
Z = 4

# --- grid tiles ---------------------------------------------------------
g = load_rgb(os.path.join(raw, "grid_z4.png"))
r, gg, b = g[..., 0], g[..., 1], g[..., 2]
red = (r > 180) & (gg < 80) & (b < 80)
blue = (b > 180) & (r < 80) & (gg < 80)
col_red = red.sum(axis=0)
row_red = red.sum(axis=1)
print("red axis column(s):", np.where(col_red > col_red.max() * 0.5)[0])
print("red axis row(s):", np.where(row_red > row_red.max() * 0.5)[0])
col_blue = blue.sum(axis=0)
row_blue = blue.sum(axis=1)
cols = np.where(col_blue > 0.25 * 4096)[0]
rows = np.where(row_blue > 0.25 * 4096)[0]


def centers(idx):
    out, cur = [], [idx[0]]
    for i in idx[1:]:
        if i - cur[-1] <= 1:
            cur.append(i)
        else:
            out.append(np.mean(cur))
            cur = [i]
    out.append(np.mean(cur))
    return np.array(out)


cc, rc = centers(cols), centers(rows)
print("blue columns:", len(cc), "median spacing", np.median(np.diff(cc)))
print("blue rows:", len(rc), "median spacing", np.median(np.diff(rc)))
# Fit px = a*x + b using lines at multiples of 100 relative to red axis.
x0 = np.mean(np.where(col_red > col_red.max() * 0.5)[0])
y0 = np.mean(np.where(row_red > row_red.max() * 0.5)[0])
sp_x = np.median(np.diff(cc))
sp_y = np.median(np.diff(rc))
kx = np.round((cc - x0) / sp_x)
ky = np.round((rc - y0) / sp_y)
ax_fit = np.polyfit(kx * 100, cc, 1)
ay_fit = np.polyfit(ky * -100, rc, 1)
print("grid fit px = %.6f*x + %.2f  (published %.6f*x + %.2f)" % (ax_fit[0], ax_fit[1], AX * 16, BX * 16))
print("grid fit py = %.6f*y + %.2f  (published %.6f*y + %.2f)" % (ay_fit[0], ay_fit[1], AY * 16, BY * 16))

# --- nodes vs satellite water mask ---------------------------------------
sat = load_rgb(os.path.join(raw, "satelite_z4.png"))
wm = water_mask(sat)
nodes = load_nodes(os.path.join(raw, "nodes", "nodes.json"))
road = nodes[(nodes[:, 3] == 0) & (nodes[:, 4] == 0)]
boat = nodes[nodes[:, 3] == 1]
print("nodes: road", len(road), "boat", len(boat))


def score(ax, bx, ay, by):
    out = []
    for pts, want_water in ((road, False), (boat, True)):
        px, py = to_px(pts[:, 0], pts[:, 1], Z, ax, bx, ay, by)
        px = np.clip(np.round(px).astype(int), 0, 4095)
        py = np.clip(np.round(py).astype(int), 0, 4095)
        w = wm[py, px]
        out.append(np.mean(w == want_water))
    return out


print("published constants: road-on-land %.4f, boat-on-water %.4f" % tuple(score(AX, BX, AY, BY)))
print("grid-fit constants:  road-on-land %.4f, boat-on-water %.4f" % tuple(
    score(ax_fit[0] / 16, ax_fit[1] / 16, ay_fit[0] / 16, ay_fit[1] / 16)))
best = None
for dsx in (-0.01, -0.005, 0, 0.005, 0.01):
    for dsy in (-0.01, -0.005, 0, 0.005, 0.01):
        for dbx in (-0.3, 0, 0.3):
            for dby in (-0.3, 0, 0.3):
                s = score(AX * (1 + dsx), BX + dbx, AY * (1 + dsy), BY + dby)
                if best is None or s[0] > best[0][0]:
                    best = (s, dsx, dsy, dbx, dby)
print("best perturbation (road-on-land, boat-on-water), dsx, dsy, dbx, dby:", best)
