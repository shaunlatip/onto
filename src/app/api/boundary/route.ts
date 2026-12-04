import type { Geometry } from "geojson";
import {
  detailThreshold,
  isAreaGeometry,
  NOMINATIM,
  OSM_REF,
  USER_AGENT,
} from "@/lib/osm";

/** A picked place's boundary at a detail level that fits its size (see
 *  detailThreshold). Search results carry a coarse preview; this is the
 *  outline that ends up on the map.
 *
 *  GET /api/boundary?osm=R13816239&d=0.035
 *    osm: OSM type letter + id
 *    d:   the place's bounding-box diagonal in degrees (from the search hit)
 *
 *  Boundaries change rarely, so the CDN keeps each response for 30 days: a
 *  place is fetched from Nominatim about once a month however often it's
 *  picked. */

const HEADERS = {
  "Cache-Control": "public, s-maxage=2592000, stale-while-revalidate=2592000",
};

// Per-instance memory in front of the CDN, for repeat picks on a warm function.
const cache = new Map<string, Geometry>();
const CACHE_MAX = 100;

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const osm = searchParams.get("osm") ?? "";
  const diag = Number(searchParams.get("d"));
  if (!OSM_REF.test(osm) || !(diag > 0))
    return Response.json({ error: "bad request" }, { status: 400 });

  const threshold = detailThreshold(diag);
  const key = `${osm}@${threshold.toPrecision(2)}`;
  const hit = cache.get(key);
  if (hit) return Response.json({ geometry: hit }, { headers: HEADERS });

  const url = new URL(`${NOMINATIM}/lookup`);
  url.searchParams.set("format", "jsonv2");
  url.searchParams.set("osm_ids", osm);
  url.searchParams.set("polygon_geojson", "1");
  url.searchParams.set("polygon_threshold", threshold.toPrecision(2));

  let geometry: Geometry | undefined;
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": USER_AGENT, "Accept-Language": "en" },
      cache: "no-store",
    });
    if (!res.ok) return Response.json({ error: "upstream" }, { status: 502 });
    const items = (await res.json()) as { geojson?: Geometry }[];
    geometry = items[0]?.geojson;
  } catch {
    return Response.json({ error: "upstream" }, { status: 502 });
  }
  if (!isAreaGeometry(geometry))
    return Response.json({ error: "no boundary" }, { status: 404 });

  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
  cache.set(key, geometry);
  return Response.json({ geometry }, { headers: HEADERS });
}
