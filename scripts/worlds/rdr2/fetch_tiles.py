# Download and stitch RDR2 map tiles (Leaflet CRS.Simple, map bounds lng 0..176, lat 0..-144).
# Usage: python3 -I fetch_tiles.py <layer: black|detailed|dark|rsg> <zoom> <outdir>
# At zoom z one map unit = 2**z px; the full map is 176*2**z x 144*2**z px.
import os
import sys
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from PIL import Image

layer, z, out = sys.argv[1], int(sys.argv[2]), sys.argv[3]
os.makedirs(f"{out}/{layer}/{z}", exist_ok=True)
W, H = 176 * 2 ** z, 144 * 2 ** z
nx, ny = (W + 255) // 256, (H + 255) // 256


def url(x, y):
    if layer == "rsg":
        return f"https://s.rsg.sc/sc/images/games/RDR2/map/game/{z}/{x}/{y}.jpg"
    folder = {"black": "black", "detailed": "detailed", "dark": "darkmode"}[layer]
    return f"https://map-tiles.b-cdn.net/assets/rdr3/webp/{folder}/{z}/{x}_{y}.webp"


def get(xy):
    x, y = xy
    p = f"{out}/{layer}/{z}/{x}_{y}.img"
    if not os.path.exists(p):
        req = urllib.request.Request(url(x, y), headers={"User-Agent": "onto-worlds-builder"})
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                data = r.read()
        except Exception as e:  # missing tiles are blank
            print("miss", x, y, e)
            return
        with open(p, "wb") as f:
            f.write(data)


with ThreadPoolExecutor(8) as ex:
    list(ex.map(get, [(x, y) for x in range(nx) for y in range(ny)]))

mos = Image.new("RGB", (nx * 256, ny * 256))
for x in range(nx):
    for y in range(ny):
        p = f"{out}/{layer}/{z}/{x}_{y}.img"
        if os.path.exists(p):
            mos.paste(Image.open(p).convert("RGB"), (x * 256, y * 256))
mos = mos.crop((0, 0, W, H))
mos.save(f"{out}/{layer}_z{z}.png")
print("saved", f"{out}/{layer}_z{z}.png", mos.size)
