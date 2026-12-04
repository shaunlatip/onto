"""Preview helper: crop an image region and resize it.

Usage: python3 -I crop.py <in> <out> <x0> <y0> <x1> <y1> <maxside>
"""
import sys

from PIL import Image

Image.MAX_IMAGE_PIXELS = None
src, dst = sys.argv[1], sys.argv[2]
x0, y0, x1, y1, m = (int(v) for v in sys.argv[3:8])
im = Image.open(src).crop((x0, y0, x1, y1))
s = m / max(im.size)
if s < 1:
    im = im.resize((round(im.size[0] * s), round(im.size[1] * s)), Image.LANCZOS)
im.save(dst)
print(dst, im.size)
