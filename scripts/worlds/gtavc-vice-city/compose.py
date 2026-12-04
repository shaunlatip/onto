"""Remove the district highlight from the GTA Wiki full-map images.

Each GTA Wiki "<District>-GTAVC-MapFull.jpg" is the same 3660 px map with one
district tinted. The per-pixel median of three of them is the plain map.

Usage: python3 -I compose.py <out.png> <img1> <img2> <img3>
"""
import sys

import numpy as np
from PIL import Image

out, *paths = sys.argv[1:]
stack = np.stack([np.asarray(Image.open(p).convert("RGB")) for p in paths])
Image.fromarray(np.median(stack, axis=0).astype(np.uint8)).save(out)
