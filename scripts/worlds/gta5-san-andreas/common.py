"""Shared helpers for the GTA V San Andreas build.

Pixel <-> game coordinates for the VIRUXE/FiveDock GTA V tile pyramid.
The community Leaflet calibration is, at zoom 0 (256 px):
    px = 0.02072 * x + 117.3
    py = -0.0205 * y + 172.8
At zoom z every pixel value is multiplied by 2**z. GTA V game units are meters.
calibrate.py checks this against the grid tiles and the game's road/boat nodes.
"""
import numpy as np
from PIL import Image

Image.MAX_IMAGE_PIXELS = None

AX, BX, AY, BY = 0.02072, 117.3, -0.0205, 172.8

# Refit by calibrate_fit.py against 59k road nodes (should be on land) and
# 1.5k boat nodes (should be on water) from the game's path-node data.
# Agrees with the grid tiles' 100-unit lines (0.020625/unit) to 0.2%.
FIT = (0.020624163627916893, 117.33490263578187, -0.02058077248985518, 172.68083944797104)


def to_px(x, y, zoom, ax=AX, bx=BX, ay=AY, by=BY):
    s = 2 ** zoom
    return (ax * np.asarray(x) + bx) * s, (ay * np.asarray(y) + by) * s


def to_game(px, py, zoom, ax=AX, bx=BX, ay=AY, by=BY):
    s = 2 ** zoom
    return (np.asarray(px) / s - bx) / ax, (np.asarray(py) / s - by) / ay


def load_rgb(path):
    return np.asarray(Image.open(path).convert("RGB")).astype(np.int16)


def water_mask(rgb):
    """Blue-dominant pixels: open ocean, shallows, lakes and rivers."""
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    blue = (b > r + 35) & (b > g + 5) & (b > 70)
    # Teal shallows near beaches: green and blue both well above red.
    teal = (b > r + 45) & (g > r + 25) & (b > 100)
    return blue | teal


def load_nodes(path):
    import json

    data = json.load(open(path))
    pts = []
    for area in data:
        for n in area["Nodes"]:
            p = n["Position"]
            pts.append((p["X"], p["Y"], p["Z"], n["IsOnWater"], n["IsFreeway"]))
    return np.array(pts, dtype=float)
