"""Print texture colors at known game coordinates (to pick water thresholds).
Usage: python3 -I sample_colors.py <texture.png>"""
import sys

import numpy as np
from PIL import Image

im = np.asarray(Image.open(sys.argv[1]).convert("RGB")).astype(int)
H, W, _ = im.shape
mpp = 12000 / W

pts = {
    "east sea": (4900, 1000),
    "lanayru sea": (4675, -197),
    "necluda sea": (4141, 2845),
    "akkala sea": (4812, -3429),
    "south sea": (3000, 3900),
    "lake hylia": (-149, 2521),
    "lake hylia2": (17, 2262),
    "lake akkala": (3924, -1497),
    "moat": (-584, -947),
    "moat2": (51, -1028),
    "field": (-459, 582),
    "snow": (-3079, -3025),
    "desert": (-3682, 3429),
    "caldera": (2563, -2971),
    "lake totori": (-3608, -1941),
    "hylia river": (126, 1755),
    "korok": (428, -2137),
    "mt lanayru": (3898, 1418),
    "eventide": (4605, 3647),
    "lurelin": (3009, 3478),
    "kara kara": (-3238, 2558),
}
for name, (x, z) in pts.items():
    c = int((x + 6000) / mpp)
    r = int((z + 5000) / mpp)
    p = im[r - 1:r + 2, c - 1:c + 2].reshape(-1, 3).mean(0)
    print(f"{name:14s} {p.round().astype(int)}  b-r={p[2]-p[0]:.0f} b-g={p[2]-p[1]:.0f}")

# histogram of b-r inside the playable rect
c0, c1 = int(1000 / mpp), int(11000 / mpp)
r0, r1 = int(1000 / mpp), int(9000 / mpp)
sub = im[r0:r1, c0:c1]
d = sub[..., 2] - sub[..., 0]
hist, edges = np.histogram(d, bins=range(-120, 80, 5))
for h, e in zip(hist, edges):
    print(f"{e:5d} {h}")
