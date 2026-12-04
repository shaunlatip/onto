// Build data/worlds-src/got-known-world.json from the GoTRelease GIS files
// (cadaei, after the maps by Tear and theMountainGoat; CC BY-NC-SA 3.0).
//
// The GoTRelease coordinates are degrees, but they are a flat map image
// georeferenced onto a lon/lat grid (placed over Africa), so one degree of
// longitude and one degree of latitude are the same length on the source
// map. We treat them as flat map units with one uniform scale, fixed by the
// Wall: GRRM gives it as 300 miles (100 leagues), and the GoTRelease Wall
// line is 4.3814 units long, so 1 unit = 482,803 m / 4.3814 = 110,193 m.
//
// Usage:
//   python3 -I scripts/worlds/got-known-world/essos_regions.py <GoTRelease> /tmp/onto-worlds/got-known-world/work/essos-approx.geojson
//   node scripts/worlds/got-known-world/build.mjs <GoTRelease> /tmp/onto-worlds/got-known-world/work/essos-approx.geojson data/worlds-src/got-known-world.json
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [srcDir, approxFile, outFile] = process.argv.slice(2);
if (!outFile) {
  console.error("usage: node build.mjs <GoTRelease dir> <essos-approx.geojson> <out.json>");
  process.exit(2);
}
const load = (n) => JSON.parse(readFileSync(join(srcDir, n), "utf8")).features;
const continents = load("got_continents.geojson");
const islands = load("got_islands.geojson");
const lakes = load("got_lakes.geojson");
const landscape = load("got_landscape.geojson");
const political = load("got_politcal.geojson");
const regionLabels = load("got_regions.geojson");
const rivers = load("got_rivers.geojson");
const roads = load("got_roads.geojson");
const wall = load("got_wall.geojson")[0];
const locations = load("got_locations.geojson");
const essosApprox = JSON.parse(readFileSync(approxFile, "utf8")).features;

// ---- scale -------------------------------------------------------------
const MI = 1609.344;
const WALL_MI = 300;
const wc = wall.geometry.coordinates;
let wallUnits = 0;
for (let i = 1; i < wc.length; i++)
  wallUnits += Math.hypot(wc[i][0] - wc[i - 1][0], wc[i][1] - wc[i - 1][1]);
const M_PER_UNIT = (WALL_MI * MI) / wallUnits;
const ROUND = 100; // continent scale: 100 m
const r100 = (v) => Math.round(v / ROUND) * ROUND;
const tx = ([x, y]) => [r100(x * M_PER_UNIT), r100(y * M_PER_UNIT)];

// ---- geometry helpers --------------------------------------------------
const polysOf = (g) => (g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : []);

function ringArea(r) {
  let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] + r[i][0]) * (r[j][1] - r[i][1]);
  return a / 2; // positive = clockwise in x-east/y-north (validator sign), we only use |a|
}
function cleanRing(ring) {
  const out = [];
  for (const c of ring.map(tx)) {
    const last = out[out.length - 1];
    if (!last || last[0] !== c[0] || last[1] !== c[1]) out.push(c);
  }
  if (out.length > 1) {
    const [a, b] = [out[0], out[out.length - 1]];
    if (a[0] !== b[0] || a[1] !== b[1]) out.push([a[0], a[1]]);
  }
  return out.length >= 4 && Math.abs(ringArea(out)) > 0 ? out : null;
}
function txPolys(polys) {
  const res = [];
  for (const p of polys) {
    const outer = cleanRing(p[0]);
    if (!outer) continue;
    res.push([outer, ...p.slice(1).map(cleanRing).filter(Boolean)]);
  }
  return res;
}
function txGeom(g) {
  const polys = txPolys(polysOf(g));
  if (!polys.length) return null;
  return polys.length === 1 ? { type: "Polygon", coordinates: polys[0] } : { type: "MultiPolygon", coordinates: polys };
}
function txLine(g) {
  const lines = g.type === "LineString" ? [g.coordinates] : g.coordinates;
  const out = [];
  for (const l of lines) {
    const pts = [];
    for (const c of l.map(tx)) {
      const last = pts[pts.length - 1];
      if (!last || last[0] !== c[0] || last[1] !== c[1]) pts.push(c);
    }
    if (pts.length >= 2) out.push(pts);
  }
  if (!out.length) return null;
  return out.length === 1 ? { type: "LineString", coordinates: out[0] } : { type: "MultiLineString", coordinates: out };
}
function merge(geoms) {
  const coords = [];
  for (const g of geoms) if (g) coords.push(...polysOf(g));
  return coords.length === 1 ? { type: "Polygon", coordinates: coords[0] } : { type: "MultiPolygon", coordinates: coords };
}
const area = (g) =>
  polysOf(g).reduce((s, p) => s + Math.abs(ringArea(p[0])) - p.slice(1).reduce((t, h) => t + Math.abs(ringArea(h)), 0), 0);

// Union of polygons that share boundaries vertex-for-vertex (the political
// layer is topologically snapped): drop every edge that appears in both
// directions, then chain the remaining edges back into rings.
function unionSnapped(geoms) {
  const key = (p) => `${p[0]},${p[1]}`;
  const edges = new Map(); // "a|b" -> [a, b]
  for (const g of geoms)
    for (const p of polysOf(g))
      for (let ri = 0; ri < p.length; ri++) {
        let ring = p[ri];
        // normalize: outer rings counter-clockwise, holes clockwise
        const ccw = ringArea(ring) < 0;
        if ((ri === 0) !== ccw) ring = [...ring].reverse();
        for (let i = 1; i < ring.length; i++) {
          const a = ring[i - 1], b = ring[i];
          if (key(a) === key(b)) continue;
          const rev = `${key(b)}|${key(a)}`;
          if (edges.has(rev)) edges.delete(rev);
          else edges.set(`${key(a)}|${key(b)}`, [a, b]);
        }
      }
  const byStart = new Map();
  for (const [, [a, b]] of edges) {
    const k = key(a);
    if (!byStart.has(k)) byStart.set(k, []);
    byStart.get(k).push(b);
  }
  const rings = [];
  for (const [startKey, nexts] of byStart) {
    while (nexts.length) {
      const start = startKey.split(",").map(Number);
      const ring = [start];
      let cur = nexts.pop();
      let guard = 0;
      while (key(cur) !== startKey && guard++ < 1e6) {
        ring.push(cur);
        const list = byStart.get(key(cur));
        if (!list || !list.length) break;
        cur = list.pop();
      }
      ring.push(start);
      if (ring.length >= 4) rings.push(ring);
    }
  }
  const outers = rings.filter((r) => ringArea(r) < 0);
  const holes = rings.filter((r) => ringArea(r) > 0);
  const polys = outers.map((o) => [o]);
  for (const h of holes) {
    const host = polys.find((p) => inRing(h[0], p[0]));
    if (host) host.push(h);
  }
  return polys.length === 1 ? { type: "Polygon", coordinates: polys[0] } : { type: "MultiPolygon", coordinates: polys };
}
function inRing(pt, r) {
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, yi] = r[i], [xj, yj] = r[j];
    if (yi > pt[1] !== yj > pt[1] && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
const inGeom = (pt, g) => polysOf(g).some((p) => inRing(pt, p[0]) && !p.slice(1).some((h) => inRing(pt, h)));

function segDist(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  let t = l2 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}
// Label anchor: the grid point inside the largest polygon that is farthest
// from its edges (a coarse pole of inaccessibility).
function labelPoint(g) {
  const p = polysOf(g).sort((a, b) => Math.abs(ringArea(b[0])) - Math.abs(ringArea(a[0])))[0];
  const ring = p[0];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of ring) {
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minY = Math.min(minY, y); maxY = Math.max(maxY, y);
  }
  let best = null, bestD = -1;
  const N = 40;
  for (let i = 0; i <= N; i++)
    for (let j = 0; j <= N; j++) {
      const pt = [minX + ((maxX - minX) * i) / N, minY + ((maxY - minY) * j) / N];
      if (!inRing(pt, ring) || p.slice(1).some((h) => inRing(pt, h))) continue;
      let d = Infinity;
      for (const r of p) for (let k = 1; k < r.length; k++) d = Math.min(d, segDist(pt, r[k - 1], r[k]));
      if (d > bestD) { bestD = d; best = pt; }
    }
  return best ? [r100(best[0]), r100(best[1])] : [r100(ring[0][0]), r100(ring[0][1])];
}
const feature = (geometry, properties) => ({ type: "Feature", properties, geometry });

// ---- land and water ----------------------------------------------------
const land = [];
const contGeom = {};
for (const f of continents) {
  const g = txGeom(f.geometry);
  contGeom[f.properties.name] = g;
  land.push(feature(g, { name: f.properties.name }));
}
const islandGeom = {};
for (const f of islands) {
  const g = txGeom(f.geometry);
  if (!g) continue;
  if (f.properties.name) islandGeom[f.properties.name] = g;
  land.push(feature(g, { name: f.properties.name ?? undefined, kind: "island" }));
}
const water = [];
const lakeGeom = {};
for (const f of lakes) {
  const g = txGeom(f.geometry);
  if (!g) continue;
  if (f.properties.name) lakeGeom[f.properties.name] = g;
  water.push(feature(g, { name: f.properties.name ?? undefined, kind: "lake" }));
}

const allLand = merge(land.map((f) => f.geometry));

// ---- lines --------------------------------------------------------------
const lines = [];
for (const f of rivers) {
  const g = txLine(f.geometry);
  if (g) lines.push(feature(g, { kind: "river", name: f.properties.name ?? undefined }));
}
for (const f of roads) {
  const g = txLine(f.geometry);
  if (g) lines.push(feature(g, { kind: "road", name: f.properties.name ?? undefined }));
}
lines.push(feature(txLine(wall.geometry), { kind: "wall", name: "The Wall" }));

// ---- places -------------------------------------------------------------
const places = [];
const addPlace = (geometry, props) => {
  if (!geometry) throw new Error(`no geometry for ${props.name}`);
  places.push(feature(geometry, props));
};

addPlace(contGeom.Westeros, { name: "Westeros", kind: "region", aliases: ["The Seven Kingdoms", "Sunset Kingdoms"] });
addPlace(contGeom.Essos, { name: "Essos", kind: "region", aliases: ["The Free Cities", "Eastern continent"], approx: true });
addPlace(contGeom.Sothoryos, { name: "Sothoryos", kind: "region", approx: true });

const pol = Object.fromEntries(political.map((f) => [f.properties.name ?? "Beyond the Wall", f.geometry]));
const giftRaw = { type: "MultiPolygon", coordinates: [...polysOf(pol["New Gift"]), ...polysOf(pol["Bran's Gift"])] };
const northRaw = { type: "MultiPolygon", coordinates: [...polysOf(pol["The North"]), ...polysOf(giftRaw)] };
const northUnion = unionSnapped([pol["The North"], pol["New Gift"], pol["Bran's Gift"]]);
const giftUnion = unionSnapped([pol["New Gift"], pol["Bran's Gift"]]);
const relErr = (a, b) => Math.abs(a - b) / b;
// Fall back to a plain multipolygon if the snapped union lost area.
const northGeom = relErr(area(northUnion), area(northRaw)) < 1e-6 ? northUnion : northRaw;
const giftGeom = relErr(area(giftUnion), area(giftRaw)) < 1e-6 ? giftUnion : giftRaw;
console.log(`North union: ${polysOf(northGeom).length} polygon(s), ${northGeom === northUnion ? "snapped union" : "FALLBACK multipolygon"}`);

const kingdoms = [
  ["The North", northGeom, { aliases: ["North", "Stark"] }],
  ["The Vale", pol["The Vale"], { aliases: ["Vale of Arryn", "The Vale of Arryn", "Arryn"] }],
  ["The Riverlands", pol["Riverlands"], { aliases: ["Riverlands", "Tully"] }],
  ["The Westerlands", pol["The Westerlands"], { aliases: ["Westerlands", "Lannister", "Casterly Rock"] }],
  ["The Reach", pol["The Reach"], { aliases: ["Reach", "Tyrell"] }],
  ["The Stormlands", pol["Stormlands"], { aliases: ["Stormlands", "Baratheon"] }],
  ["Dorne", pol["Dorne"], { aliases: ["Martell"] }],
  ["The Iron Islands", pol["The Iron Islands"], { aliases: ["Iron Islands", "Greyjoy"] }],
  ["The Crownlands", pol["Crownsland"], { aliases: ["Crownlands", "Crownsland", "Targaryen"] }],
];
for (const [name, g, extra] of kingdoms) addPlace(txGeom(g), { name, kind: "kingdom", parent: "Westeros", ...extra });
addPlace(txGeom(giftGeom), { name: "The Gift", kind: "region", parent: "The North", aliases: ["New Gift", "Bran's Gift", "Night's Watch"] });
addPlace(txGeom(pol["Beyond the Wall"]), {
  name: "Beyond the Wall", kind: "region", parent: "Westeros", aliases: ["Lands beyond the Wall", "Free Folk", "Wildlings"], approx: true,
});

const islandPlaces = [
  ["Bear Island", "The North"], ["Skagos", "The North"], ["Pyke", "The Iron Islands"],
  ["Great Wyk", "The Iron Islands"], ["Dragonstone", "The Crownlands"], ["Driftmark", "The Crownlands"],
  ["Tarth", "The Stormlands"], ["The Arbor", "The Reach"], ["Summer Islands", null],
  ["Stepstones", null], ["Ibben", null], ["Naath", null], ["Basilisk Isles", null],
];
for (const [name, parent] of islandPlaces)
  addPlace(islandGeom[name], { name, kind: "island", ...(parent ? { parent } : {}) });

const ls = Object.fromEntries(landscape.filter((f) => f.properties.name).map((f) => [f.properties.name, f.geometry]));
const lsById = Object.fromEntries(landscape.map((f) => [f.properties.id, f.geometry]));
addPlace(txGeom(ls["The Haunted Forest"]), { name: "The Haunted Forest", kind: "forest", parent: "Beyond the Wall" });
addPlace(txGeom(ls["Wolfswood"]), { name: "The Wolfswood", kind: "forest", parent: "The North", aliases: ["Wolfswood"] });
addPlace(txGeom(ls["Kingswood"]), { name: "The Kingswood", kind: "forest", parent: "The Crownlands", aliases: ["Kingswood"] });
addPlace(txGeom(ls["Forest of Qohor"]), { name: "Forest of Qohor", kind: "forest", parent: "Essos" });
addPlace(txGeom(ls["The Dothraki Sea"]), { name: "The Dothraki Sea", kind: "region", parent: "Essos", aliases: ["Dothraki Sea", "Dothraki"] });
// Mountain polygons are unnamed in GoTRelease; names assigned by position.
addPlace(txGeom(lsById[22]), { name: "The Frostfangs", kind: "mountain", parent: "Beyond the Wall", aliases: ["Frostfangs"] });
addPlace(txGeom(lsById[19]), { name: "The Mountains of the Moon", kind: "mountain", parent: "The Vale", aliases: ["Mountains of the Moon"] });
addPlace(txGeom(lsById[17]), { name: "The Red Mountains", kind: "mountain", parent: "Dorne", aliases: ["Red Mountains", "Dornish Marches"] });
addPlace(lakeGeom["God's Eye"], { name: "God's Eye", kind: "lake", parent: "The Riverlands", aliases: ["Gods Eye", "Isle of Faces"] });

for (const f of essosApprox) {
  const { name, aliases } = f.properties;
  addPlace(txGeom(f.geometry), { name, kind: "region", parent: "Essos", aliases, approx: true });
}

// ---- labels -------------------------------------------------------------
const labels = [];
const seen = new Set();
const addLabel = (coords, name, kind, rank) => {
  if (seen.has(name)) return;
  seen.add(name);
  labels.push(feature({ type: "Point", coordinates: coords }, { name, kind, rank }));
};

const rank1 = new Set(["King's Landing", "Winterfell", "Oldtown", "Lannisport", "Braavos", "Pentos", "Volantis", "Meereen", "Qarth", "Castle Black"]);
const rank2 = new Set([
  "Gulltown", "White Harbor", "Tyrosh", "Lys", "Myr", "Norvos", "Qohor", "Lorath", "Astapor", "Yunkai", "Vaes Dothrak",
  "Highgarden", "Storm's End", "The Eyrie", "Riverrun", "Sunspear", "Pyke", "Dragonstone", "The Twins", "Harrenhal",
  "Eastwatch-by-the-Sea", "Valyria", "Moat Cailin", "The Dreadfort", "Old Ghis", "New Ghis", "Mantarys",
]);
const asCity = new Set(["Braavos", "Lorath"]);
const extraOther = new Set([
  "Fist of the First Men", "Craster's Keep", "Nightfort", "Tower of Joy", "Crossroads Inn", "Water Gardens", "Mole's Town", "Golden Tooth", "Quiet Isle",
]);
const famousRuins = new Set([
  "Valyria", "Oros", "Tyria", "Old Ghis", "Moat Cailin", "Summerhall", "Oldstones", "High Heart", "Ghoyan Drohe",
  "Ny Sar", "Ar Noy", "The Sorrows (Chroyane)", "Bhorash", "Velos", "Ghozai",
]);
// Minor castles left out to keep the label count under 200.
const minorCastles = new Set([
  "Sunflower Hall", "Uplands", "Old Oak", "Honeyholt", "Cornfield", "Sarsfield", "Sandstone", "Nightsong",
  "Kingsgrave", "Grassy Vale", "Wyl", "Ghaston Grey", "Vaith", "Felwood", "Bronzegate", "Haystack Hall",
  "Weeping Tower", "Mistwood", "Ghost Hill", "Dyre Den", "Stonedance", "Greenstone", "Rain House", "Wickenden",
  "Snakewood", "Longbow Hall", "Coldwater", "Old Anchor", "Heart's Home", "Bandallon", "Blackcrown", "Ashemark",
  "Hornvale", "Deep Den", "Silverhill", "Acorn Hall", "Stone Hedge", "Feastfires",
]);
// Coastal points that sit a little offshore in the source: move onto the
// nearest land within 30 km.
function onLand(c) {
  if (inGeom(c, allLand)) return c;
  for (let r = 500; r <= 30000; r += 500)
    for (let a = 0; a < 360; a += 10) {
      const q = [r100(c[0] + r * Math.cos((a * Math.PI) / 180)), r100(c[1] + r * Math.sin((a * Math.PI) / 180))];
      if (inGeom(q, allLand)) return q;
    }
  return null;
}
for (const f of locations) {
  const p = f.properties;
  if (!p.name || p.name === "null" || minorCastles.has(p.name)) continue;
  const c = onLand(tx(f.geometry.coordinates));
  if (!c) {
    console.log(`skip location off land: ${p.name}`);
    continue;
  }
  let kind, rank;
  if (p.type === "City" || asCity.has(p.name)) { kind = "city"; rank = 2; }
  else if (p.type === "Town") { kind = "town"; rank = 3; }
  else if (p.type === "Castle") {
    if (!p.confirmed) continue;
    kind = "landmark"; rank = 3;
  } else if (p.type === "Ruin") {
    if (!famousRuins.has(p.name)) continue;
    kind = "landmark"; rank = 4;
  } else {
    if (!extraOther.has(p.name)) continue;
    kind = p.name === "Mole's Town" ? "village" : "landmark"; rank = 4;
  }
  if (rank2.has(p.name)) rank = 2;
  if (rank1.has(p.name)) rank = 1;
  addLabel(c, p.name === "The Sorrows (Chroyane)" ? "Chroyane" : p.name, kind, rank);
}

// Region labels: continents, kingdoms, Essos regions (from the place polygons).
// Essos's pole of inaccessibility falls in the far-east Red Waste; put its
// label between the Free Cities and the Dothraki Sea instead.
addLabel(tx([47, -2]), "Essos", "region", 1);
for (const f of places) {
  const { name, kind } = f.properties;
  // Slaver's Bay gets a water label on the bay instead (below).
  if (kind === "island" || kind === "lake" || kind === "forest" || name === "Slaver's Bay") continue;
  const rank = kind === "region" && ["Westeros", "Essos", "Sothoryos"].includes(name) ? 1 : kind === "kingdom" ? 2 : 3;
  addLabel(labelPoint(f.geometry), name, kind === "mountain" ? "mountain" : "region", rank);
}
// Named land areas from the GoTRelease label layer.
const regionLand = ["The Land of Always Winter", "The Neck", "Barrowlands", "The Frozen Shore", "The Stone Shore", "The Flatlands", "Hags Mire"];
const rl = Object.fromEntries(regionLabels.map((f) => [f.properties.name, f.geometry]));
for (const name of regionLand) {
  const pt = labelPoint(txGeom(rl[name]));
  if (inGeom(pt, allLand)) addLabel(pt, name, "region", 3);
  else console.log(`skip region label off land: ${name}`);
}
addLabel(labelPoint(txGeom(ls["Mother of Mountains"])), "Mother of Mountains", "mountain", 3);
// Seas and bays from the GoTRelease label layer (water type, minus capes).
const seas = {
  "The Sunset Sea": 1, "The Narrow Sea": 1, "Summer Sea": 1, "The Shivering Sea": 1, "The Jade Sea": 2,
  "Blackwater Bay": 3, "Shipbreaker Bay": 3, "Ironman's Bay": 3, "The Bite": 3, "Bay of Seals": 3, "Bay of Ice": 3,
  "Sea of Dorne": 3, "Bay of Crabs": 3, "Redwyne Straits": 4, "Whispering Sound": 4, "Straits of Tarth": 4,
  "Sea of Myrth": 3, "The Smoking Sea": 3, "The Gulf of Grief": 3, "Blazewater Bay": 4,
};
for (const [name, rank] of Object.entries(seas)) {
  const pt = labelPoint(txGeom(rl[name]));
  if (inGeom(pt, allLand)) console.log(`sea label on land: ${name}`);
  addLabel(pt, name, "water", rank);
}
// Slaver's Bay (water) is not in the label layer; placed mid-bay between Yunkai and Tolos.
addLabel(tx([62.6, -12.2]), "Slaver's Bay", "water", 2);

// ---- report figures for checks ------------------------------------------
const westerosRing = polysOf(contGeom.Westeros)[0][0];
const wallMidY = ((wc[0][1] + wc[wc.length - 1][1]) / 2) * M_PER_UNIT;
const southTip = Math.min(...westerosRing.map((c) => c[1]));
const km2 = (g) => area(g) / 1e6;
const southSix = ["The Vale", "Riverlands", "The Westerlands", "The Reach", "Stormlands", "Dorne", "Crownsland"]
  .reduce((s, n) => s + km2(txGeom(pol[n])), 0);
console.log(`scale: ${M_PER_UNIT.toFixed(1)} m per source unit (wall ${wallUnits.toFixed(4)} u)`);
console.log(`wall length after rounding: ${(txLine(wall.geometry).coordinates.reduce((s, c, i, a) => (i ? s + Math.hypot(c[0] - a[i - 1][0], c[1] - a[i - 1][1]) : 0), 0) / 1000).toFixed(1)} km`);
console.log(`Wall (mid) to southernmost Westeros: ${((wallMidY - southTip) / 1000).toFixed(0)} km = ${((wallMidY - southTip) / MI).toFixed(0)} mi`);
console.log(`North incl. Gift ${km2(txGeom(northGeom)).toFixed(0)} km2 vs six southern mainland kingdoms ${southSix.toFixed(0)} km2`);

// ---- write --------------------------------------------------------------
const world = {
  id: "got-known-world",
  name: "The Known World",
  franchise: "A Song of Ice and Fire / Game of Thrones",
  franchiseShort: "Game of Thrones",
  scale: {
    basis:
      "Community GIS vectors (GoTRelease by cadaei, traced from theMountainGoat's speculative world map) whose lon/lat grid is a flat georeferenced map, so both axes get one uniform scale. That scale is set by the Wall, which GRRM gives as 300 miles (100 leagues): the GoTRelease Wall line is 4.3814 map units, so 1 unit = 110,193 m.",
    confidence: "medium",
  },
  checks: [], // filled from validator output, see CHECKS below
  sources: [
    {
      label: "GoTRelease: A Song of Ice and Fire speculative world map GIS files by cadaei (QGIS, 2015), based on the maps by Tear (Cartographers' Guild) and theMountainGoat; mirrored in mapbox/GOT-Inspired-Map. Map and locations copyright George R. R. Martin. Changed: reprojected to meters, Essos regions added.",
      href: "https://github.com/mapbox/GOT-Inspired-Map/tree/master/GoTRelease",
      license: "CC BY-NC-SA 3.0",
    },
    { label: "theMountainGoat, A Song of Ice and Fire speculative world map (2012)", href: "http://www.sermountaingoat.co.uk/map/index.php" },
    { label: "Tear, original Westeros map (Cartographers' Guild)", href: "http://www.cartographersguild.com/showthread.php?t=6683" },
  ],
  land,
  water,
  lines,
  places,
  labels,
};
const CHECKS = JSON.parse(readFileSync(new URL("./checks.json", import.meta.url), "utf8"));
world.checks = CHECKS;
writeFileSync(outFile, JSON.stringify(world));
console.log(`wrote ${outFile}: ${places.length} places, ${labels.length} labels, ${lines.length} lines, ${land.length} land features`);
