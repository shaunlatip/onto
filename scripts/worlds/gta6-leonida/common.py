"""Shared constants for the Leonida trace (GTA VI official map poster).

Source image: Leonida_Map_Poster_Printable.jpg from Rockstar's
GTAVI_Artwork_Wallpapers.zip (5775 x 7900 px, CMYK, 300 dpi).

Scale: the poster's legend says "1 inch = 0.5 mile / 2 inches = 1 mile".
At 300 dpi that is 600 px per mile. The printed scale bar measures 601 px
for 1 mile and the lettered/numbered grid lines are exactly 600 px apart
(x = 787 + 600k, y = 646.5 + 600k), so each grid square is 1 mile.
"""

RAW = "/tmp/onto-worlds/gta6-leonida/raw/Leonida_Map_Poster_Printable.jpg"
WORK = "/tmp/onto-worlds/gta6-leonida/work"

PX_PER_MILE = 600.0
M_PER_PX = 1609.344 / PX_PER_MILE  # 2.68224 m per full-res poster pixel

# Map frame (inside the white border), full-res poster px.
FRAME = (190, 189, 5585, 7710)  # x0, y0, x1, y1

# Downsample factor used for morphology and tracing.
DS = 2

# Non-map artwork inside the frame, forced to water (full-res px).
MASK_RECTS = [
    (440, 400, 1700, 1500),    # Visit Leonida legend box
    (4200, 6100, 4950, 6870),  # state seal
    (3950, 6870, 5300, 7380),  # "The Great State of Leonida" title
    (700, 5200, 1250, 5800),   # compass rose
]


def to_m(px, py):
    """Full-res poster px -> planar meters, x east, y north.
    Origin is the bottom-left corner of the map frame."""
    return ((px - FRAME[0]) * M_PER_PX, (FRAME[3] - py) * M_PER_PX)
