// Print a summary of every ME-GIS shapefile layer: geometry types, feature
// count, bbox, vertex count and a sample of attribute values.
// Usage: node scripts/worlds/middle-earth/inspect.mjs [rawDir] [layer]
import { readdirSync } from "node:fs";
import { join } from "node:path";
import * as shapefile from "shapefile";

const dir = process.argv[2] ?? "/tmp/onto-worlds/middle-earth/raw/ME-GIS";
const only = process.argv[3];
const layers = readdirSync(dir)
  .filter((f) => f.endsWith(".shp"))
  .map((f) => f.slice(0, -4))
  .filter((l) => !only || l === only);

function countVerts(g) {
  if (!g) return 0;
  const walk = (c) => (typeof c[0] === "number" ? 1 : c.reduce((s, x) => s + walk(x), 0));
  return walk(g.coordinates);
}

for (const layer of layers) {
  const src = await shapefile.open(join(dir, layer + ".shp"), join(dir, layer + ".dbf"), {
    encoding: "utf-8",
  });
  const types = {};
  let n = 0, verts = 0;
  const samples = [];
  const keys = new Set();
  for (;;) {
    const r = await src.read();
    if (r.done) break;
    const f = r.value;
    n++;
    const t = f.geometry?.type ?? "null";
    types[t] = (types[t] ?? 0) + 1;
    verts += countVerts(f.geometry);
    Object.keys(f.properties).forEach((k) => keys.add(k));
    if (samples.length < (only ? 400 : 4)) samples.push(f.properties);
  }
  console.log(`\n== ${layer}: ${n} features, ${verts} verts, types ${JSON.stringify(types)}`);
  console.log(`   bbox ${src.bbox?.map((v) => Math.round(v)).join(", ")}`);
  console.log(`   fields ${[...keys].join(", ")}`);
  for (const s of samples) console.log("   ", JSON.stringify(s));
}
