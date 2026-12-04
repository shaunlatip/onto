"""Find the game-coordinate frame of the map image.

Reads every Vice City IPL placement (SAxVCxLC, translated by +8250,-8250),
undoes the translation, and grid-searches the image frame (left, top, size in
meters) that puts the most object positions on land.

Usage: python3 -I fit.py <work dir>
"""
import glob
import sys

import numpy as np
from PIL import Image
from scipy import ndimage as ndi

WORK = sys.argv[1]
pts = []
per_file = {}
for p in glob.glob(f"{WORK}/raw/saxvcxlc/SAxVCxLC_source/base/data/maps/VC/*/*.[Ii][Pp][Ll]"):
    name = p.split("/")[-2]
    if name in ("leveldes",):
        continue
    sec = None
    for line in open(p, errors="ignore"):
        s = line.strip()
        if s in ("inst", "end", "cull", "occl", "zone", "pick", "path"):
            sec = s
            continue
        if sec != "inst" or not s or s.startswith("#"):
            continue
        f = [t.strip() for t in s.split(",")]
        try:
            x, y = float(f[3]) - 8250, float(f[4]) + 8250
        except (ValueError, IndexError):
            continue
        pts.append((x, y))
        per_file.setdefault(name, []).append((x, y))
pts = np.array(pts)
print("points", len(pts), "x", pts[:, 0].min(), pts[:, 0].max(), "y", pts[:, 1].min(), pts[:, 1].max())
for k, v in sorted(per_file.items()):
    v = np.array(v)
    print(f"{k:10s} n={len(v):4d} cx={v[:,0].mean():7.0f} cy={v[:,1].mean():7.0f} "
          f"x[{v[:,0].min():6.0f},{v[:,0].max():6.0f}] y[{v[:,1].min():6.0f},{v[:,1].max():6.0f}]")

im = np.asarray(Image.open(f"{WORK}/base.png").convert("RGB")).astype(np.int16)
water = (np.abs(im[..., 0] - 152) + np.abs(im[..., 1] - 202) + np.abs(im[..., 2] - 255)) < 60
land = ~water
# tolerate objects a few meters off the drawn coast
land = ndi.binary_dilation(land, iterations=4)
N = land.shape[0]


def score(left, top, size):
    c = ((pts[:, 0] - left) / size * N).astype(int)
    r = ((top - pts[:, 1]) / size * N).astype(int)
    ok = (c >= 0) & (c < N) & (r >= 0) & (r < N)
    return land[r[ok], c[ok]].sum() / len(pts)


best = (0, None)
for size in np.arange(3000, 4201, 50):
    for left in np.arange(-2700, -1799, 25):
        for top in np.arange(1400, 2301, 25):
            s = score(left, top, size)
            if s > best[0]:
                best = (s, (left, top, size))
print("coarse", best)
s0, (l0, t0, z0) = best
for size in np.arange(z0 - 50, z0 + 51, 5):
    for left in np.arange(l0 - 25, l0 + 26, 5):
        for top in np.arange(t0 - 25, t0 + 26, 5):
            s = score(left, top, size)
            if s > best[0]:
                best = (s, (left, top, size))
print("fine", best)
print("assumed frame -2400,2000,4000:", score(-2400, 2000, 4000))

# Continuous refinement: minimise the mean (capped) distance from each object
# to drawn land, with independent x and y scales.
dist = ndi.distance_transform_edt(~(~water))  # distance to nearest land pixel


def cost(left, top, sx, sy):
    c = np.clip(((pts[:, 0] - left) / sx * N).astype(int), 0, N - 1)
    r = np.clip(((top - pts[:, 1]) / sy * N).astype(int), 0, N - 1)
    return np.minimum(dist[r, c], 40).mean()


l0, t0, z0 = best[1]
cur = (cost(l0, t0, z0, z0), (l0, t0, z0, z0))
for step in (8, 4, 2, 1):
    improved = True
    while improved:
        improved = False
        l, t, sx, sy = cur[1]
        for d in [(step, 0, 0, 0), (-step, 0, 0, 0), (0, step, 0, 0), (0, -step, 0, 0),
                  (0, 0, step, 0), (0, 0, -step, 0), (0, 0, 0, step), (0, 0, 0, -step)]:
            cand = (l + d[0], t + d[1], sx + d[2], sy + d[3])
            cc = cost(*cand)
            if cc < cur[0]:
                cur = (cc, cand)
                improved = True
print("refined (mean px to land, left, top, size_x, size_y):", cur)
l, t, sx, sy = cur[1]
print("frame x", l, l + sx, "y", t - sy, t, "m/px", sx / N, sy / N)
print("land-hit at refined frame:", score(l, t, (sx + sy) / 2))
