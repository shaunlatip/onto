# Extract geometry from UESP's SR-map-Skyrim_DE.svg (a vector redraw of the game's paper map):
#   - land outline subpaths (the "Skyrim_1_" clipping path)
#   - hold-border dash centres (the "Regions" group: 1,361 small filled dash shapes)
#   - village icon and hold-capital emblem positions (control points for georeferencing)
# Usage: python3 -I svg_extract.py <svg> <out.json>
# Minimal SVG path parser: M L H V C S Q T Z (abs + rel); Beziers are sampled at 6 steps.
import json
import re
import sys

src, out = sys.argv[1], sys.argv[2]
text = open(src, encoding="utf-8").read()

TOK = re.compile(r"[MmLlHhVvCcSsQqTtAaZz]|-?(?:\d+\.\d*|\.\d+|\d+)(?:[eE][-+]?\d+)?")


def parse_path(d):
    toks = TOK.findall(d)
    i = 0
    subpaths, cur = [], []
    x = y = sx = sy = 0.0
    cmd = None
    last_ctrl = None

    def num():
        nonlocal i
        v = float(toks[i])
        i += 1
        return v

    def bez(p0, p1, p2, p3, n=6):
        pts = []
        for k in range(1, n + 1):
            t = k / n
            a = (1 - t) ** 3
            b = 3 * (1 - t) ** 2 * t
            c = 3 * (1 - t) * t * t
            e = t ** 3
            pts.append((a * p0[0] + b * p1[0] + c * p2[0] + e * p3[0],
                        a * p0[1] + b * p1[1] + c * p2[1] + e * p3[1]))
        return pts

    while i < len(toks):
        t = toks[i]
        if re.match(r"[A-Za-z]", t):
            cmd = t
            i += 1
            if cmd in "Zz":
                if cur:
                    subpaths.append(cur)
                cur = []
                x, y = sx, sy
                last_ctrl = None
                continue
        rel = cmd.islower()
        c = cmd.upper()
        if c == "M":
            nx, ny = num(), num()
            if rel:
                nx += x
                ny += y
            if cur:
                subpaths.append(cur)
            cur = [(nx, ny)]
            x, y, sx, sy = nx, ny, nx, ny
            cmd = "l" if rel else "L"
            last_ctrl = None
        elif c == "L":
            nx, ny = num(), num()
            if rel:
                nx += x
                ny += y
            cur.append((nx, ny))
            x, y = nx, ny
            last_ctrl = None
        elif c == "H":
            nx = num()
            if rel:
                nx += x
            cur.append((nx, y))
            x = nx
            last_ctrl = None
        elif c == "V":
            ny = num()
            if rel:
                ny += y
            cur.append((x, ny))
            y = ny
            last_ctrl = None
        elif c in "CS":
            if c == "C":
                x1, y1 = num(), num()
                if rel:
                    x1 += x
                    y1 += y
            else:
                x1, y1 = (2 * x - last_ctrl[0], 2 * y - last_ctrl[1]) if last_ctrl else (x, y)
            x2, y2, nx, ny = num(), num(), num(), num()
            if rel:
                x2 += x
                y2 += y
                nx += x
                ny += y
            cur.extend(bez((x, y), (x1, y1), (x2, y2), (nx, ny)))
            last_ctrl = (x2, y2)
            x, y = nx, ny
        elif c in "QT":
            if c == "Q":
                x1, y1 = num(), num()
                if rel:
                    x1 += x
                    y1 += y
            else:
                x1, y1 = (2 * x - last_ctrl[0], 2 * y - last_ctrl[1]) if last_ctrl else (x, y)
            nx, ny = num(), num()
            if rel:
                nx += x
                ny += y
            c1 = (x + 2 / 3 * (x1 - x), y + 2 / 3 * (y1 - y))
            c2 = (nx + 2 / 3 * (x1 - nx), ny + 2 / 3 * (y1 - ny))
            cur.extend(bez((x, y), c1, c2, (nx, ny)))
            last_ctrl = (x1, y1)
            x, y = nx, ny
        elif c == "A":  # treat arcs as straight segments
            for _ in range(5):
                num()
            nx, ny = num(), num()
            if rel:
                nx += x
                ny += y
            cur.append((nx, ny))
            x, y = nx, ny
        else:
            raise ValueError(cmd)
    if cur:
        subpaths.append(cur)
    return subpaths


def group_slice(gid):
    """Text of the <g id="gid"> element (balanced)."""
    start = text.index(f'<g id="{gid}"')
    depth = 0
    for m in re.finditer(r"<g[\s>]|</g>", text[start:]):
        depth += 1 if m.group().startswith("<g") else -1
        if depth == 0:
            return text[start:start + m.end()]
    raise ValueError(gid)


def paths_in(chunk):
    return [m.group(1) for m in re.finditer(r'\sd="([^"]+)"', chunk)]


res = {}
# Land outline (clipping path inside Skyrim_1_).
sky = group_slice("Skyrim_1_")
m = re.search(r'id="_x3C_Zuschneidungspfad_x3E__1_"[^>]*?d="([^"]+)"', sky, re.S)
res["land"] = [[list(p) for p in sp] for sp in parse_path(m.group(1)) if len(sp) > 2]

# Border dashes: centre of each small shape.
dashes = []
for d in paths_in(group_slice("Regions")):
    pts = [p for sp in parse_path(d) for p in sp]
    if pts:
        dashes.append([sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts)])
res["dashes"] = dashes

# Village icons: path id = village, first point is the roof apex; icon body is ~130 tall.
vil = {}
for m in re.finditer(r'<path id="([^"]+)"[^>]*?d="M([-\d.]+),([-\d.]+)', group_slice("Villages_1_")):
    vil[m.group(1).replace("_x27_", "'").replace("_", " ")] = [float(m.group(2)) - 12, float(m.group(3)) + 80]
res["villages"] = vil

# Capital emblems: bbox centre of the "Border" shield path + group translate.
caps = {}
loc = group_slice("Locations")
for m in re.finditer(r'<g id="([A-Za-z]+)_1_" transform="matrix\(1, 0, 0, 1, ([-\d.]+), ([-\d.]+)\)">', loc):
    name, tx, ty = m.group(1), float(m.group(2)), float(m.group(3))
    sub = loc[m.end():m.end() + 4000]
    dm = re.search(r'id="Border[^"]*"[^>]*?d="([^"]+)"', sub, re.S)
    pts = [p for sp in parse_path(dm.group(1)) for p in sp]
    xs, ys = [p[0] for p in pts], [p[1] for p in pts]
    caps[name] = [(min(xs) + max(xs)) / 2 + tx, (min(ys) + max(ys)) / 2 + ty]
res["capitals"] = caps
json.dump(res, open(out, "w"))
print("land subpaths", len(res["land"]), "pts", sum(len(s) for s in res["land"]))
print("dashes", len(dashes))
print("villages", vil)
print("capitals", caps)
