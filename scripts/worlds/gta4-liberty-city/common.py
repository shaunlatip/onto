"""Shared helpers for the GTA IV Liberty City build.

Image frame: the 6000 x 3800 in-game map (full_map.jpg) used by
interactive-game-maps/grand_theft_auto_iv. Its Leaflet code maps game
coordinates to the image as (at native zoom 5, 1 px = 1/32 latlng unit):
    lx = (x + 2571) * 0.0321      -> px = 32 * lx
    ly = (y - 2441) * 0.03187     -> py = -32 * ly
GTA IV game units are meters.
"""
import re

import numpy as np
from PIL import Image

Image.MAX_IMAGE_PIXELS = None

# px = SX * (x + OX); py = SY * (OY - y)
PUBLISHED = (32 * 0.0321, 2571.0, 32 * 0.03187, 2441.0)


def to_px(x, y, p):
    sx, ox, sy, oy = p
    return sx * (np.asarray(x) + ox), sy * (oy - np.asarray(y))


def to_game(px, py, p):
    sx, ox, sy, oy = p
    return np.asarray(px) / sx - ox, oy - np.asarray(py) / sy


def load_rgb(path):
    return np.asarray(Image.open(path).convert("RGB")).astype(np.int16)


def water_mask(rgb):
    """In-game map water is a flat steel blue (~ 95,125,145); land is near-black/grey."""
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    return (b > r + 25) & (b > 100) & (g > r + 10)


def load_markers(path):
    txt = open(path).read()
    pts = re.findall(r'"coordinates":\s*\[\s*(-?[\d.]+),\s*(-?[\d.]+)(?:,\s*(-?[\d.]+))?', txt)
    return np.array([[float(a), float(b)] for a, b, _ in pts])


def load_zones(path):
    zones = []
    for line in open(path):
        parts = [p.strip() for p in line.split(",")]
        if len(parts) < 10:
            continue
        name, _t, x1, y1, z1, x2, y2, z2, _lvl, text = parts[:10]
        zones.append((name, text, float(x1), float(y1), float(z1), float(x2), float(y2), float(z2)))
    return zones
