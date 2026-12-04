# Blend the district partition over the Rockstar map for a crop (debug helper).
# Usage: python3 -I overlay.py <rsg_z4.png> <workdir> <out.png> x0 y0 x1 y1
import json
import sys
import numpy as np
from PIL import Image, ImageDraw

Image.MAX_IMAGE_PIXELS = None
src, work, out = sys.argv[1:4]
x0, y0, x1, y1 = map(int, sys.argv[4:8])
base = np.asarray(Image.open(src).convert("RGB"))[y0:y1, x0:x1].astype(np.float32)
d = np.load(f"{work}/districts.npy")[y0:y1, x0:x1]
names = json.load(open(f"{work}/districts.json"))
import colorsys  # noqa: E402

pal = np.array([[0, 0, 0]] + [colorsys.hsv_to_rgb((i * 0.381966) % 1, 0.8, 1.0) for i in range(len(names))],
               np.float32) * 255
col = pal[d]
img = np.where(d[..., None] > 0, base * 0.55 + col * 0.45, base * 0.4).astype(np.uint8)
im = Image.fromarray(img)
dr = ImageDraw.Draw(im)
for i, (n, _) in enumerate(names, start=1):
    ys, xs = np.nonzero(d == i)
    if len(xs):
        dr.text((int(np.median(xs)), int(np.median(ys))), n, fill=(255, 255, 255))
im.save(out)
