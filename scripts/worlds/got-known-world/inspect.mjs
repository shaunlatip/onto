// Print a summary of each GoTRelease GeoJSON layer: feature count, geometry
// types, property keys, bbox, vertex count, and sample property values.
// Usage: node scripts/worlds/got-known-world/inspect.mjs <GoTRelease dir> [layer]
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
const only = process.argv[3];
for (const f of readdirSync(dir).filter((n) => n.endsWith(".geojson"))) {
  if (only && !f.includes(only)) continue;
  const g = JSON.parse(readFileSync(join(dir, f), "utf8"));
  const types = {};
  const keys = new Set();
  let n = 0, minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const walk = (c) => {
    if (typeof c[0] === "number") {
      n++;
      minX = Math.min(minX, c[0]); maxX = Math.max(maxX, c[0]);
      minY = Math.min(minY, c[1]); maxY = Math.max(maxY, c[1]);
    } else c.forEach(walk);
  };
  for (const ft of g.features) {
    types[ft.geometry?.type] = (types[ft.geometry?.type] ?? 0) + 1;
    Object.keys(ft.properties ?? {}).forEach((k) => keys.add(k));
    if (ft.geometry) walk(ft.geometry.coordinates);
  }
  console.log(`\n== ${f}: ${g.features.length} features ${JSON.stringify(types)} verts ${n}`);
  console.log(`  crs ${JSON.stringify(g.crs ?? null)}`);
  console.log(`  bbox ${minX.toFixed(3)} ${minY.toFixed(3)} ${maxX.toFixed(3)} ${maxY.toFixed(3)}`);
  console.log(`  keys ${[...keys].join(", ")}`);
  const lim = only ? 1000 : 6;
  for (const ft of g.features.slice(0, lim)) console.log(`  ${JSON.stringify(ft.properties)}`);
}
