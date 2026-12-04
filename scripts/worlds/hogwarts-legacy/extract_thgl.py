"""Extract region borders and tile config from a saved hogwarts.th.gl Overland page.

Usage: python3 -I extract_thgl.py <saved-html> <out-json>

The page embeds its Next.js payload as escaped JSON. Regions are
{"id": "RegionName...", "center": [Y, X], "border": [[Y, X], ...]} in
Unreal units (cm), where the map's lat is game Y and lng is game X.
"""
import json
import sys

html = open(sys.argv[1], encoding="utf8").read()
s = html.replace('\\"', '"')

out = {"regions": [], "tiles": None}

i = s.find('"tilesConfig":')
if i >= 0:
    j = s.find('"overland":', i)
    k = s.find("},\"hogwarts-01\"", j)
    out["tiles"] = s[j + len('"overland":'): k + 1]

i = s.find('"regions":[')
dec = json.JSONDecoder()
arr, _ = dec.raw_decode(s[i + len('"regions":'):])
for r in arr:
    out["regions"].append(r)

json.dump(out, open(sys.argv[2], "w"))
for r in out["regions"]:
    print(r["id"], r.get("mapName"), r["center"], len(r["border"]))
print("tiles", out["tiles"])
