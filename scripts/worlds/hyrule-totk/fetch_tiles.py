"""Download the objmap-totk surface ("Ground") map tiles at one zoom level and
stitch them into one image covering game x -6000..6000, z -5000..5000.

At leaflet zoom z the 12 x 10 km texture is 187.5 * 2^z px wide, so zoom 4 is
3000 x 2500 px (4 m/px), the same grid as BOTW's objmap base.png.

Usage: python3 -I fetch_tiles.py <out dir> [zoom]
"""
import io
import sys
import time
import urllib.request
from pathlib import Path

from PIL import Image

out = Path(sys.argv[1])
zoom = int(sys.argv[2]) if len(sys.argv) > 2 else 4
tiles = out / f"tiles{zoom}"
tiles.mkdir(parents=True, exist_ok=True)
W = int(187.5 * 2 ** zoom)
H = int(156.25 * 2 ** zoom)
nx = -(-W // 256)
ny = -(-H // 256)
URL = "https://objmap-totk.zeldamods.org/game_files/map//Ground/maptex/{z}/{x}/{y}.webp"

canvas = Image.new("RGB", (nx * 256, ny * 256))
for x in range(nx):
    for y in range(ny):
        f = tiles / f"{x}_{y}.webp"
        if not f.exists():
            req = urllib.request.Request(URL.format(z=zoom, x=x, y=y), headers={"User-Agent": "onto-worlds/1.0"})
            with urllib.request.urlopen(req, timeout=30) as r:
                f.write_bytes(r.read())
            time.sleep(0.05)
        im = Image.open(io.BytesIO(f.read_bytes())).convert("RGB")
        canvas.paste(im, (x * 256, y * 256))
canvas = canvas.crop((0, 0, W, H))
canvas.save(out / f"ground_z{zoom}.png")
print("saved", out / f"ground_z{zoom}.png", canvas.size)
