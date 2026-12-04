// Scale diagnostics for the GoTRelease data (coordinates are degrees placed
// over Africa, treated here as flat map units). Prints the Wall length in
// units, Westeros extents, and the miles those imply at Wall = 300 mi.
// Usage: node scripts/worlds/got-known-world/diagnose.mjs <GoTRelease dir>
import { readFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
const load = (n) => JSON.parse(readFileSync(join(dir, n), "utf8"));
const wall = load("got_wall.geojson").features[0].geometry.coordinates;
const continents = load("got_continents.geojson").features;
const political = load("got_politcal.geojson").features;

let wallLen = 0;
for (let i = 1; i < wall.length; i++)
  wallLen += Math.hypot(wall[i][0] - wall[i - 1][0], wall[i][1] - wall[i - 1][1]);
const chord = Math.hypot(wall.at(-1)[0] - wall[0][0], wall.at(-1)[1] - wall[0][1]);
const MI = 1609.344;
const unitM = (300 * MI) / wallLen;
console.log(`wall polyline ${wallLen.toFixed(4)} u, chord ${chord.toFixed(4)} u`);
console.log(`scale at Wall=300 mi: ${unitM.toFixed(1)} m/unit`);

// Horizontal crossings of a ring at latitude y.
function crossings(ring, y) {
  const xs = [];
  for (let i = 1; i < ring.length; i++) {
    const [x1, y1] = ring[i - 1], [x2, y2] = ring[i];
    if ((y1 > y) !== (y2 > y)) xs.push(x1 + ((y - y1) * (x2 - x1)) / (y2 - y1));
  }
  return xs.sort((a, b) => a - b);
}
const westeros = continents.find((f) => f.properties.name === "Westeros").geometry.coordinates[0];
const wallY = (wall[0][1] + wall.at(-1)[1]) / 2;
const xs = crossings(westeros, wallY);
console.log(`Westeros crossings at wall lat ${wallY.toFixed(3)}: ${xs.map((x) => x.toFixed(3)).join(" ")}`);
console.log(`  wall ends x ${wall[0][0].toFixed(3)} .. ${wall.at(-1)[0].toFixed(3)}`);

let minY = Infinity, maxY = -Infinity;
for (const [, y] of westeros) { minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
const toMi = (u) => ((u * unitM) / MI).toFixed(0);
console.log(`Westeros lat range ${minY.toFixed(2)}..${maxY.toFixed(2)}; Wall->south tip ${toMi(wallY - minY)} mi; whole ${toMi(maxY - minY)} mi`);

// Widest E-W span of the mainland south of the Wall (outer crossings).
let best = [0, 0];
for (let y = minY + 0.05; y < wallY; y += 0.05) {
  const c = crossings(westeros, y);
  if (c.length >= 2) {
    const w = c.at(-1) - c[0];
    if (w > best[0]) best = [w, y];
  }
}
console.log(`widest south of Wall: ${toMi(best[0])} mi at lat ${best[1].toFixed(2)}`);

function ringArea(r) {
  let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++)
    a += (r[j][0] + r[i][0]) * (r[j][1] - r[i][1]);
  return Math.abs(a / 2);
}
const polys = (g) => (g.type === "Polygon" ? [g.coordinates] : g.coordinates);
const area = (g) => polys(g).reduce((s, p) => s + ringArea(p[0]) - p.slice(1).reduce((t, h) => t + ringArea(h), 0), 0);
const km2 = (u2) => (u2 * unitM * unitM) / 1e6;
let southSix = 0;
for (const f of political) {
  const a = km2(area(f.geometry));
  console.log(`  ${String(f.properties.name).padEnd(18)} ${a.toFixed(0).padStart(10)} km2`);
  if (!["The North", "New Gift", "Bran's Gift", null].includes(f.properties.name) && f.properties.name !== "The Iron Islands") southSix += a;
}
console.log(`six southern mainland kingdoms (excl. Iron Islands): ${southSix.toFixed(0)} km2`);
for (const f of continents) console.log(`continent ${f.properties.name}: ${km2(area(f.geometry)).toFixed(0)} km2`);
