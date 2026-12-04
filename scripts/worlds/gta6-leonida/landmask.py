"""Step 1: classify the official Leonida poster into a land/water mask.

usage: python3 -I scripts/worlds/gta6-leonida/landmask.py
writes WORK/land.npy (bool, half-res), WORK/lakes.npy, WORK/landmask.png

Classes on the raw CMYK pixels:
  water      pale turquoise sea and lakes: C high, M/Y/K low
  ambiguous  pure white (roads, white labels, grid) and the pale-yellow
             label fill: assigned to land only when land surrounds them
  land       everything else (greens, sand, urban greys, marsh)
"""
import os
import sys

import numpy as np
from PIL import Image
from scipy import ndimage as ndi
from skimage.morphology import disk

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import DS, FRAME, MASK_RECTS, RAW, WORK  # noqa: E402

Image.MAX_IMAGE_PIXELS = None
os.makedirs(WORK, exist_ok=True)

c = np.asarray(Image.open(RAW))
C, M, Y, K = (c[..., i].astype(np.int16) for i in range(4))
water = (C >= 90) & (M <= 28) & (Y <= 65) & (K <= 22)
white = (C < 30) & (M < 30) & (Y < 30) & (K < 12)
pale_label = (C < 45) & (M < 30) & (Y >= 30) & (K < 15)
pale_halo = (C < 75) & (M < 15) & (Y < 35) & (K < 10)  # glow around navy text
dark_outline = (K >= 95) & (M >= 75) & (Y < 135)  # label outlines / shadows
navy_text = (M > 150) & (Y < 60)  # small landmark labels
amb = (white | pale_label | pale_halo | dark_outline | navy_text) & ~water
land = ~water & ~amb
# Built-up areas are drawn in grey-blue (low yellow); greens and sand have
# high yellow. Used later to shape city and district places.
urban = ~water & ~amb & (Y < 85) & (M >= 15) & (K < 45)
del C, M, Y, K, c

# Outside the frame and non-map artwork -> water.
outside = np.ones_like(land)
x0, y0, x1, y1 = FRAME
outside[y0 + 4 : y1 - 4, x0 + 4 : x1 - 4] = False
for rx0, ry0, rx1, ry1 in MASK_RECTS:
    outside[ry0:ry1, rx0:rx1] = True
land &= ~outside
amb &= ~outside
water |= outside


def down(a):
    h, w = a.shape
    h2, w2 = h // DS, w // DS
    return a[: h2 * DS, : w2 * DS].reshape(h2, DS, w2, DS).mean(axis=(1, 3))


urban = down(urban & ~outside) > 0.5
landf, ambf, waterf = down(land), down(amb), down(water)
land = landf > 0.5
amb = (ambf >= landf) & (ambf >= waterf)
water = ~land & ~amb

# Remove thin dark lines (bathymetric contours, grid, text outlines).
land = ndi.binary_opening(land, structure=disk(2))
lab, n = ndi.label(land)
sizes = ndi.sum(land, lab, index=np.arange(1, n + 1))
land = np.isin(lab, 1 + np.where(sizes >= 60)[0])

# Ambiguous pixels (roads, labels and their outlines) take the class of the
# nearest unambiguous pixel: roads inside land stay land, bridges over open
# water become water, label glyphs inherit what is drawn around them.
known = land | (water & ~amb)
_, (iy, ix) = ndi.distance_transform_edt(~known, return_indices=True)
land = np.where(known, land, land[iy, ix])
del iy, ix
land = ndi.binary_opening(land, structure=disk(1))

# Fill small enclosed holes (label remnants); keep larger water bodies
# (lakes, rivers cut off by bridges) as holes.
filled = ndi.binary_fill_holes(land)
holes = filled & ~land
hlab, hn = ndi.label(holes)
hidx = np.arange(1, hn + 1)
hsize = ndi.sum(holes, hlab, index=hidx)
keep = hidx[hsize >= 150]
lakes = np.isin(hlab, keep)
land = filled & ~lakes

# Drop remaining tiny specks (label letters over water).
lab, n = ndi.label(land)
sizes = ndi.sum(land, lab, index=np.arange(1, n + 1))
land = np.isin(lab, 1 + np.where(sizes >= 80)[0])

# Urban: close over streets, drop thin rural roads, keep within land.
urban = ndi.binary_closing(urban, structure=disk(5))
urban = ndi.binary_opening(urban, structure=disk(4))
urban = ndi.binary_fill_holes(urban) & land
np.save(os.path.join(WORK, "urban.npy"), urban)
uprev = Image.fromarray(np.where(urban, 40, np.where(land, 160, 255)).astype(np.uint8))
uprev.thumbnail((1400, 1900))
uprev.save(os.path.join(WORK, "urban.png"))

np.save(os.path.join(WORK, "land.npy"), land)
np.save(os.path.join(WORK, "lakes.npy"), lakes & ndi.binary_fill_holes(land))
prev = np.full(land.shape + (3,), (90, 160, 255), np.uint8)
prev[land] = (30, 30, 30)
prev[lakes] = (255, 80, 80)
im = Image.fromarray(prev)
im.save(os.path.join(WORK, "landmask_full.png"))
im.thumbnail((1400, 1900))
im.save(os.path.join(WORK, "landmask.png"))
print("land px", int(land.sum()), "lakes kept", len(keep), "components", n)
