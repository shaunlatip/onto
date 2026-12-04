// Print simplified (Douglas-Peucker, tol km) coordinates of named rivers in raw km,
// for composing region boundaries in regions.mjs by hand.
// Usage: node scripts/worlds/middle-earth/river-trace.mjs <tolKm> <name> [name...]
import { readFileSync } from "node:fs";
import simplify from "@turf/simplify";

const tol = Number(process.argv[2]);
const names = process.argv.slice(3);
const fc = JSON.parse(readFileSync("/tmp/onto-worlds/middle-earth/work/Rivers.geojson", "utf8"));
for (const n of names)
  for (const f of fc.features.filter((f) => f.properties.NAME === n)) {
    const line = { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: f.geometry.coordinates.map(([x, y]) => [x / 1000, y / 1000]) } };
    const s = simplify(line, { tolerance: tol, highQuality: true });
    console.log(n + ":", s.geometry.coordinates.map(([x, y]) => `[${Math.round(x)},${Math.round(y)}]`).join(","));
  }
