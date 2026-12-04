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
import { area, booleanPointInPolygon, buffer, pointOnFeature } from "@turf/turf";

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

// ---------------------------------------------------------------------------
// Open edges: where a world's map stops on land (mountains, fog, an invisible
// wall) instead of meeting the sea. The app draws those stretches fading into
// a neutral mist rather than claiming ocean beyond them, and dashes place
// outlines that run along them. See "Open edges" in data/worlds-src/SPEC.md.

/** Flag each segment of a ring (in shifted meters, frame centered on 0,0 with
 *  half-sizes hw/hh) as open (1) or coast (0). */
function classifyRing(ring, spec, hw, hh, ext) {
  const n = ring.length - 1;
  const flags = new Uint8Array(n);
  if (spec) {
    // Manual boxes, normalized to the land bbox, y down.
    for (let i = 0; i < n; i++) {
      const nx = ((ring[i][0] + ring[i + 1][0]) / 2 + hw) / (2 * hw);
      const ny = (hh - (ring[i][1] + ring[i + 1][1]) / 2) / (2 * hh);
      flags[i] = spec.some(([x0, y0, x1, y1]) => nx >= x0 && nx <= x1 && ny >= y0 && ny <= y1) ? 1 : 0;
    }
    return flags;
  }
  // Auto: straight, axis-parallel stretches lying on the land bbox, i.e. the
  // source map's frame cutting through land. Coasts that merely touch the bbox
  // wiggle; a frame cut is ruler-straight.
  const near = ext * 0.01;
  // Axis-parallel within 0.05% of the extent or 1% of the segment's length.
  const straight = (d, len) => Math.abs(d) <= Math.max(ext * 0.0005, len * 0.01);
  const sideOf = ([ax, ay], [bx, by]) => {
    const len = Math.hypot(bx - ax, by - ay);
    if (straight(ax - bx, len)) {
      if (hw - ax < near && hw - bx < near) return 1; // east
      if (ax + hw < near && bx + hw < near) return 2; // west
    }
    if (straight(ay - by, len)) {
      if (hh - ay < near && hh - by < near) return 3; // north
      if (ay + hh < near && by + hh < near) return 4; // south
    }
    return 0;
  };
  const on = new Uint8Array(n);
  for (let i = 0; i < n; i++) on[i] = sideOf(ring[i], ring[i + 1]) ? 1 : 0;
  // Keep runs (wrapping around the ring start) longer than 2% of the side.
  const minRun = Math.min(hw, hh) * 2 * 0.02;
  for (const [a, b] of runsOf(on, 1)) {
    let len = 0;
    for (let k = a; k < b; k++) len += segLen(ring, k % n);
    if (len > minRun) for (let k = a; k < b; k++) flags[k % n] = 1;
  }
  return flags;
}

const segLen = (ring, i) => Math.hypot(ring[i + 1][0] - ring[i][0], ring[i + 1][1] - ring[i][1]);

/** Maximal runs [start, end) of segments equal to `v`, as indices that may run
 *  past n (wrap around the ring start). */
function runsOf(flags, v) {
  const n = flags.length;
  if (flags.every((f) => f === v)) return [[0, n]];
  // Start scanning just after a segment that isn't `v`.
  let s = 0;
  while (flags[s] === v) s++;
  const runs = [];
  for (let k = s + 1; k <= s + n; k++) {
    if (flags[k % n] !== v) continue;
    const a = k;
    while (k <= s + n && flags[k % n] === v) k++;
    runs.push([a, k]);
  }
  return runs;
}

/** Points of segments [a, b) of a ring (indices may wrap). */
function runPoints(ring, a, b) {
  const n = ring.length - 1;
  const pts = [];
  for (let k = a; k <= b; k++) pts.push(ring[k % n]);
  return pts;
}

/** Split a polyline into pieces no longer than `max` meters. */
function chunk(points, max) {
  const out = [];
  let cur = [points[0]];
  let len = 0;
  for (let i = 1; i < points.length; i++) {
    const d = Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
    cur.push(points[i]);
    len += d;
    if (len >= max && i < points.length - 1) {
      out.push(cur);
      cur = [points[i]];
      len = 0;
    }
  }
  if (cur.length >= 2) out.push(cur);
  return out;
}

/** Insert points so no edge of a ring is longer than `max` meters. */
function densifyRing(ring, max) {
  const out = [ring[0]];
  for (let i = 1; i < ring.length; i++) {
    const [ax, ay] = ring[i - 1];
    const [bx, by] = ring[i];
    const steps = Math.ceil(Math.hypot(bx - ax, by - ay) / max);
    for (let s = 1; s < steps; s++) out.push([ax + ((bx - ax) * s) / steps, ay + ((by - ay) * s) / steps]);
    out.push(ring[i]);
  }
  return out;
}

/** A band of half-width `half` meters around a polyline in planar meters, as
 *  one outer ring (holes dropped). Turf buffers on the sphere, so the world is
 *  scaled to ~1 km around 0,0, where the sphere is flat to well under a
 *  millimeter, buffered there and scaled back. */
function bandRing(points, half, extent) {
  const k = 1000 / extent;
  const s = k / 111_320; // meters → degrees at the equator, scaled by k
  const line = { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: points.map(([x, y]) => [x * s, y * s]) } };
  const b = buffer(line, half * k, { units: "meters", steps: 4 });
  if (!b) return null;
  const g = b.geometry;
  const outer = g.type === "Polygon" ? g.coordinates[0] : g.coordinates.sort((p, q) => q[0].length - p[0].length)[0][0];
  return outer.map(([x, y]) => [x / s, y / s]);
}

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

  // Open edges (see the block above classifyRing). `openEdges` absent: auto;
  // `[]`: none (islands); boxes: exactly those stretches.
  const hw = (maxX - minX) / 2;
  const hh = (maxY - minY) / 2;
  const fog = { open: [], coast: [], openLines: [] };
  let openLen = 0;
  let outlineLen = 0;
  if (!Array.isArray(w.openEdges) || w.openEdges.length) {
    const unproj = (pts) => pts.map((pt) => round(unproject(pt)));
    for (const f of w.land)
      for (const p of polysOf(shift(f.geometry))) {
        // Same simplification as the land layer, so the fades hug its edge.
        const ring = simplifyRing(p[0], tol);
        if (ringAreaM2(ring) < minArea) continue;
        const flags = classifyRing(ring, w.openEdges, hw, hh, extent);
        for (let i = 0; i < flags.length; i++) {
          const d = segLen(ring, i);
          outlineLen += d;
          if (flags[i]) openLen += d;
        }
        for (const [v, out] of [[0, fog.coast], [1, fog.openLines]])
          for (const [a, b] of runsOf(flags, v)) {
            // ~2.5 px at the fit zoom; the fades reach ~130 px, so plenty.
            const l = dp(runPoints(ring, a, b), extent * 0.0025);
            if (l.length >= 2) out.push(unproj(l));
          }
        for (const [a, b] of runsOf(flags, 1))
          for (const piece of chunk(dp(runPoints(ring, a, b), extent * 0.002), extent * 0.12)) {
            const band = bandRing(piece, extent * 0.008, extent);
            if (!band) continue;
            const zone = densifyRing(dp(band, extent * 0.001), extent * 0.03);
            fog.open.push({ type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [unproj(zone)] } });
          }
      }
    if (fog.open.length) {
      // With mist instead of sea behind the land, a land hole no water
      // feature covers would read as fog. Draw those as lakes.
      for (const f of land)
        for (const p of polysOf(f.geometry))
          for (const h of p.slice(1)) {
            const pt = pointOnFeature({ type: "Polygon", coordinates: [h] });
            if (!water.some((x) => booleanPointInPolygon(pt, x.geometry)))
              water.push({ type: "Feature", properties: { name: "" }, geometry: { type: "Polygon", coordinates: [h] } });
          }
    }
  }
  const hasOpen = fog.open.length > 0;
  const mls = (ls) => fc(ls.length ? [{ type: "Feature", properties: {}, geometry: { type: "MultiLineString", coordinates: ls } }] : []);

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
  const out = {
    ...meta,
    land: fc(land),
    water: fc(water),
    lines: fc(lines),
    places: fc(places),
    labels: fc(labels),
    ...(hasOpen ? { open: fc(fog.open), coast: mls(fog.coast), openLines: mls(fog.openLines) } : {}),
  };
  const json = JSON.stringify(out);
  writeFileSync(`${OUT}/${w.id}.json`, json);
  index.worlds.push(meta);
  const fogNote = hasOpen
    ? `, open ${Math.round((openLen / outlineLen) * 100)}% of outline (${Array.isArray(w.openEdges) ? `${w.openEdges.length} boxes` : "auto"}), ${fog.open.length} zones, fog ${(JSON.stringify([fog.open, fog.coast, fog.openLines]).length / 1e3).toFixed(0)} kB`
    : "";
  console.log(
    `${w.id}: ${(json.length / 1e6).toFixed(2)} MB, land ${meta.landKm2} km², ${places.length} places, ${labels.length} labels, tol ${tol.toFixed(1)} m${fogNote}`,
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
