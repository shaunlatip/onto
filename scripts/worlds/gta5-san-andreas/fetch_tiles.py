"""Download GTA V map tiles (VIRUXE/gtav-map-tiles) and stitch them into one image.

Usage: python3 -I fetch_tiles.py <style> <zoom> <outdir>
  style: satelite | atlas | grid
Writes <outdir>/<style>_z<zoom>.png (tiles cached in <outdir>/tiles/).
"""
import os
import sys
import urllib.request
from concurrent.futures import ThreadPoolExecutor

from PIL import Image

style, zoom, outdir = sys.argv[1], int(sys.argv[2]), sys.argv[3]
n = 2 ** zoom
tiledir = os.path.join(outdir, "tiles", style, str(zoom))
os.makedirs(tiledir, exist_ok=True)
BASE = "https://viruxe.github.io/gtav-map-tiles"


def get(xy):
    x, y = xy
    path = os.path.join(tiledir, f"{x}-{y}.webp")
    if not os.path.exists(path) or os.path.getsize(path) == 0:
        url = f"{BASE}/{style}/{zoom}/{x}-{y}.webp"
        req = urllib.request.Request(url, headers={"User-Agent": "onto-worlds/1.0"})
        with urllib.request.urlopen(req, timeout=60) as r:
            data = r.read()
        with open(path, "wb") as f:
            f.write(data)
    return path


jobs = [(x, y) for x in range(n) for y in range(n)]
with ThreadPoolExecutor(16) as ex:
    list(ex.map(get, jobs))

img = Image.new("RGB", (256 * n, 256 * n))
for x, y in jobs:
    t = Image.open(os.path.join(tiledir, f"{x}-{y}.webp")).convert("RGB")
    img.paste(t, (256 * x, 256 * y))
out = os.path.join(outdir, f"{style}_z{zoom}.png")
img.save(out)
print(out, img.size)
