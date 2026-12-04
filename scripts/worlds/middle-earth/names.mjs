// List named features from the exported layers with rounded coordinates (km).
// Usage: node scripts/worlds/middle-earth/names.mjs <layer> [workDir]
import { readFileSync } from "node:fs";

const layer = process.argv[2];
const work = process.argv[3] ?? "/tmp/onto-worlds/middle-earth/work";
const fc = JSON.parse(readFileSync(`${work}/${layer}.geojson`, "utf8"));
for (const f of fc.features) {
  const p = f.properties;
  const name = p.NAME ?? p.Name ?? p.name;
  if (!name) continue;
  const g = f.geometry;
  const c = g.type === "Point" ? g.coordinates : g.type === "LineString" ? g.coordinates[0] : g.coordinates[0][0];
  const extra = [p.TYPE, p.LAYER, p.ORIGIN, p.fontsizeKm, p.ENCLOSED_A].filter((x) => x != null).join(" | ");
  console.log(`${(c[0] / 1000).toFixed(1)}\t${(c[1] / 1000).toFixed(1)}\t${name}\t${extra}`);
}
