# Download and stitch UESP Skyrim map tiles (gamemap "day" layer).
# Usage: python3 -I fetch_tiles.py <zoom> <outdir>
# Tile grid at zoom z is 2**z x 2**z tiles of 256 px spanning the world rectangle from UESP's
# get_worlds (posLeft..posRight, posTop..posBottom, game units). Only the first
# ceil(240/256 * 2**z) x ceil(190/256 * 2**z) tiles hold imagery.
import math
import os
import sys
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from PIL import Image

z, out = int(sys.argv[1]), sys.argv[2]
os.makedirs(f"{out}/day/{z}", exist_ok=True)
nx = math.ceil(240 / 256 * 2 ** z)
ny = math.ceil(190 / 256 * 2 ** z)
UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36"


def get(xy):
    x, y = xy
    p = f"{out}/day/{z}/{x}_{y}.jpg"
    if os.path.exists(p) and os.path.getsize(p) > 0:
        return
    url = f"https://maps.uesp.net/srmap/skyrim/leaflet/day/zoom{z}/skyrim-{x}-{y}.jpg"
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=90) as r:
                data = r.read()
            with open(p, "wb") as f:
                f.write(data)
            return
        except Exception as e:
            err = e
    print("miss", x, y, err)


with ThreadPoolExecutor(6) as ex:
    list(ex.map(get, [(x, y) for x in range(nx) for y in range(ny)]))

mos = Image.new("RGB", (nx * 256, ny * 256), (93, 133, 123))
for x in range(nx):
    for y in range(ny):
        p = f"{out}/day/{z}/{x}_{y}.jpg"
        if os.path.exists(p) and os.path.getsize(p) > 0:
            mos.paste(Image.open(p).convert("RGB"), (x * 256, y * 256))
mos.save(f"{out}/day_z{z}.png")
print("saved", f"{out}/day_z{z}.png", mos.size)
