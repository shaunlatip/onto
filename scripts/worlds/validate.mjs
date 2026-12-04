// Validate a fictional-world source file (see data/worlds-src/SPEC.md).
// Usage: node scripts/worlds/validate.mjs data/worlds-src/<id>.json
// Prints schema errors, extents in km, land area, each place's area, and
// labels that fall outside land. Exit code 1 when there are errors.
import { readFileSync, statSync } from "node:fs";

const file = process.argv[2];
if (!file) {
  console.error("usage: node scripts/worlds/validate.mjs <file>");
  process.exit(2);
}
const w = JSON.parse(readFileSync(file, "utf8"));
const errors = [];
const warns = [];
const err = (m) => errors.push(m);
const warn = (m) => warns.push(m);

const PLACE_KINDS = new Set([
  "region", "county", "city", "district", "island", "park", "lake",
  "mountain", "forest", "desert", "kingdom",
]);
const LABEL_KINDS = new Set([
  "city", "town", "village", "landmark", "region", "water", "mountain",
]);

for (const k of ["id", "name", "franchise", "franchiseShort"])
  if (typeof w[k] !== "string" || !w[k]) err(`missing string: ${k}`);
if (!w.scale?.basis) err("missing scale.basis");
if (!["high", "medium", "low"].includes(w.scale?.confidence))
  err("scale.confidence must be high | medium | low");
if (!Array.isArray(w.checks) || w.checks.length < 2)
  warn("checks: fewer than 2 published-figure comparisons");
if (!Array.isArray(w.sources) || !w.sources.length) err("missing sources");
if (!Array.isArray(w.land) || !w.land.length) err("missing land");
if (!Array.isArray(w.places)) err("missing places");
if (!Array.isArray(w.labels)) err("missing labels");

const polysOf = (g) =>
  g?.type === "Polygon" ? [g.coordinates] : g?.type === "MultiPolygon" ? g.coordinates : null;

function ringArea(r) {
  let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++)
    a += (r[j][0] + r[i][0]) * (r[j][1] - r[i][1]);
  return a / 2;
}
function geomArea(g) {
  let a = 0;
  for (const p of polysOf(g) ?? []) {
    a += Math.abs(ringArea(p[0]));
    for (const h of p.slice(1)) a -= Math.abs(ringArea(h));
  }
  return a;
}
function inRing(pt, r) {
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, yi] = r[i];
    const [xj, yj] = r[j];
    if (yi > pt[1] !== yj > pt[1] && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi)
      inside = !inside;
  }
  return inside;
}
function inGeom(pt, g) {
  for (const p of polysOf(g) ?? [])
    if (inRing(pt, p[0]) && !p.slice(1).some((h) => inRing(pt, h))) return true;
  return false;
}

let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
let verts = 0;
function scan(g, where) {
  const polys = polysOf(g);
  if (!polys) return err(`${where}: geometry must be Polygon or MultiPolygon`);
  for (const p of polys)
    for (const r of p) {
      if (r.length < 4) err(`${where}: ring with < 4 points`);
      const a = r[0], b = r[r.length - 1];
      if (a[0] !== b[0] || a[1] !== b[1]) err(`${where}: ring not closed`);
      for (const [x, y] of r) {
        if (!Number.isFinite(x) || !Number.isFinite(y)) return err(`${where}: non-finite coord`);
        verts++;
        minX = Math.min(minX, x); maxX = Math.max(maxX, x);
        minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      }
    }
}

(w.land ?? []).forEach((f, i) => scan(f.geometry, `land[${i}]`));
const landVerts = verts;
const landArea = (w.land ?? []).reduce((s, f) => s + geomArea(f.geometry), 0);

const names = new Set();
const placeRows = [];
(w.places ?? []).forEach((f, i) => {
  const p = f.properties ?? {};
  const where = `places[${i}] ${p.name ?? "?"}`;
  if (!p.name) err(`${where}: missing name`);
  if (!PLACE_KINDS.has(p.kind)) err(`${where}: bad kind "${p.kind}"`);
  if (names.has(p.name)) warn(`${where}: duplicate name`);
  names.add(p.name);
  scan(f.geometry, where);
  placeRows.push([p.name, p.kind, geomArea(f.geometry) / 1e6, p.approx ? "approx" : ""]);
});
(w.water ?? []).forEach((f, i) => scan(f.geometry, `water[${i}]`));

let offLand = [];
(w.labels ?? []).forEach((f, i) => {
  const p = f.properties ?? {};
  if (f.geometry?.type !== "Point") return err(`labels[${i}]: must be Point`);
  if (!p.name) err(`labels[${i}]: missing name`);
  if (!LABEL_KINDS.has(p.kind)) err(`labels[${i}] ${p.name}: bad kind "${p.kind}"`);
  if (![1, 2, 3, 4].includes(p.rank)) err(`labels[${i}] ${p.name}: rank must be 1-4`);
  if (p.kind !== "water" && !(w.land ?? []).some((l) => inGeom(f.geometry.coordinates, l.geometry)))
    offLand.push(p.name);
});

const size = statSync(file).size;
console.log(`${w.name} (${w.franchise}) — ${file}`);
console.log(`file: ${(size / 1e6).toFixed(2)} MB, land vertices: ${landVerts}, all vertices: ${verts}`);
console.log(`extent: ${((maxX - minX) / 1000).toFixed(2)} km × ${((maxY - minY) / 1000).toFixed(2)} km`);
console.log(`land area: ${(landArea / 1e6).toFixed(2)} km²  (${(landArea / 2.589988e6).toFixed(2)} mi²)`);
console.log(`places: ${placeRows.length}, labels: ${(w.labels ?? []).length}`);
for (const [n, k, a, ap] of placeRows.sort((a, b) => b[2] - a[2]))
  console.log(`  ${a.toFixed(a < 10 ? 2 : 0).padStart(10)} km²  ${k.padEnd(9)} ${n} ${ap}`);
if (offLand.length) warn(`${offLand.length} non-water labels off land: ${offLand.slice(0, 12).join(", ")}`);
if (size > 3.5e6) warn("file over 3.5 MB");
for (const m of warns) console.log(`warn: ${m}`);
for (const m of errors) console.log(`ERROR: ${m}`);
console.log(errors.length ? `\n${errors.length} error(s)` : "\nok");
process.exit(errors.length ? 1 : 0);
