# Build Skyrim land / water / hold rasters in game units.
# Usage: python3 -I holds.py <geo.json> <day_z3.png> <workdir>
# Grid: 280 game units (4 m) per pixel, y up = row 0 at the north edge.
import json
import sys
import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage as ndi
from skimage.segmentation import watershed

Image.MAX_IMAGE_PIXELS = None
geo = json.load(open(sys.argv[1]))
render_p, work = sys.argv[2], sys.argv[3]
RES = 280.0  # game units per px (4 m at 70 units/m)

land_sp = [sp for sp in geo["land"] if len(sp) >= 20]  # drops the frame + degenerate bits
allp = np.concatenate([np.array(sp) for sp in land_sp])
X0, Y1 = allp[:, 0].min() - 3000, allp[:, 1].max() + 3000
X1, Y0 = allp[:, 0].max() + 3000, allp[:, 1].min() - 3000
W, H = int((X1 - X0) / RES) + 1, int((Y1 - Y0) / RES) + 1
json.dump({"X0": X0, "Y1": Y1, "RES": RES, "W": W, "H": H}, open(f"{work}/grid.json", "w"))


def to_px(p):
    return ((p[0] - X0) / RES, (Y1 - p[1]) / RES)


img = Image.new("L", (W, H), 0)
dr = ImageDraw.Draw(img)
for sp in land_sp:
    dr.polygon([to_px(p) for p in sp], fill=1)
land = np.asarray(img) > 0
print("grid", W, H, "land km2", land.sum() * (RES / 70) ** 2 / 1e6)

# Water from the UESP render, resampled onto the grid (nearest).
L, T, R, B = -233600, 208900, 291000, -316000
Z = 2048
ren = np.asarray(Image.open(render_p).convert("RGB")).astype(np.int16)
gx = X0 + (np.arange(W) + 0.5) * RES
gy = Y1 - (np.arange(H) + 0.5) * RES
cols = np.clip(((gx - L) / (R - L) * Z).astype(int), 0, ren.shape[1] - 1)
rows = np.clip(((T - gy) / (T - B) * Z).astype(int), 0, ren.shape[0] - 1)
rr = ren[rows][:, cols]
r, g, b = rr[..., 0], rr[..., 1], rr[..., 2]
water = ((g - r) > 24) & ((b - r) > 12) & (g > 95) & (g < 175)
water = ndi.binary_opening(water, iterations=2)
water = ndi.binary_closing(water, iterations=2)
lab, n = ndi.label(water & land)
sizes = ndi.sum(water & land, lab, range(1, n + 1))
water = np.isin(lab, 1 + np.flatnonzero(sizes >= 400))  # >= ~0.006 km²
Image.fromarray((land * 255).astype(np.uint8)).save(f"{work}/land.png")
Image.fromarray((water * 255).astype(np.uint8)).save(f"{work}/water.png")

# Hold borders: SVG dash centres, joined to their neighbour when close (they run in order).
border = Image.new("L", (W, H), 0)
bd = ImageDraw.Draw(border)
D = np.array(geo["dashes"])
# The paper map draws Winterhold as an inland blob and lets The Pale wrap along the coast north of
# it, though Winterhold town and the College sit on that coast. Drop the blob's north edge and
# close the Pale/Winterhold border with a straight line north to the sea at x = 70,000.
top = (D[:, 0] > 70000) & (D[:, 0] < 152000) & (D[:, 1] > 80000)
cut_y = D[top][np.argmin(np.abs(D[top][:, 0] - 70000)), 1]
D = D[~top]
bd.line([to_px((70000, cut_y)), to_px((70000, 135000))], fill=1, width=2)
# Likewise the Pale and Hjaalmarch blobs stop short of the north coast: drop northern dashes
# within ~240 m of the sea so the coastal strip joins the hold behind it.
sea_dist = ndi.distance_transform_edt(ndi.binary_fill_holes(land))
dpx = np.array([to_px(p) for p in D]).astype(int)
near = sea_dist[np.clip(dpx[:, 1], 0, H - 1), np.clip(dpx[:, 0], 0, W - 1)] < 60
D = D[~(near & (D[:, 1] > 40000) & (D[:, 0] > -45000))]  # keep the Karth estuary border
for a, c in zip(D[:-1], D[1:]):
    if np.hypot(*(a - c)) < 6000:  # 6000 units = 86 m
        bd.line([to_px(a), to_px(c)], fill=1, width=2)
for p in D:
    x, y = to_px(p)
    bd.ellipse((x - 2, y - 2, x + 2, y + 2), fill=1)
border = np.asarray(border) > 0
Image.fromarray((border * 255).astype(np.uint8)).save(f"{work}/border.png")

HOLDS = [  # name, seeds (game units, from UESP markers)
    ("Haafingar", [(-64943, 104648), (-102148, 82900), (-144430, 117428)]),
    ("Hjaalmarch", [(-38640, 66734), (-23080, 88177), (-7283, 64267), (-18641, 42159)]),
    ("The Pale", [(30808, 106138), (55349, 34571), (13894, 54751)]),
    ("Winterhold", [(109208, 102864), (92005, 91812), (130000, 85000), (40000, 70000), (58694, 71551)]),
    ("The Reach", [(-174024, 5255), (-132748, 38549), (-141780, 9282), (-145543, -22742),
                   (-151658, 81847), (-114542, -6796)]),
    ("Whiterun Hold", [(19855, -7423), (-84302, 6952), (21941, -44792), (-30000, 10000)]),
    ("Eastmarch", [(135026, 35597), (134947, 11395), (120428, -33954), (158054, 10036)]),
    ("Falkreath Hold", [(-30296, -86284), (18350, -79481), (-20864, -58240)]),
    ("The Rift", [(173415, -96600), (76375, -64263), (162924, -60530), (135308, -110597),
                  (133151, -95797)]),
]
json.dump([h for h, _ in HOLDS], open(f"{work}/holds.json", "w"))
sigma = float(sys.argv[4]) if len(sys.argv) > 4 else 3.0
ridge = ndi.gaussian_filter(border.astype(np.float32), sigma)
core = ndi.binary_erosion(land, iterations=4)
markers = np.zeros(land.shape, np.int32)
for i, (name, seeds) in enumerate(HOLDS, start=1):
    for p in seeds:
        x, y = (int(v) for v in to_px(p))
        if not core[y, x]:
            print("seed off land", name, p)
        markers[y - 2:y + 3, x - 2:x + 3] = i
markers[~core] = 0
lab = watershed(ridge, markers, mask=core)
idx = ndi.distance_transform_edt(lab == 0, return_distances=False, return_indices=True)
full = lab[idx[0], idx[1]]
full[~land] = 0
np.save(f"{work}/holds.npy", full.astype(np.int16))
px_km2 = (RES / 70) ** 2 / 1e6
for i, (name, _) in enumerate(HOLDS, start=1):
    print(f"{name:16s} {(full == i).sum() * px_km2:6.2f} km2")
print("water in land km2", round((water & land).sum() * px_km2, 2))

import colorsys  # noqa: E402

pal = np.array([[30, 30, 30]] + [colorsys.hsv_to_rgb((i * 0.381966) % 1, 0.7, 1.0) for i in range(len(HOLDS))])
pal[1:] *= 255
dbg = pal[full].astype(np.uint8)
dbg[water] = [40, 70, 140]
dbg[border] = [0, 0, 0]
Image.fromarray(dbg).resize((W // 2, H // 2)).save(f"{work}/debug_holds.png")
