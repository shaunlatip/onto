# Draw the georeferenced SVG land outline, border dashes and UESP settlement markers over the
# stitched UESP zoom-3 render, to check the fit.
# Usage: python3 -I overlay_geo.py <day_z3.png> <geo.json> <sr-locs.json> <out.png> [scale]
import json
import sys
from PIL import Image, ImageDraw

Image.MAX_IMAGE_PIXELS = None
src, geo_p, locs_p, out = sys.argv[1:5]
scale = float(sys.argv[5]) if len(sys.argv) > 5 else 0.6
L, T, R, B = -233600, 208900, 291000, -316000  # UESP world rect (game units)
Z = 2048  # full tile grid width in px at zoom 3


def px(x, y):
    return ((x - L) / (R - L) * Z, (T - y) / (T - B) * Z)


im = Image.open(src).convert("RGB")
d = ImageDraw.Draw(im)
geo = json.load(open(geo_p))
for sp in geo["land"]:
    d.line([px(*p) for p in sp] + [px(*sp[0])], fill=(255, 0, 0), width=2)
for x, y in geo["dashes"]:
    X, Y = px(x, y)
    d.ellipse((X - 2, Y - 2, X + 2, Y + 2), fill=(255, 255, 0))
locs = json.load(open(locs_p))["locations"]
for l in locs:
    if l["iconType"] in (36, 38, 40, 42, 44, 46, 48, 50, 52, 2):
        X, Y = px(l["x"], l["y"])
        d.ellipse((X - 5, Y - 5, X + 5, Y + 5), outline=(0, 0, 255), width=2)
im.resize((int(im.width * scale), int(im.height * scale))).save(out)
