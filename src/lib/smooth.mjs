// Chaikin corner-cutting to round the staircase out of admin boundaries — the
// blockiness shows even on inland cities (Dallas) where there's no water to
// clip, so this runs on every rendered shape. Plain ESM (allowJs) so the
// client (geo.ts), build scripts, and QA harness all smooth identically.

/** One Chaikin pass over a closed ring, treating it as a true loop so the
 *  start/end seam rounds like any other corner. Each pass ~doubles points.
 *  Each cut is a quarter of its segment, capped at `maxCut` (degrees): on a
 *  long straight edge (the 49th parallel, a map's own border) a quarter would
 *  shave a visible triangle off the corner. */
function chaikinRing(ring, iterations, maxCut) {
  // strip the duplicated closing vertex; we re-close at the end
  let pts = ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1]
    ? ring.slice(0, -1)
    : ring.slice();
  for (let it = 0; it < iterations; it++) {
    if (pts.length < 4) break; // too few to round without going degenerate
    const next = [];
    const n = pts.length;
    for (let i = 0; i < n; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % n];
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const t = Math.min(0.25, maxCut / (Math.hypot(dx, dy) || 1));
      next.push([a[0] + dx * t, a[1] + dy * t]);
      next.push([b[0] - dx * t, b[1] - dy * t]);
    }
    pts = next;
  }
  pts.push([pts[0][0], pts[0][1]]);
  return pts;
}

const smoothPolygon = (poly, iterations, maxCut) =>
  poly.map((ring) => chaikinRing(ring, iterations, maxCut));

/** 0.3% of the geometry's bbox diagonal, in degrees. Enough to round off an
 *  admin boundary's staircase; small enough that a campus's rectangular
 *  parcels stay rectangles instead of melting into octagons. */
function cutCap(polys) {
  let w = Infinity;
  let s = Infinity;
  let e = -Infinity;
  let n = -Infinity;
  for (const poly of polys) {
    for (const [x, y] of poly[0]) {
      if (x < w) w = x;
      if (x > e) e = x;
      if (y < s) s = y;
      if (y > n) n = y;
    }
  }
  return Math.hypot(e - w, n - s) * 0.003;
}

/**
 * Round the corners of a Polygon/MultiPolygon. Rings with very few points
 * (already smooth circles from the curated fallback) are left as-is.
 *
 * Default is ONE pass: the simplify step upstream already kills the staircase,
 * so a single Chaikin pass de-blocks inland boundaries (Dallas) without rounding
 * real coastline corners into a blob. Two passes measurably over-smooths coasts.
 */
export function smoothGeometry(geometry, iterations = 1) {
  if (!geometry || iterations < 1) return geometry;
  if (geometry.type === "Polygon") {
    const maxCut = cutCap([geometry.coordinates]);
    return { type: "Polygon", coordinates: smoothPolygon(geometry.coordinates, iterations, maxCut) };
  }
  if (geometry.type === "MultiPolygon") {
    const maxCut = cutCap(geometry.coordinates);
    return {
      type: "MultiPolygon",
      coordinates: geometry.coordinates.map((poly) => smoothPolygon(poly, iterations, maxCut)),
    };
  }
  return geometry;
}
