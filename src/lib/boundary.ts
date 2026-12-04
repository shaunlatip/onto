import type { MultiPolygon, Polygon } from "geojson";

/** A place's detailed outline and, from the same lookup, its names. */
export interface Boundary {
  geometry: Polygon | MultiPolygon;
  /** "Boston" */
  name?: string;
  /** "Boston, Suffolk County, Massachusetts, United States" */
  label?: string;
}

/** Detailed boundaries, fetched once per place per session. The promise is
 *  memoized so a prefetch (hover / arrow) and the pick share one request. */
const pending = new Map<string, Promise<Boundary | null>>();
const MAX = 40;

export function fetchBoundary(
  osm: string,
  diag: number,
): Promise<Polygon | MultiPolygon | null> {
  return fetchBoundaryWithNames(osm, diag).then((b) => b?.geometry ?? null);
}

export function fetchBoundaryWithNames(
  osm: string,
  diag: number,
): Promise<Boundary | null> {
  const key = `${osm}|${diag.toPrecision(2)}`;
  const hit = pending.get(key);
  if (hit) return hit;
  // URLSearchParams escapes the "+" in "3.7e+2", which would otherwise arrive as a space.
  const q = new URLSearchParams({ osm, d: diag.toPrecision(2), v: "2" });
  const p = fetch(`/api/boundary?${q}`)
    .then((r) => (r.ok ? r.json() : null))
    .then((j: Partial<Boundary> | null) =>
      j?.geometry ? { ...j, geometry: j.geometry } : null,
    )
    .catch(() => null);
  // A failed fetch shouldn't stick: the next pick tries again.
  void p.then((g) => {
    if (!g) pending.delete(key);
  });
  if (pending.size >= MAX) pending.delete(pending.keys().next().value!);
  pending.set(key, p);
  return p;
}

/** Below this diagonal (degrees, about 50 km) the search preview is too coarse
 *  to show even briefly: a campus or a park would flash as a few triangles. The
 *  pick waits for detail instead (usually 100–600 ms). */
export const WAIT_FOR_DETAIL_BELOW = 0.45;
/** Longest a small place waits for detail before falling back to the preview. */
export const DETAIL_TIMEOUT_MS = 4000;
/** A big place shows its preview unless detail arrives within this window
 *  (a cache hit), which avoids a visible swap. */
export const PREVIEW_GRACE_MS = 120;

export function timeout(ms: number): Promise<null> {
  return new Promise((r) => setTimeout(() => r(null), ms));
}
