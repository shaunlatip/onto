# Build land / water / border masks from the stitched Rockstar Social Club map (rsg_z4.png).
# Usage: python3 -I masks.py <rsg_z4.png> <outdir>
# Writes: dark.png (border lines + dark text), water.png, land.png, debug overlay.
import sys
import numpy as np
from PIL import Image
from scipy import ndimage as ndi

Image.MAX_IMAGE_PIXELS = None
src, out = sys.argv[1], sys.argv[2]
a = np.asarray(Image.open(src).convert("RGB")).astype(np.int16)
R, G, B = a[..., 0], a[..., 1], a[..., 2]
gray = (R + G + B) / 3

# Dark ink: state/district borders, the playable-area outline, dark text.
dark = gray < 105
# Water fill is a grey-green: low red-blue spread compared to the paper.
water_raw = ((R - B) < 42) & (gray < 175) & (gray > 95)
water = ndi.binary_opening(water_raw, iterations=1)
water = ndi.binary_closing(water, iterations=2)
# Remove water specks (contour ink etc.)
lab, n = ndi.label(water)
sizes = ndi.sum(water, lab, range(1, n + 1))
water = np.isin(lab, 1 + np.flatnonzero(sizes >= 60))

# Barrier for the outside flood: dark ink dilated to close the dash-dot gaps, plus water.
barrier = ndi.binary_dilation(dark, iterations=3) | water
free = ~barrier
lab, n = ndi.label(free)
H, W = free.shape
edge_labels = set(np.unique(np.concatenate([lab[0], lab[-1], lab[:, 0], lab[:, -1]]))) - {0}
outside = np.isin(lab, list(edge_labels))
inside = ~outside
# Keep the biggest inside component, then fill holes.
lab, n = ndi.label(inside)
sizes = ndi.sum(inside, lab, range(1, n + 1))
keep = 1 + int(np.argmax(sizes))
print("inside comps", n, "largest", int(sizes.max()), "next", sorted(sizes)[-5:])
land = ndi.binary_fill_holes(lab == keep)
# The flood stopped 3px short of the boundary line's centre (barrier dilation); grow back 3px.
land = ndi.binary_dilation(land, iterations=3)
land = ndi.binary_opening(land, iterations=2)
# The San Luis River keeps going south into Mexico (outside the playable map) in the far
# south-west corner; cut it where it leaves the New Austin bank.
land[2030:, :420] = False
lab, n = ndi.label(land)
sizes = ndi.sum(land, lab, range(1, n + 1))
land = lab == 1 + int(np.argmax(sizes))
land = ndi.binary_fill_holes(land)

Image.fromarray((dark * 255).astype(np.uint8)).save(f"{out}/dark.png")
Image.fromarray((water * 255).astype(np.uint8)).save(f"{out}/water.png")
Image.fromarray((land * 255).astype(np.uint8)).save(f"{out}/land.png")
dbg = np.asarray(Image.open(src).convert("RGB")).copy()
dbg[~land] = (dbg[~land] * 0.35).astype(np.uint8)
dbg[water & land] = [60, 120, 200]
Image.fromarray(dbg).resize((W // 2, H // 2)).save(f"{out}/debug_land.png")
print("land px", int(land.sum()), "water-in-land px", int((water & land).sum()))
