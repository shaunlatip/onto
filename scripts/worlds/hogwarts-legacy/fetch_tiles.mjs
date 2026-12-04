// Download the hogwarts.th.gl Overland map tiles at one zoom level and the
// region/tile config page. Usage:
//   node scripts/worlds/hogwarts-legacy/fetch_tiles.mjs [zoom=3]
// Tiles: 512 px; zoom z covers 815,000 game units (cm) in 512 * 2^z px.
import { mkdirSync, writeFileSync, existsSync } from "node:fs";

const RAW = "/tmp/onto-worlds/hogwarts-legacy/raw";
const z = Number(process.argv[2] ?? 3);
const BASE = "https://cdn.th.gl/hogwarts-legacy/map-tiles/overland-1446e3a983abbde3f05f674d9975be93";
const dir = `${RAW}/tiles/${z}`;
mkdirSync(dir, { recursive: true });
const n = 2 ** z;
for (let y = 0; y < n; y++) {
  for (let x = 0; x < n; x++) {
    const out = `${dir}/${y}_${x}.webp`;
    if (existsSync(out)) continue;
    const r = await fetch(`${BASE}/${z}/${y}/${x}.webp`, { headers: { "user-agent": "Mozilla/5.0" } });
    if (!r.ok) {
      console.log("missing", z, y, x, r.status);
      continue;
    }
    writeFileSync(out, Buffer.from(await r.arrayBuffer()));
  }
}
const page = await fetch("https://hogwarts.th.gl/maps/Overland", { headers: { "user-agent": "Mozilla/5.0" } });
writeFileSync(`${RAW}/thgl-overland.html`, await page.text());
console.log("done", z, n * n);
