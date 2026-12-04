# Fit a transform from the SVG paper-map frame to Skyrim game units using settlement control
# points (SVG icon positions vs UESP gamemap marker coordinates), then report residuals.
# Usage: python3 -I georef.py <svg.json> <out.json> [order]
# Writes the fitted coefficients plus the land outline and border dashes in game units.
import json
import sys
import numpy as np

svg = json.load(open(sys.argv[1]))
order = int(sys.argv[3]) if len(sys.argv) > 3 else 2

GAME = {  # UESP gamemap marker coordinates (game units), world "skyrim"
    "Dragon Bridge": (-102148, 82900), "Karthwasten": (-132748, 38549), "Rorikstead": (-84302, 6952),
    "Helgen": (18350, -79481), "Ivarstead": (76375, -64263), "Riverwood": (21941, -44792),
    "Shor's Stone": (162924, -60530), "Dawnstar": (30808, 106138), "Falkreath": (-30296, -86284),
    "Markath": (-174024, 5255), "Morthal": (-38640, 66734), "Riften": (173415, -96600),
    "Solitude": (-64943, 104648), "Whiterun": (19855, -7423), "Windhelm": (135026, 35597),
    "Winterhold": (109208, 102864),
}
pts = {**svg["villages"], **svg["capitals"]}
names = [n for n in GAME if n in pts]
S = np.array([pts[n] for n in names], float)
G = np.array([GAME[n] for n in names], float)
mu, sd = S.mean(0), S.std(0)


def design(P):
    u, v = ((P - mu) / sd).T
    cols = [np.ones_like(u), u, v]
    if order >= 2:
        cols += [u * u, u * v, v * v]
    if order >= 3:
        cols += [u ** 3, u * u * v, u * v * v, v ** 3]
    return np.stack(cols, 1)


A = design(S)
coef, *_ = np.linalg.lstsq(A, G, rcond=None)
pred = A @ coef
res = np.hypot(*(pred - G).T) / 70  # metres
for n, r in zip(names, res):
    print(f"{n:15s} residual {r:6.0f} m")
print(f"RMS {np.sqrt((res ** 2).mean()):.0f} m, max {res.max():.0f} m, order {order}")

# leave-one-out error
loo = []
for k in range(len(names)):
    keep = np.arange(len(names)) != k
    c, *_ = np.linalg.lstsq(A[keep], G[keep], rcond=None)
    loo.append(np.hypot(*(A[k] @ c - G[k])) / 70)
print(f"leave-one-out RMS {np.sqrt(np.mean(np.square(loo))):.0f} m, max {max(loo):.0f} m")


def warp(P):
    P = np.asarray(P, float)
    return (design(P) @ coef).tolist()


out = {
    "order": order, "mu": mu.tolist(), "sd": sd.tolist(), "coef": coef.tolist(),
    "land": [warp(sp) for sp in svg["land"]],
    "dashes": warp(svg["dashes"]),
    "rms_m": float(np.sqrt((res ** 2).mean())),
}
json.dump(out, open(sys.argv[2], "w"))
