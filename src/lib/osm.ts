import type { Geometry, MultiPolygon, Polygon } from "geojson";

// Nominatim's policy requires identifying contact info and blocks fake/example
// contacts (an "example.com" UA gets a hard 403). Point this at the real repo
// or a contact URL before deploying.
export const USER_AGENT = "Onto/0.1 (https://github.com/shaunlatip/onto)";

export const NOMINATIM = "https://nominatim.openstreetmap.org";

export function isAreaGeometry(
  g: Geometry | undefined | null,
): g is Polygon | MultiPolygon {
  return !!g && (g.type === "Polygon" || g.type === "MultiPolygon");
}

/** Search results only need an outline good enough to show while the
 *  detailed one loads, and only for big places (small ones wait for detail).
 *  ~300 m keeps a country's search response a fraction of what full detail
 *  costs, which matters because search runs on every pause in typing. */
export const PREVIEW_THRESHOLD = 0.003;

/** Boundary detail scales with the place: Nominatim simplifies to this many
 *  degrees, a fixed fraction of the place's bounding-box diagonal. Brown
 *  University (diag 0.035°) keeps every vertex; Canada (diag ~90°) drops to
 *  about 2 km, which is still finer than a screen pixel when it's in frame. */
export const DETAIL_FRACTION = 1 / 4000;
export const MIN_THRESHOLD = 1e-6;
export const MAX_THRESHOLD = 0.02;

export function detailThreshold(diagDeg: number): number {
  const t = diagDeg * DETAIL_FRACTION;
  return Math.min(MAX_THRESHOLD, Math.max(MIN_THRESHOLD, t));
}

/** "R13816239" → valid OSM ref for Nominatim's lookup endpoint. */
export const OSM_REF = /^[NWR]\d{1,12}$/;
