"""Download GTA IV source files into <rawdir>.

Usage: python3 -I fetch.py <rawdir>
"""
import os
import sys
import urllib.request

raw = sys.argv[1]
os.makedirs(os.path.join(raw, "marker"), exist_ok=True)
IGM = "https://raw.githubusercontent.com/interactive-game-maps/grand_theft_auto_iv/master/"
FILES = {
    "full_map.jpg": IGM + "full_map.jpg",
    "vector_map.png": IGM + "vector_map.png",
    "map_utils.js": IGM + "map_utils.js",
    "info.zon.txt": "https://raw.githubusercontent.com/0x52617665/GTAIVMissionScripts/master/IV/info.zon.txt",
    "zone_names.lua": "https://raw.githubusercontent.com/cedricalpatch/liberty_city/master/liberty_city_zone/zone_names.lua",
}
MARKERS = ["pigeons", "car_thefts", "strangers", "stunt_jumps", "under_bridges",
           "window_cleaning_platforms", "seagulls_bogt", "seagulls_tlad", "base_jumps",
           "weapons", "health_pickups", "armor_pickups"]
for m in MARKERS:
    FILES[f"marker/{m}.js"] = IGM + f"marker/{m}.js"
for name, url in FILES.items():
    path = os.path.join(raw, name)
    if os.path.exists(path) and os.path.getsize(path) > 0:
        continue
    req = urllib.request.Request(url, headers={"User-Agent": "onto-worlds/1.0"})
    with urllib.request.urlopen(req, timeout=120) as r:
        data = r.read()
    with open(path, "wb") as f:
        f.write(data)
    print("got", name, len(data))
