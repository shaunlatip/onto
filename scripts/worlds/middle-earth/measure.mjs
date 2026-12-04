// Scale probes on the raw ME-GIS coordinates (meters, before any rescale):
// named river lengths and straight-line distances between canon places.
// Usage: node scripts/worlds/middle-earth/measure.mjs [workDir]
import { readFileSync } from "node:fs";

const work = process.argv[2] ?? "/tmp/onto-worlds/middle-earth/work";
const load = (l) => JSON.parse(readFileSync(`${work}/${l}.geojson`, "utf8"));
const MI = 1609.344;

const rivers = load("Rivers");
const byName = {};
for (const f of rivers.features) {
  const n = f.properties.NAME;
  if (!n) continue;
  const c = f.geometry.coordinates;
  let L = 0;
  for (let i = 1; i < c.length; i++) L += Math.hypot(c[i][0] - c[i - 1][0], c[i][1] - c[i - 1][1]);
  (byName[n] ??= { L: 0, n: 0, type: f.properties.TYPE, minY: Infinity, maxY: -Infinity });
  byName[n].L += L;
  byName[n].n++;
  for (const p of c) {
    byName[n].minY = Math.min(byName[n].minY, p[1]);
    byName[n].maxY = Math.max(byName[n].maxY, p[1]);
  }
}
console.log("Named rivers (raw length):");
for (const [k, v] of Object.entries(byName).sort((a, b) => b[1].L - a[1].L).slice(0, 25))
  console.log(`  ${(v.L / 1000).toFixed(0)} km (${(v.L / MI).toFixed(0)} mi) segs=${v.n} y ${Math.round(v.minY / 1000)}..${Math.round(v.maxY / 1000)} ${v.type} ${k}`);

const pts = {};
for (const l of ["Combined_Placenames", "Cities"])
  for (const f of load(l).features) {
    const n = f.properties.NAME ?? f.properties.Name;
    if (n && !pts[n]) pts[n] = f.geometry.coordinates;
  }
const pairs = [
  ["Hobbiton", "Rivendell"], ["Hobbiton", "Bree"], ["Hobbiton", "Minas Tirith"],
  ["Rivendell", "Minas Tirith"], ["Edoras", "Minas Tirith"], ["Minas Tirith", "Barad-dûr"],
  ["Minas Tirith", "Osgiliath"], ["Isengard", "Edoras"], ["Bree", "Weathertop"],
  ["Weathertop", "Rivendell"], ["Mithlond", "Hobbiton"], ["Rivendell", "Esgaroth"],
  ["Helm's Deep", "Edoras"], ["Minas Tirith", "Pelargir"], ["Hobbiton", "Michel Delving"],
];
console.log("Straight-line distances (raw):");
for (const [a, b] of pairs) {
  const p = pts[a], q = pts[b];
  if (!p || !q) { console.log(`  missing ${a} or ${b}`); continue; }
  const d = Math.hypot(p[0] - q[0], p[1] - q[1]);
  const dy = q[1] - p[1];
  console.log(`  ${a} -> ${b}: ${(d / 1000).toFixed(1)} km = ${(d / MI).toFixed(0)} mi (dy ${(dy / MI).toFixed(0)} mi)`);
}
