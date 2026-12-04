"""Print pixel colors around given (row, col) points of a map image, or crop a region.

probe.py <img> r,c [r,c ...]          print 5x5 mean color at each point
probe.py <img> crop r0 c0 r1 c1 out   save an upscaled crop for inspection
"""
import sys
import numpy as np
from PIL import Image

img = Image.open(sys.argv[1]).convert("RGB")
im = np.asarray(img)
if sys.argv[2] == "crop":
    r0, c0, r1, c1 = map(int, sys.argv[3:7])
    crop = img.crop((c0, r0, c1, r1))
    crop = crop.resize(((c1 - c0) * 3, (r1 - r0) * 3), Image.NEAREST)
    crop.save(sys.argv[7])
else:
    for a in sys.argv[2:]:
        r, c = map(int, a.split(","))
        patch = im[r - 2:r + 3, c - 2:c + 3].reshape(-1, 3)
        print(a, patch.mean(0).astype(int), patch.min(0), patch.max(0))
