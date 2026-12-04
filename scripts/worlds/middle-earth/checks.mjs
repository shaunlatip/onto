// Step 5: measure the built file against published figures and write
// <work>/checks.json; then re-run build.mjs to embed them.
// Usage: node scripts/worlds/middle-earth/checks.mjs [worldFile] [workDir]
import { readFileSync, writeFileSync } from "node:fs";

const FILE = process.argv[2] ?? new URL("../../../data/worlds-src/middle-earth.json", import.meta.url).pathname;
const WORK = process.argv[3] ?? "/tmp/onto-worlds/middle-earth/work";
const w = JSON.parse(readFileSync(FILE, "utf8"));
const MI = 1609.344;

const ringArea = (r) => {
  let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] + r[i][0]) * (r[j][1] - r[i][1]);
  return Math.abs(a / 2);
};
const polys = (g) => (g.type === "Polygon" ? [g.coordinates] : g.coordinates);
const area = (g) => polys(g).reduce((s, p) => s + ringArea(p[0]) - p.slice(1).reduce((t, h) => t + ringArea(h), 0), 0);
const lineLen = (c) => c.slice(1).reduce((s, p, i) => s + Math.hypot(p[0] - c[i][0], p[1] - c[i][1]), 0);
const label = (n) => w.labels.find((l) => l.properties.name === n).geometry.coordinates;
const place = (n) => w.places.find((p) => p.properties.name === n);

// 1. Shire
const shire = place("The Shire");
const shireArea = area(shire.geometry);
const xs = polys(shire.geometry).flatMap((p) => p[0].map((q) => q[0]));
const ys = polys(shire.geometry).flatMap((p) => p[0].map((q) => q[1]));
const shireEW = Math.max(...xs) - Math.min(...xs);
const shireNS = Math.max(...ys) - Math.min(...ys);

// 2. Anduin: named Anduin lines + Langwell headwater + Nen Hithoel/Rauros gap.
// Measured on the unsimplified ME-GIS lines, scaled by 2.0 like the output.
const rivers = JSON.parse(readFileSync(`${WORK}/Rivers.geojson`, "utf8")).features.map((l) => ({
  properties: { name: l.properties.NAME },
  geometry: { coordinates: l.geometry.coordinates.map(([x, y]) => [x * 2, y * 2]) },
}));
const named = (n) => rivers.filter((l) => l.properties.name === n);
const anduinL = named("Anduin").reduce((s, l) => s + lineLen(l.geometry.coordinates), 0);
const langwell = named("Langwell").reduce((s, l) => s + lineLen(l.geometry.coordinates), 0);
const ends = named("Anduin").map((l) => l.geometry.coordinates);
const gap = Math.min(...ends.flatMap((a) => ends.filter((b) => b !== a).map((b) => Math.hypot(a.at(-1)[0] - b[0][0], a.at(-1)[1] - b[0][1]))));
const anduinTotal = anduinL + langwell + gap;

// 3. Letter 294: Minas Tirith "600 miles south" of Hobbiton.
const hob = label("Hobbiton"), mt = label("Minas Tirith");
const dy = hob[1] - mt[1];
const dist = Math.hypot(hob[0] - mt[0], hob[1] - mt[1]);

const f = (m) => `${Math.round(m / 1000).toLocaleString("en-US")} km (${Math.round(m / MI).toLocaleString("en-US")} mi)`;
const checks = [
  {
    claim: "The Shire: \"Forty leagues it stretched from the Far Downs to the Brandywine Bridge, and fifty from the northern moors to the marshes in the south\" (Prologue), i.e. about 120 x 150 mi, about 18,000 sq mi.",
    source: "https://en.wikipedia.org/wiki/Shire_(Middle-earth)",
    measured: `The Shire polygon (hand-drawn, approx) = ${Math.round(shireArea / 1e6).toLocaleString("en-US")} km² (${Math.round(shireArea / 2.589988e6).toLocaleString("en-US")} sq mi), bbox ${f(shireEW)} E-W x ${f(shireNS)} N-S (validate.mjs area)`,
  },
  {
    claim: "Karen Wynn Fonstad's Atlas of Middle-earth gives the Anduin a length of about 1,388 miles (2,234 km).",
    source: "https://tolkiengateway.net/wiki/Anduin",
    measured: `ME-GIS Anduin lines x2.0: ${f(anduinL)} + Langwell headwater ${f(langwell)} + Nen Hithoel gap ${f(gap)} = ${f(anduinTotal)}`,
  },
  {
    claim: "Tolkien, Letter 294: \"If Hobbiton and Rivendell are taken (as intended) to be at about the latitude of Oxford, then Minas Tirith, 600 miles south, is at about the latitude of Florence.\" (Oxford to Florence is ~551 mi of latitude.)",
    source: "https://en.wikipedia.org/wiki/Middle-earth",
    measured: `Hobbiton to Minas Tirith labels: ${f(dy)} south, ${f(dist)} straight line`,
  },
];
writeFileSync(`${WORK}/checks.json`, JSON.stringify(checks, null, 2));
for (const c of checks) console.log("-", c.measured);
