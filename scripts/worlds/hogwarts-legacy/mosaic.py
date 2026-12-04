"""Stitch downloaded th.gl tiles into one PNG.

Usage: python3 -I mosaic.py <zoom> <out.png>
"""
import sys

from PIL import Image

z = int(sys.argv[1])
n = 2 ** z
RAW = "/tmp/onto-worlds/hogwarts-legacy/raw/tiles"
im = Image.new("RGB", (512 * n, 512 * n))
for y in range(n):
    for x in range(n):
        t = Image.open(f"{RAW}/{z}/{y}_{x}.webp").convert("RGB")
        im.paste(t, (512 * x, 512 * y))
im.save(sys.argv[2])
print(im.size)
