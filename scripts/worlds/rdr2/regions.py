# Partition the RDR2 land mask into the 15 districts using the drawn border lines.
# Usage: python3 -I regions.py <workdir> [sigma]
# Needs land.png / water.png / dark.png from masks.py in <workdir>.
# Writes districts.npy (int label per pixel, 0 = none), majorwater.npy and debug_regions.png.
import json
import sys
import numpy as np
from PIL import Image
from scipy import ndimage as ndi
from skimage.morphology import disk
from skimage.segmentation import watershed

Image.MAX_IMAGE_PIXELS = None
work = sys.argv[1]
sigma = float(sys.argv[2]) if len(sys.argv) > 2 else 3.0
land = np.asarray(Image.open(f"{work}/land.png")) > 0
water = (np.asarray(Image.open(f"{work}/water.png")) > 0) & land
dark = np.asarray(Image.open(f"{work}/dark.png")) > 0

# Seeds in zoom-4 pixel coordinates (x, y), placed in clear ground inside each district as drawn
# on the Rockstar map (district names + dashed district borders + dash-dot state borders).
DISTRICTS = [
    ("Grizzlies West", "Ambarino", [(1400, 500), (1520, 660), (1360, 340), (1640, 540), (1280, 660)]),
    ("Grizzlies East", "Ambarino", [(2100, 500), (2200, 660), (1860, 480), (2000, 700)]),
    ("Cumberland Forest", "New Hanover", [(1740, 660), (1950, 670), (1800, 740)]),
    ("Heartlands", "New Hanover", [(1640, 940), (1800, 1080), (2080, 1000), (2200, 940), (1700, 1150),
                                   (1650, 780), (1680, 750)]),
    ("Roanoke Ridge", "New Hanover", [(2400, 600), (2340, 900), (2460, 800), (2360, 500), (2300, 1015),
                                      (2390, 1030)]),
    ("Big Valley", "West Elizabeth", [(1120, 840), (1240, 800), (1400, 950), (1350, 1200), (1500, 1110), (1120, 1000)]),
    ("Great Plains", "West Elizabeth", [(1400, 1380), (1530, 1450), (1470, 1280)]),
    ("Tall Trees", "West Elizabeth", [(1250, 1350), (1150, 1470), (1230, 1240)]),
    ("Scarlett Meadows", "Lemoyne", [(2010, 1150), (2050, 1300), (2100, 1500), (2200, 1080), (2150, 1020)]),
    ("Bayou Nwa", "Lemoyne", [(2400, 1280), (2430, 1350), (2350, 1210), (2280, 1400), (2260, 1480),
                              (2580, 1120), (2600, 1170)]),  # last two: Sisika island
    ("Bluewater Marsh", "Lemoyne", [(2430, 1100), (2300, 1130), (2400, 1120)]),
    ("Cholla Springs", "New Austin", [(700, 1620), (880, 1600), (800, 1720)]),
    ("Gaptooth Ridge", "New Austin", [(400, 1760), (300, 1840), (480, 1660)]),
    ("Rio Bravo", "New Austin", [(660, 1920), (500, 1950), (800, 1880)]),
    ("Hennigan's Stead", "New Austin", [(1120, 1660), (1200, 1580), (1080, 1760)]),
]
extra = json.loads(sys.argv[3]) if len(sys.argv) > 3 else {}
for name, _, seeds in DISTRICTS:
    seeds.extend(tuple(s) for s in extra.get(name, []))

# Broad water (Flat Iron Lake, the Lannahechee and San Luis rivers, wide reaches) stays out of the
# districts; narrow rivers and ponds stay inside them.
major = ndi.binary_opening(water, structure=disk(7))
lab, n = ndi.label(major)
sizes = ndi.sum(major, lab, range(1, n + 1))
major = np.isin(lab, 1 + np.flatnonzero(sizes > 30000))
major = ndi.binary_closing(major, structure=disk(3)) & water
np.save(f"{work}/majorwater.npy", major)

target = land & ~major
# Drop slivers (e.g. the far bank strip left between broad water and the outer line).
target = ndi.binary_opening(target, structure=disk(4))
lab, n = ndi.label(target)
sizes = ndi.sum(target, lab, range(1, n + 1))
target = np.isin(lab, 1 + np.flatnonzero(sizes > 2000))
core = ndi.binary_erosion(target, iterations=8)  # keep the flood off the outer boundary line
ridge = ndi.gaussian_filter(dark.astype(np.float32), sigma) + 1.0 * ndi.gaussian_filter(
    water.astype(np.float32), sigma)
markers = np.zeros(land.shape, np.int32)
for i, (name, _, seeds) in enumerate(DISTRICTS, start=1):
    for x, y in seeds:
        if not core[y, x]:
            print("seed outside core:", name, x, y)
        markers[y - 2:y + 3, x - 2:x + 3] = i
markers[~core] = 0
lab = watershed(ridge, markers, mask=core).astype(np.int32)
# Fill the eroded rim and anything unreached from the nearest labelled pixel.
idx = ndi.distance_transform_edt(lab == 0, return_distances=False, return_indices=True)
full = lab[idx[0], idx[1]]
full[~target] = 0
np.save(f"{work}/districts.npy", full.astype(np.int16))
with open(f"{work}/districts.json", "w") as f:
    json.dump([[n, s] for n, s, _ in DISTRICTS], f)

rng = np.random.default_rng(5)
pal = rng.integers(60, 255, size=(len(DISTRICTS) + 1, 3)).astype(np.uint8)
pal[0] = [30, 30, 30]
img = pal[full]
img[major] = [40, 70, 140]
img[dark] = [0, 0, 0]
for i, (name, _, seeds) in enumerate(DISTRICTS, start=1):
    for x, y in seeds:
        img[y - 4:y + 5, x - 4:x + 5] = [255, 0, 0]
Image.fromarray(img).resize((full.shape[1] // 2, full.shape[0] // 2)).save(f"{work}/debug_regions.png")
px_m = 64.433 / 16  # metres per zoom-4 pixel
for i, (name, state, _) in enumerate(DISTRICTS, start=1):
    print(f"{name:20s} {state:15s} {(full == i).sum() * px_m * px_m / 1e6:6.2f} km2")
print("major water", round(major.sum() * px_m * px_m / 1e6, 2), "km2")
