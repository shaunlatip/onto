// The render pipeline that turns a raw/clipped boundary into the legible outline
// the app draws: drop fringe pieces, then size-adaptive simplify. Shared (plain
// ESM, allowJs) so geo.ts (the app), the build scripts, and the QA harness all
// produce the SAME shape — no more "the render showed detail the app discards".
import { area, bbox, centroid, simplify } from "@turf/turf";

export function toMultiPolygonCoords(geom) {
  return geom.type === "Polygon" ? [geom.coordinates] : geom.coordinates;
}

const polyFeature = (coordinates) => ({
  type: "Feature",
  geometry: { type: "Polygon", coordinates },
  properties: {},
});

/** Simplify tolerance as a fraction of the place's bbox diagonal. */
export const SIMPLIFY_FRACTION = 0.0006;

/** Past this many pieces the chain search below (quadratic) falls back to
 *  distance from the main piece alone. */
const MAX_CHAINED = 400;

function gapBetween(a, b) {
  const dx = Math.max(0, a[0] - b[2], b[0] - a[2]);
  const dy = Math.max(0, a[1] - b[3], b[1] - a[3]);
  return Math.hypot(dx, dy);
}

/**
 * Drop sub-polygons that don't belong in a place's mental footprint:
 * far-flung exclaves (SF's Farallones, overseas territories) that blow up the
 * bbox + scaling, and microscopic clip-noise specks. NEARBY islands are KEPT —
 * Manhattan's Roosevelt/Governors/Liberty islands are part of the place.
 *
 * "Nearby" chains: a piece stays if it's within reach of ANY kept piece, not
 * just the largest. A campus made of dozens of parcels (Brown University) or
 * an archipelago reads as one place even where its far end is several
 * main-piece widths from the biggest parcel.
 */
export function dropFringePolygons(geom) {
  if (geom.type !== "MultiPolygon" || geom.coordinates.length <= 1) return geom;
  const polys = geom.coordinates;
  const areas = polys.map((p) => area(polyFeature(p)));
  const mainIdx = areas.indexOf(Math.max(...areas));
  const boxes = polys.map((p) => bbox(polyFeature(p)));
  const mb = boxes[mainIdx];
  const reach = Math.hypot(mb[2] - mb[0], mb[3] - mb[1]) * 2;
  const speck = (i) => areas[i] < areas[mainIdx] * 0.0005;

  const near = new Array(polys.length).fill(false);
  near[mainIdx] = true;
  if (polys.length <= MAX_CHAINED) {
    const queue = [mainIdx];
    while (queue.length) {
      const k = queue.pop();
      for (let i = 0; i < polys.length; i++) {
        if (near[i] || speck(i) || gapBetween(boxes[k], boxes[i]) > reach) continue;
        near[i] = true;
        queue.push(i);
      }
    }
  } else {
    const mainC = centroid(polyFeature(polys[mainIdx])).geometry.coordinates;
    polys.forEach((p, i) => {
      const c = centroid(polyFeature(p)).geometry.coordinates;
      near[i] ||= !speck(i) && Math.hypot(c[0] - mainC[0], c[1] - mainC[1]) <= reach;
    });
  }
  return {
    type: "MultiPolygon",
    coordinates: polys.filter((_, i) => near[i]),
  };
}

/**
 * Clean for a legible outline: drop fringe, then simplify with a tolerance that
 * scales to the feature's own size (small islands keep detail, countries are
 * reduced). highQuality = full Douglas-Peucker, avoids angular artifacts.
 * Returns geometry (smoothing is applied separately so area can be measured here).
 * `keepFringe`: skip the exclave drop. Fictional worlds are curated data, so
 * every island in them is meant to be there.
 */
export function cleanShape(geometry, { keepFringe = false } = {}) {
  const geom = keepFringe ? geometry : dropFringePolygons(geometry);
  const feat = { type: "Feature", geometry: geom, properties: {} };
  const b = bbox(feat);
  const diagDeg = Math.hypot(b[2] - b[0], b[3] - b[1]);
  const count = toMultiPolygonCoords(geom).reduce(
    (n, poly) => n + poly.reduce((m, ring) => m + ring.length, 0),
    0,
  );
  if (count < 60) return geom;
  // 0.06% of the diagonal: about a pixel when the place fills the screen, so
  // nothing visible is lost at any size. No absolute floor: a fixed 20 m floor
  // turned a campus's 100 m parcels into triangles while a country never
  // noticed it.
  const tolerance = Math.min(0.05, Math.max(1e-6, diagDeg * SIMPLIFY_FRACTION));
  try {
    return simplify(feat, { tolerance, highQuality: true, mutate: false }).geometry;
  } catch {
    return geom;
  }
}
