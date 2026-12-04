# Draw RDR2CollectorsMap railroads + fast-travel points on the stitched zoom-4 map, to confirm the
# CRS.Simple pixel mapping (px = lng * 16, py = -lat * 16).
# Usage: python3 -I check_align.py <rsg_z4.png> <collectors repo> <out.png>
import json
import sys
from PIL import Image, ImageDraw

Image.MAX_IMAGE_PIXELS = None
src, repo, out = sys.argv[1:4]
im = Image.open(src).convert("RGB")
d = ImageDraw.Draw(im)
rail = json.load(open(f"{repo}/data/geojson/railroads.json"))
for f in rail["features"]:
    pts = [(lng * 16, -lat * 16) for lng, lat in f["geometry"]["coordinates"]]
    d.line(pts, fill=(255, 0, 0), width=2)
for ft in json.load(open(f"{repo}/data/fasttravels.json")):
    x, y = ft["y"] * 16, -ft["x"] * 16
    d.ellipse((x - 6, y - 6, x + 6, y + 6), outline=(0, 0, 255), width=3)
im.resize((im.width // 2, im.height // 2)).save(out)
