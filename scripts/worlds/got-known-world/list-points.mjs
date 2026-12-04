// List GoTRelease locations (name, type, size, confirmed, lon/lat), filtered
// by minimum size. Usage: node list-points.mjs <GoTRelease dir> [minSize]
import { readFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
const min = Number(process.argv[3] ?? 0);
const g = JSON.parse(readFileSync(join(dir, "got_locations.geojson"), "utf8"));
const rows = g.features
  .filter((f) => (f.properties.size ?? 0) >= min)
  .map((f) => {
    const p = f.properties;
    const [x, y] = f.geometry.coordinates;
    return `${x.toFixed(2).padStart(6)} ${y.toFixed(2).padStart(6)}  s${p.size} c${p.confirmed} ${String(p.type).padEnd(7)} ${p.name}`;
  });
console.log(rows.sort().join("\n"));
const types = {};
for (const f of g.features) types[f.properties.type] = (types[f.properties.type] ?? 0) + 1;
console.log(JSON.stringify(types));
