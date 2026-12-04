// Build fictional worlds for the app: data/worlds-src/<id>.json (planar meters,
// see data/worlds-src/SPEC.md) → public/data/worlds/<id>.json (lon/lat) plus
// one small search index, public/data/worlds/index.json, so typing a query
// never downloads a world's geometry.
//
// Projection: each world is recentered on its land's bounding box and laid on
// the sphere at lon 0 / lat 0 with an inverse Lambert azimuthal equal-area
// projection, on the same sphere Turf measures with (R = 6,371,008.8 m). Area
// is preserved exactly, so the app's true-size math (geodesic area, rotation
// on the sphere) works on fictional places without any special case. Shapes
// within a few thousand km of the center are distorted by a few percent at
// most; game maps (≤ 30 km) are exact to the meter.
//
// Usage: node scripts/build-worlds.mjs [id ...]   (default: every source file)
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { area } from "@turf/turf";

const SRC = "data/worlds-src";
const OUT = "public/data/worlds";
const R = 6371008.8;
const R2D = 180 / Math.PI;

const only = process.argv.slice(2);
const files = readdirSync(SRC)
  .filter((f) => f.endsWith(".json"))
  .filter((f) => !only.length || only.includes(f.replace(/\.json$/, "")));

mkdirSync(OUT, { recursive: true });

const slug = (s) =>
  s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

/** Inverse Lambert azimuthal equal-area, centered on lon 0 / lat 0. */
function unproject([x, y]) {
  const rho = Math.hypot(x, y);
  if (rho === 0) return [0, 0];
  const c = 2 * Math.asin(Math.min(1, rho / (2 * R)));
  const lat = Math.asin((y * Math.sin(c)) / rho);
  const lon = Math.atan2(x * Math.sin(c), rho * Math.cos(c));
  return [lon * R2D, lat * R2D];
}

/** Douglas–Peucker on an open polyline of [x, y] meters. */
function dp(points, tol) {
  if (points.length <= 2) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  const t2 = tol * tol;
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = points[a];
    const [bx, by] = points[b];
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy || 1e-12;
    let max = -1;
    let idx = -1;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = points[i];
      let t = ((px - ax) * dx + (py - ay) * dy) / len2;
      t = Math.max(0, Math.min(1, t));
      const ex = ax + t * dx - px;
      const ey = ay + t * dy - py;
      const d2 = ex * ex + ey * ey;
      if (d2 > max) {
        max = d2;
        idx = i;
      }
    }
    if (max > t2 && idx > 0) {
      keep[idx] = 1;
      stack.push([a, idx], [idx, b]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

function simplifyRing(ring, tol) {
  if (ring.length <= 8) return ring;
  // Split the closed ring at its farthest point from the start so DP has two
  // well-defined halves instead of a zero-length baseline.
  const [x0, y0] = ring[0];
  let far = 1;
  let best = -1;
  for (let i = 1; i < ring.length - 1; i++) {
    const d = (ring[i][0] - x0) ** 2 + (ring[i][1] - y0) ** 2;
    if (d > best) {
      best = d;
      far = i;
    }
  }
  const a = dp(ring.slice(0, far + 1), tol);
  const b = dp(ring.slice(far), tol);
  const out = [...a, ...b.slice(1)];
  return out.length >= 4 ? out : ring;
}

const polysOf = (g) => (g.type === "Polygon" ? [g.coordinates] : g.coordinates);

function ringAreaM2(r) {
  let s = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++)
    s += (r[j][0] + r[i][0]) * (r[j][1] - r[i][1]);
  return Math.abs(s / 2);
}

/** Simplify + unproject a polygon geometry. Drops rings that collapse below
 *  `minArea` m² (specks the simplification can't draw anyway). */
function convertArea(g, tol, minArea, round) {
  const polys = [];
  for (const p of polysOf(g)) {
    const outer = simplifyRing(p[0], tol);
    if (ringAreaM2(outer) < minArea) continue;
    const holes = p
      .slice(1)
      .map((h) => simplifyRing(h, tol))
      .filter((h) => ringAreaM2(h) >= minArea);
    polys.push([outer, ...holes].map((r) => r.map((pt) => round(unproject(pt)))));
  }
  if (!polys.length) return null;
  return polys.length === 1
    ? { type: "Polygon", coordinates: polys[0] }
    : { type: "MultiPolygon", coordinates: polys };
}

function convertLine(g, tol, round) {
  const lines = g.type === "LineString" ? [g.coordinates] : g.coordinates;
  const out = lines
    .map((l) => dp(l, tol))
    .filter((l) => l.length >= 2)
    .map((l) => l.map((pt) => round(unproject(pt))));
  if (!out.length) return null;
  return out.length === 1
    ? { type: "LineString", coordinates: out[0] }
    : { type: "MultiLineString", coordinates: out };
}

const fc = (features) => ({ type: "FeatureCollection", features });
const km2 = (g) => area({ type: "Feature", geometry: g, properties: {} }) / 1e6;

const index = { worlds: [], places: [] };

for (const file of files) {
  const w = JSON.parse(readFileSync(`${SRC}/${file}`, "utf8"));

  // Recenter on the land's bounding box.
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const f of w.land)
    for (const p of polysOf(f.geometry))
      for (const [x, y] of p[0]) {
        minX = Math.min(minX, x); maxX = Math.max(maxX, x);
        minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      }
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const shift = (g) => {
    const mv = (pt) => [pt[0] - cx, pt[1] - cy];
    if (g.type === "Point") return { ...g, coordinates: mv(g.coordinates) };
    if (g.type === "LineString") return { ...g, coordinates: g.coordinates.map(mv) };
    if (g.type === "MultiLineString" || g.type === "Polygon")
      return { ...g, coordinates: g.coordinates.map((l) => l.map(mv)) };
    return { ...g, coordinates: g.coordinates.map((p) => p.map((r) => r.map(mv))) };
  };

  const extent = Math.max(maxX - minX, maxY - minY);
  // ~0.035% of the extent: 4 m on a 12 km game map, 1.7 km across Westeros.
  const tol = Math.max(1, extent * 0.00035);
  const minArea = (tol * 4) ** 2;
  // 1e-6° ≈ 0.11 m; continent-scale worlds don't need that.
  const decimals = extent > 800_000 ? 4 : extent > 80_000 ? 5 : 6;
  const k = 10 ** decimals;
  const round = ([lon, lat]) => [Math.round(lon * k) / k, Math.round(lat * k) / k];

  const land = w.land
    .map((f) => ({ type: "Feature", properties: {}, geometry: convertArea(shift(f.geometry), tol, minArea, round) }))
    .filter((f) => f.geometry);
  const water = (w.water ?? [])
    .map((f) => ({ type: "Feature", properties: { name: f.properties?.name ?? "" }, geometry: convertArea(shift(f.geometry), tol, minArea, round) }))
    .filter((f) => f.geometry);
  const lines = (w.lines ?? [])
    .map((f) => ({ type: "Feature", properties: { kind: f.properties?.kind ?? "road" }, geometry: convertLine(shift(f.geometry), tol, round) }))
    .filter((f) => f.geometry);

  // The world itself is a place too: every landmass as one shape.
  const worldGeom = {
    type: "MultiPolygon",
    coordinates: land.flatMap((f) => polysOf(f.geometry)),
  };
  const placeSrc = [
    { properties: { name: w.name, kind: "world" }, geometry: null },
    ...w.places,
  ];
  const seen = new Set();
  const places = [];
  for (const f of placeSrc) {
    const p = f.properties;
    const geometry = f.geometry
      ? convertArea(shift(f.geometry), tol * 0.6, minArea / 4, round)
      : worldGeom;
    if (!geometry) continue;
    let id = `${w.id}/${slug(p.name)}`;
    while (seen.has(id)) id += "-2";
    seen.add(id);
    places.push({
      type: "Feature",
      id: places.length,
      properties: {
        id,
        name: p.name,
        kind: p.kind,
        ...(p.parent ? { parent: p.parent } : {}),
        ...(p.approx ? { approx: true } : {}),
      },
      geometry,
    });
    index.places.push({
      id,
      w: w.id,
      n: p.name,
      k: p.kind,
      ...(p.parent ? { p: p.parent } : {}),
      ...(p.aliases?.length ? { a: p.aliases } : {}),
      ...(p.approx ? { x: 1 } : {}),
      km2: Math.round(km2(geometry) * 100) / 100,
    });
  }

  const labels = w.labels.map((f) => ({
    type: "Feature",
    properties: { name: f.properties.name, kind: f.properties.kind, rank: f.properties.rank },
    geometry: { type: "Point", coordinates: round(unproject(shift(f.geometry).coordinates)) },
  }));

  // Bounds in lon/lat for fitting the camera to the whole world.
  let w0 = Infinity, s0 = Infinity, e0 = -Infinity, n0 = -Infinity;
  for (const p of worldGeom.coordinates)
    for (const [lon, lat] of p[0]) {
      w0 = Math.min(w0, lon); e0 = Math.max(e0, lon);
      s0 = Math.min(s0, lat); n0 = Math.max(n0, lat);
    }
  const bbox = [w0, s0, e0, n0];

  const meta = {
    id: w.id,
    name: w.name,
    franchise: w.franchise,
    franchiseShort: w.franchiseShort,
    confidence: w.scale.confidence,
    basis: w.scale.basis,
    sources: w.sources,
    bbox,
    extentKm: [Math.round((maxX - minX) / 100) / 10, Math.round((maxY - minY) / 100) / 10],
    landKm2: Math.round(km2(worldGeom) * 100) / 100,
  };
  const out = { ...meta, land: fc(land), water: fc(water), lines: fc(lines), places: fc(places), labels: fc(labels) };
  const json = JSON.stringify(out);
  writeFileSync(`${OUT}/${w.id}.json`, json);
  index.worlds.push(meta);
  console.log(
    `${w.id}: ${(json.length / 1e6).toFixed(2)} MB, land ${meta.landKm2} km², ${places.length} places, ${labels.length} labels, tol ${tol.toFixed(1)} m`,
  );
}

// Rebuilding a subset keeps the other worlds already in the index.
if (only.length) {
  try {
    const prev = JSON.parse(readFileSync(`${OUT}/index.json`, "utf8"));
    const rebuilt = new Set(index.worlds.map((w) => w.id));
    index.worlds = [...prev.worlds.filter((w) => !rebuilt.has(w.id)), ...index.worlds];
    index.places = [...prev.places.filter((p) => !rebuilt.has(p.w)), ...index.places];
  } catch {
    /* no previous index */
  }
}
index.worlds.sort((a, b) => a.franchise.localeCompare(b.franchise));
// The index ships to every visitor on first search; keep meta lean there.
const lean = {
  worlds: index.worlds.map(({ basis, sources, ...m }) => {
    void basis;
    void sources;
    return m;
  }),
  places: index.places,
};
writeFileSync(`${OUT}/index.json`, JSON.stringify(lean));
console.log(`index: ${lean.worlds.length} worlds, ${lean.places.length} places`);
