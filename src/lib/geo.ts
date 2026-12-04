import { area, bbox, centroid, featureCollection, union } from "@turf/turf";
import type {
  Feature,
  FeatureCollection,
  MultiPolygon,
  Polygon,
  Position,
} from "geojson";
import type { SpanColor } from "./colors";
import type { Frame, LocalRings, Place, PlaceGeometry, PlacePart, Pose } from "./types";
import { smoothGeometry } from "./smooth.mjs";
import { cleanShape } from "./shape.mjs";

const D2R = Math.PI / 180;
const R2D = 180 / Math.PI;
/** Web Mercator's edge. MapLibre draws nothing past it — in the globe view
 *  too, whose tiles stop there and leave the poles as flat caps. */
const MAP_EDGE_LAT = 85.05;

/** Longest edge (in degrees) kept as a single segment. See densify(). */
const MAX_EDGE_DEG = 0.5;

function toMultiPolygonCoords(geom: PlaceGeometry): Position[][][] {
  return geom.type === "Polygon" ? [geom.coordinates] : geom.coordinates;
}

/** Split long edges into short ones along the same lon/lat line. MapLibre draws
 *  every edge straight in lon/lat, so a long edge — the US–Canada border runs
 *  ~20° along one parallel — follows a different ground path once the outline
 *  is rotated somewhere else, costing ~1% of area. Short edges don't. Adds only
 *  collinear points, so the outline at home is unchanged. */
function densify(geom: PlaceGeometry): PlaceGeometry {
  const coordinates = toMultiPolygonCoords(geom).map((poly) =>
    poly.map((ring) => {
      const out: Position[] = [ring[0]];
      for (let i = 1; i < ring.length; i++) {
        const [lon0, lat0] = ring[i - 1];
        const [lon1, lat1] = ring[i];
        const n = Math.ceil(
          Math.max(Math.abs(lon1 - lon0), Math.abs(lat1 - lat0)) / MAX_EDGE_DEG,
        );
        for (let k = 1; k < n; k++)
          out.push([lon0 + ((lon1 - lon0) * k) / n, lat0 + ((lat1 - lat0) * k) / n]);
        out.push(ring[i]);
      }
      return out;
    }),
  );
  return { type: "MultiPolygon", coordinates };
}

/** Vertices as unit vectors in the frame where `center` is lon 0 / lat 0:
 *  spin by −λ₀ about the polar axis, then tilt by −φ₀ about the east axis. */
function toLocal(geom: PlaceGeometry, center: [number, number]): LocalRings {
  const lon0 = center[0] * D2R;
  const cos0 = Math.cos(center[1] * D2R);
  const sin0 = Math.sin(center[1] * D2R);
  return toMultiPolygonCoords(geom).map((poly) =>
    poly.map((ring) => {
      const out = new Float64Array(ring.length * 3);
      ring.forEach(([lon, lat], i) => {
        const l = lon * D2R - lon0;
        const cp = Math.cos(lat * D2R);
        const px = cp * Math.cos(l);
        const pz = Math.sin(lat * D2R);
        out[i * 3] = px * cos0 + pz * sin0;
        out[i * 3 + 1] = cp * Math.sin(l);
        out[i * 3 + 2] = pz * cos0 - px * sin0;
      });
      return out;
    }),
  );
}

/** How far north / south the centroid can go before some vertex crosses the
 *  map edge. Tilting to latitude φ puts a local vertex (x, y, z) at
 *  sin(lat) = x·sinφ + z·cosφ = ρ·sin(φ + α), with ρ = √(x²+z²), α = atan2(z, x),
 *  so each vertex reaches the edge at φ = asin(sin(edge)/ρ) − α. */
function latRangeOf(local: LocalRings, originLat: number): [number, number] {
  const s = Math.sin(MAP_EDGE_LAT * D2R);
  let north = MAP_EDGE_LAT;
  let south = -MAP_EDGE_LAT;
  for (const poly of local)
    for (const ring of poly)
      for (let i = 0; i < ring.length; i += 3) {
        const rho = Math.hypot(ring[i], ring[i + 2]);
        if (rho <= s) continue; // this vertex never gets that far from the equator
        const reach = Math.asin(s / rho) * R2D;
        const alpha = Math.atan2(ring[i + 2], ring[i]) * R2D;
        north = Math.min(north, reach - alpha);
        south = Math.max(south, -reach - alpha);
      }
  // Already past the edge at home (Antarctica, whose ring runs along the pole):
  // any tilt drags the outline around the pole, which no map can draw. Pin it
  // to its own latitude; it can still slide east–west.
  if (south > originLat || north < originLat) return [originLat, originLat];
  return [south, north];
}

/** Mean Earth radius Turf measures with — fictional worlds are laid on the
 *  same sphere (scripts/build-worlds.mjs), so every length agrees. */
const EARTH_RADIUS_KM = 6371.0088;

/** Convex hull (monotone chain) of 2D points, returned as indices. */
function hullIndices(xs: number[], ys: number[]): number[] {
  const idx = xs.map((_, i) => i).sort((a, b) => xs[a] - xs[b] || ys[a] - ys[b]);
  const cross = (o: number, a: number, b: number) =>
    (xs[a] - xs[o]) * (ys[b] - ys[o]) - (ys[a] - ys[o]) * (xs[b] - xs[o]);
  const lower: number[] = [];
  for (const i of idx) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], i) <= 0)
      lower.pop();
    lower.push(i);
  }
  const upper: number[] = [];
  for (let k = idx.length - 1; k >= 0; k--) {
    const i = idx[k];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], i) <= 0)
      upper.pop();
    upper.push(i);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

/** Longest great-circle span between two points of the outline, in km — the
 *  "how long is it" number ("Miami to Key West"). The farthest pair is always
 *  on the hull; the hull is taken in the gnomonic view from the centroid,
 *  where great circles are straight lines, so it's the hull on the sphere. */
function longestSpanKm(local: LocalRings): number {
  const px: number[] = [];
  const py: number[] = [];
  const vs: number[] = [];
  let gnomonic = true;
  for (const poly of local)
    for (const ring of poly)
      for (let i = 0; i < ring.length; i += 3) {
        if (ring[i] <= 0.05) gnomonic = false;
        vs.push(ring[i], ring[i + 1], ring[i + 2]);
      }
  for (let i = 0; i < vs.length; i += 3) {
    // Past ~87° from the centroid the gnomonic view blows up; the plain
    // tangent-plane coordinates are a fine fallback for such huge places.
    const x = gnomonic ? vs[i] : 1;
    px.push(vs[i + 1] / x);
    py.push(vs[i + 2] / x);
  }
  let hull = hullIndices(px, py);
  if (hull.length > 1500) {
    const step = Math.ceil(hull.length / 1500);
    hull = hull.filter((_, i) => i % step === 0);
  }
  let minDot = 1;
  for (let a = 0; a < hull.length; a++) {
    const i = hull[a] * 3;
    for (let b = a + 1; b < hull.length; b++) {
      const j = hull[b] * 3;
      const dot = vs[i] * vs[j] + vs[i + 1] * vs[j + 1] + vs[i + 2] * vs[j + 2];
      if (dot < minDot) minDot = dot;
    }
  }
  return Math.acos(Math.max(-1, Math.min(1, minDot))) * EARTH_RADIUS_KM;
}

/** "Miami-Dade County and Monroe County", "A, B and C". */
export function listLabel(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** Union of the parts' cleaned shapes. Falls back to plain concatenation if
 *  the polygon clipper chokes, which still draws and measures right unless
 *  parts overlap. */
function combine(geoms: PlaceGeometry[]): PlaceGeometry {
  if (geoms.length === 1) return geoms[0];
  try {
    const u = union(
      featureCollection(geoms.map((g) => ({ type: "Feature", geometry: g, properties: {} }) as Feature<PlaceGeometry>)),
    );
    if (u) return u.geometry as PlaceGeometry;
  } catch {
    /* fall through */
  }
  return {
    type: "MultiPolygon",
    coordinates: geoms.flatMap((g) => toMultiPolygonCoords(g)),
  };
}

/** Compute everything we need about a place once, at selection time: true
 *  area, centroid, spans, and the outline in the centroid's frame. Several
 *  parts become one place: each is cleaned on its own (so one county's
 *  exclave rule can't drop the other county), then they're unioned. */
export function buildFromParts(parts: PlacePart[]): Place {
  const world = parts[0].world;
  const cleaned = parts.map(
    (p) => cleanShape(p.geometry, { keepFringe: !!p.world }) as PlaceGeometry,
  );
  // base = clipped/simplified outline; area is measured here, BEFORE smoothing,
  // so Chaikin's tiny corner-cutting shrink never skews the reported size.
  const baseGeom = combine(cleaned);
  const base: Feature<PlaceGeometry> = { type: "Feature", geometry: baseGeom, properties: {} };
  const trueAreaKm2 = area(base) / 1_000_000;
  const smoothed = smoothGeometry(baseGeom) as PlaceGeometry;
  // Centroid before densify(): it averages vertices, and the extra collinear
  // ones would drag it toward long straight borders.
  const c = centroid(smoothed).geometry.coordinates as [number, number];
  const feature: Feature<PlaceGeometry> = {
    type: "Feature",
    geometry: densify(smoothed),
    properties: {},
  };

  const b = bbox(feature);
  const midLat = (b[1] + b[3]) / 2;
  const widthKm = Math.abs(b[2] - b[0]) * 111.32 * Math.cos(midLat * D2R);
  const heightKm = Math.abs(b[3] - b[1]) * 110.574;

  const local = toLocal(feature.geometry, c);

  const latRange = latRangeOf(local, c[1]);

  // Each part's own outline and frame, so on the moving side every part can
  // be dragged and turned on its own.
  let partFeatures: Feature<PlaceGeometry>[] = [feature];
  let partFrames: Frame[] = [{ center: c, local, home: feature, latRange }];
  if (parts.length > 1) {
    partFeatures = [];
    partFrames = cleaned.map((g) => {
      const s = smoothGeometry(g) as PlaceGeometry;
      const pc = centroid(s).geometry.coordinates as [number, number];
      const home: Feature<PlaceGeometry> = { type: "Feature", geometry: densify(s), properties: {} };
      partFeatures.push(home);
      const pl = toLocal(home.geometry, pc);
      return { center: pc, local: pl, home, latRange: latRangeOf(pl, pc[1]) };
    });
  }
  const partOpen = parts.map((p, i) =>
    p.open?.length ? openSegments(partFeatures[i].geometry, p.open) : null,
  );

  return {
    id: parts.map((p) => p.id).join("+"),
    label: parts.map((p) => p.label).join(" + "),
    shortLabel: listLabel(parts.map((p) => p.shortLabel)),
    parts,
    ...(world ? { world } : {}),
    center: c,
    trueAreaKm2,
    widthKm,
    heightKm,
    lengthKm: longestSpanKm(local),
    feature,
    local,
    partFeatures,
    partFrames,
    partOpen,
    latRange,
  };
}

/** Ray-cast point-in-ring, in lon/lat. */
function inRing(x: number, y: number, ring: Position[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Flag each outline segment whose midpoint lies in one of the world's open
 *  zones (where its map stops rather than meets the sea). */
function openSegments(geom: PlaceGeometry, zones: Position[][]): Uint8Array[][] | null {
  const boxes = zones.map((z) => {
    let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
    for (const [x, y] of z) {
      if (x < w) w = x;
      if (x > e) e = x;
      if (y < s) s = y;
      if (y > n) n = y;
    }
    return [w, s, e, n];
  });
  let any = false;
  const flags = toMultiPolygonCoords(geom).map((poly) =>
    poly.map((ring) => {
      const f = new Uint8Array(ring.length);
      for (let i = 0; i < ring.length - 1; i++) {
        const x = (ring[i][0] + ring[i + 1][0]) / 2;
        const y = (ring[i][1] + ring[i + 1][1]) / 2;
        for (let k = 0; k < zones.length; k++) {
          const b = boxes[k];
          if (x < b[0] || x > b[2] || y < b[1] || y > b[3]) continue;
          if (inRing(x, y, zones[k])) {
            f[i] = 1;
            any = true;
            break;
          }
        }
      }
      return f;
    }),
  );
  return any ? flags : null;
}

/** Single-part convenience (curated fixtures, QA scripts). */
export function buildPlace(
  raw: Feature<PlaceGeometry>,
  meta: { id: string; label: string; shortLabel: string },
): Place {
  return buildFromParts([{ ...meta, geometry: raw.geometry }]);
}

/** Where X's centroid actually lands for a requested `target`: latitude held
 *  inside the place's `latRange` so the outline never runs off the map. */
export function clampPlacement(
  frame: { latRange: [number, number] },
  target: [number, number],
): [number, number] {
  const [south, north] = frame.latRange;
  return [target[0], Math.min(north, Math.max(south, target[1]))];
}

/** The crux. Place X's true-size outline with its centroid at `target` by
 *  ROTATING it over the sphere: tilt the centroid's frame up to the target
 *  latitude, then spin it to the target longitude. A rotation is a rigid move
 *  of the real ground shape, so area, shape and north-up all hold exactly at
 *  any latitude. The result is ordinary lon/lat that MapLibre projects exactly
 *  as it projects the basemap beneath it, so it is the same for Mercator and
 *  the globe: on the globe X looks like itself anywhere; on Mercator it swells
 *  toward the poles exactly as much as the real land around it does.
 *  `grabScale` is a tiny multiplier for the press-to-lift feedback.
 *  A few trig calls per vertex — safe to call per frame. */
export function placeOverlay(
  place: Place,
  target: [number, number],
  grabScale = 1,
): Feature<MultiPolygon> {
  return {
    type: "Feature",
    geometry: {
      type: "MultiPolygon",
      coordinates: placeRings(place, place.local, place.feature, target, grabScale),
    },
    properties: {},
  };
}

type Anchor = { center: [number, number]; latRange: [number, number] };

/** The rigid move from a frame's centroid to `target`, as a function of one
 *  local vector → [lon, lat]. Turn about the centroid (the +x axis) first:
 *  clockwise as seen from above, so north swings toward east. Then lift
 *  (`grabScale` scales the offset from the centroid in its tangent plane),
 *  tilt up to the target latitude and spin to its longitude. Every step is a
 *  rotation of the sphere, so area and shape hold exactly. */
function mover(
  latT: number,
  lonT: number,
  grabScale: number,
  rotation: number,
): (x: number, y0: number, z0: number) => [number, number] {
  const cosT = Math.cos(latT * D2R);
  const sinT = Math.sin(latT * D2R);
  const cosR = Math.cos(rotation * D2R);
  const sinR = Math.sin(rotation * D2R);
  return (x, y0, z0) => {
    const y = (y0 * cosR + z0 * sinR) * grabScale;
    const z = (z0 * cosR - y0 * sinR) * grabScale;
    const xr = x * cosT - z * sinT;
    const zr = x * sinT + z * cosT;
    return [lonT + Math.atan2(y, xr) * R2D, Math.atan2(zr, Math.hypot(xr, y)) * R2D];
  };
}

/** One outline (the union, or one part) rotated to `target`. */
function placeRings(
  frame: Anchor,
  local: LocalRings,
  home: Feature<PlaceGeometry>,
  target: [number, number],
  grabScale: number,
  rotation = 0,
): Position[][][] {
  const [lonT, latT] = clampPlacement(frame, target);
  if (frame.latRange[0] === frame.latRange[1])
    return slideTo(home, lonT - frame.center[0]);
  const move = mover(latT, lonT, grabScale, rotation);
  return local.map((poly) =>
    poly.map((ring) => {
      const out = Array.from<Position>({ length: ring.length / 3 });
      let prevLon = lonT;
      for (let i = 0, j = 0; i < ring.length; i += 3, j++) {
        const p = move(ring[i], ring[i + 1], ring[i + 2]);
        // keep each ring continuous across ±180° (MapLibre wraps lon > 180 fine)
        if (p[0] - prevLon > 180) p[0] -= 360;
        else if (prevLon - p[0] > 180) p[0] += 360;
        prevLon = p[0];
        out[j] = p;
      }
      return out;
    }),
  );
}

/** A lon/lat point as a unit vector in `center`'s frame (see toLocal). */
function localPoint([lon, lat]: [number, number], center: [number, number]): [number, number, number] {
  const l = (lon - center[0]) * D2R;
  const cp = Math.cos(lat * D2R);
  const px = cp * Math.cos(l);
  const pz = Math.sin(lat * D2R);
  const cos0 = Math.cos(center[1] * D2R);
  const sin0 = Math.sin(center[1] * D2R);
  return [px * cos0 + pz * sin0, cp * Math.sin(l), pz * cos0 - px * sin0];
}

/** Each part's pose when the whole place is put down at `at`, unturned:
 *  every part where the shared move takes its own centroid, so the parts keep
 *  their real arrangement until one is moved on its own. */
export function groupPoses(place: Place, at: [number, number]): Pose[] {
  const [lonT, latT] = clampPlacement(place, at);
  const pinned = place.latRange[0] === place.latRange[1];
  const move = mover(latT, lonT, 1, 0);
  return place.partFrames.map((f) => {
    const p: [number, number] = pinned
      ? [f.center[0] + lonT - place.center[0], f.center[1]]
      : move(...localPoint(f.center, place.center));
    return { at: clampPlacement(f, p), rotation: 0 };
  });
}

/** Where the rotate knob attaches: the point of the outline straight "up"
 *  from the centroid in the part's own frame (its top edge along its own
 *  north axis), moved with the part. It turns with the outline, so the knob
 *  keeps a fixed distance from the piece at any angle. */
export function rotateAnchor(frame: Frame, pose: Pose): [number, number] {
  let top = 0;
  let any = false;
  let maxZ = 0;
  for (const poly of frame.local)
    for (const ring of poly)
      for (let i = 0; i + 5 < ring.length; i += 3) {
        // Gnomonic coordinates, where the "up" ray is the line y = 0, z > 0.
        // (Past ~87° from the centroid they blow up; such a vertex can't be
        // the near edge anyway.)
        if (ring[i] < 0.05 || ring[i + 3] < 0.05) continue;
        const y1 = ring[i + 1] / ring[i];
        const z1 = ring[i + 2] / ring[i];
        const y2 = ring[i + 4] / ring[i + 3];
        const z2 = ring[i + 5] / ring[i + 3];
        if (z1 > maxZ) maxZ = z1;
        if ((y1 <= 0) === (y2 <= 0)) continue;
        const z = z1 + (y1 / (y1 - y2)) * (z2 - z1);
        if (z > top) {
          top = z;
          any = true;
        }
      }
  // A centroid outside its own outline (a crescent) has no crossing above
  // it: use the outline's northmost reach instead.
  const g = any ? top : maxZ;
  const x = 1 / Math.hypot(1, g);
  const [lonT, latT] = clampPlacement(frame, pose.at);
  return mover(latT, lonT, 1, pose.rotation)(x, 0, g * x);
}

/** Lines that travel with a part (a ski resort's runs and lifts), held in
 *  the part's centroid frame like its outline, so they move and turn with it
 *  exactly. */
export interface LocalLines {
  local: LocalRings;
  home: Feature<PlaceGeometry>;
}
export function localLines(frame: Frame, lines: Position[][]): LocalLines {
  const geometry: MultiPolygon = { type: "MultiPolygon", coordinates: [lines] };
  return {
    local: toLocal(geometry, frame.center),
    home: { type: "Feature", geometry, properties: {} },
  };
}
export function placeLines(
  frame: Frame,
  lines: LocalLines,
  pose: Pose,
  grabScale = 1,
): Position[][] {
  return placeRings(frame, lines.local, lines.home, pose.at, grabScale, pose.rotation)[0] ?? [];
}

/** A part pinned in latitude (it spans nearly pole to pole) only slides, so
 *  it can't turn either. */
export function canRotate(frame: Frame): boolean {
  return frame.latRange[0] !== frame.latRange[1];
}

/** A latitude-pinned place moved east–west only. That move is exact as a plain
 *  longitude shift, and unlike the rotation it keeps a ring's run along the
 *  pole (every vertex the same point in 3D) intact. */
function slideTo(home: Feature<PlaceGeometry>, dLon: number): Position[][][] {
  return toMultiPolygonCoords(home.geometry).map((poly) =>
    poly.map((ring) => ring.map(([x, y]) => [x + dLon, y])),
  );
}

/** Map features for one side, each part in its own color: a fill per part
 *  (`role: "fill"`) and its outline as lines (`role: "line"`), split where a
 *  fictional map's edge runs so those stretches can draw dashed (`open`).
 *  `poses` omitted = the place at home (Y); given = each part moved to its
 *  own pose (X). `lifted` is the part being held, drawn a hair larger. */
export function placeFeatures(
  place: Place,
  colors: SpanColor[],
  poses?: Pose[],
  lifted?: { index: number; scale: number },
): FeatureCollection {
  const features: Feature[] = [];
  place.parts.forEach((part, i) => {
    const color = colors[i];
    const f = place.partFrames[i];
    const pose = poses?.[i];
    const scale = lifted?.index === i ? lifted.scale : 1;
    const coords = pose
      ? placeRings(f, f.local, f.home, pose.at, scale, pose.rotation)
      : toMultiPolygonCoords(place.partFeatures[i].geometry);
    const props = { part: part.id, fill: color?.fill, line: color?.line };
    features.push({
      type: "Feature",
      geometry: { type: "MultiPolygon", coordinates: coords },
      properties: { ...props, role: "fill" },
    });
    const flags = place.partOpen[i];
    if (!flags) {
      features.push({
        type: "Feature",
        geometry: { type: "MultiLineString", coordinates: coords.flat() },
        properties: { ...props, role: "line", open: false },
      });
      return;
    }
    // Runs of segments with the same flag become one line each.
    const solid: Position[][] = [];
    const dashed: Position[][] = [];
    coords.forEach((poly, p) =>
      poly.forEach((ring, r) => {
        const f = flags[p]?.[r];
        let run: Position[] = [ring[0]];
        for (let k = 0; k < ring.length - 1; k++) {
          const open = f?.[k] === 1;
          const nextOpen = f?.[k + 1] === 1;
          run.push(ring[k + 1]);
          if (k === ring.length - 2 || open !== nextOpen) {
            (open ? dashed : solid).push(run);
            run = [ring[k + 1]];
          }
        }
      }),
    );
    for (const [lines, open] of [[solid, false], [dashed, true]] as const)
      if (lines.length)
        features.push({
          type: "Feature",
          geometry: { type: "MultiLineString", coordinates: lines },
          properties: { ...props, role: "line", open },
        });
  });
  return { type: "FeatureCollection", features };
}

/** Web-Mercator-safe bounds: latitudes clamped so fitBounds never throws. */
export function clampBounds(b: Bounds): Bounds {
  const lat = (v: number) => Math.max(-85, Math.min(85, v));
  return [b[0], lat(b[1]), b[2], lat(b[3])];
}

export type Bounds = [number, number, number, number];

export function featureBounds(feature: Feature): Bounds {
  return bbox(feature) as Bounds;
}

/** The smallest box holding both. */
export function mergeBounds(a: Bounds, b: Bounds): Bounds {
  return [
    Math.min(a[0], b[0]),
    Math.min(a[1], b[1]),
    Math.max(a[2], b[2]),
    Math.max(a[3], b[3]),
  ];
}

/** Bounding box covering both Y (static) and X (placed at `target`). */
export function unionBounds(
  target: Place,
  reference: Place,
  at: [number, number],
): Bounds {
  return mergeBounds(
    bbox(target.feature) as Bounds,
    bbox(placeOverlay(reference, at)) as Bounds,
  );
}

const areaFmt = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

const KM2_PER_MI2 = 2.589988;

export type AreaUnit = "km" | "mi";

/** Format an area in the chosen unit, e.g. "47 km²" or "18 mi²". */
export function formatArea(km2: number, unit: AreaUnit): string {
  const value = unit === "km" ? km2 : km2 / KM2_PER_MI2;
  const label = unit === "km" ? "km²" : "mi²";
  if (value < 10) return `${value.toFixed(1)} ${label}`;
  return `${areaFmt.format(Math.round(value))} ${label}`;
}

export function formatMultiple(n: number): string {
  // "0.01×" says little; "1/143 the size of" says it plainly. Fictional
  // continents next to real countries make tiny ratios common.
  if (n > 0 && n < 0.1) return `1/${areaFmt.format(Math.round(1 / n))}`;
  if (n >= 100) return `${areaFmt.format(Math.round(n))}×`;
  if (n >= 10) return `${n.toFixed(0)}×`;
  return `${n.toFixed(n < 2 ? 2 : 1)}×`;
}

export interface MeasurePair {
  /** Reference (familiar) place measure. */
  familiar: number;
  /** Target (new) place measure. */
  new: number;
}

export interface Readout {
  /** Short names of the parts on each side (one, or a combined list). */
  newNames: string[];
  familiarNames: string[];
  /** km² */
  size: MeasurePair;
  /** km (longest straight-line span) */
  length: MeasurePair;
  /** km (east-west extent) */
  width: MeasurePair;
  /** km (north-south extent) */
  height: MeasurePair;
}

/** Raw measures for both places; the component picks the metric + unit. */
export function readout(reference: Place, target: Place): Readout {
  return {
    newNames: target.parts.map((p) => p.shortLabel),
    familiarNames: reference.parts.map((p) => p.shortLabel),
    size: { familiar: reference.trueAreaKm2, new: target.trueAreaKm2 },
    length: { familiar: reference.lengthKm, new: target.lengthKm },
    width: { familiar: reference.widthKm, new: target.widthKm },
    height: { familiar: reference.heightKm, new: target.heightKm },
  };
}

/** Make a roughly-correct-area blob centered at a point — used only for the
 *  curated offline fallback set, where we want honest sizes without shipping
 *  full boundary data. Live geocoding provides real shapes. */
export function blobOfArea(
  center: [number, number],
  areaKm2: number,
  seed = 1,
): Feature<Polygon> {
  const [lon, lat] = center;
  // radius (km) of a circle with this area, then jitter into an irregular ring
  const rKm = Math.sqrt(areaKm2 / Math.PI);
  const kmPerDegLat = 110.574;
  const kmPerDegLon = 111.32 * Math.cos(lat * D2R);
  const n = 14;
  const ring: Position[] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const jitter = 0.78 + 0.34 * Math.abs(Math.sin(a * 2.3 + seed));
    const dLat = (Math.sin(a) * rKm * jitter) / kmPerDegLat;
    const dLon = (Math.cos(a) * rKm * jitter) / kmPerDegLon;
    ring.push([lon + dLon, lat + dLat]);
  }
  ring.push(ring[0]);
  return {
    type: "Feature",
    geometry: { type: "Polygon", coordinates: [ring] },
    properties: {},
  };
}
