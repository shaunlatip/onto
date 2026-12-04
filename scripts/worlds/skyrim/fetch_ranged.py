# Download a file in parallel HTTP Range chunks (the UESP image host stalls on long transfers).
# Usage: python3 -I fetch_ranged.py <url> <out> <total_bytes> [chunk_kb]
import sys
import urllib.request
from concurrent.futures import ThreadPoolExecutor

url, out, total = sys.argv[1], sys.argv[2], int(sys.argv[3])
chunk = int(sys.argv[4]) * 1024 if len(sys.argv) > 4 else 64 * 1024
UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36"
parts = [(s, min(s + chunk, total) - 1) for s in range(0, total, chunk)]


def get(rng):
    s, e = rng
    for _ in range(8):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Range": f"bytes={s}-{e}"})
            with urllib.request.urlopen(req, timeout=60) as r:
                data = r.read()
            if len(data) == e - s + 1:
                return data
        except Exception as ex:  # retry
            err = ex
    raise RuntimeError(f"chunk {s}-{e} failed")


with ThreadPoolExecutor(12) as ex:
    blobs = list(ex.map(get, parts))
with open(out, "wb") as f:
    for b in blobs:
        f.write(b)
print("ok", sum(len(b) for b in blobs))
