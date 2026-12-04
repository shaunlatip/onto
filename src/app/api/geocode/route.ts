import type { Geometry, MultiPolygon, Polygon } from "geojson";
import { isAreaGeometry, NOMINATIM, PREVIEW_THRESHOLD, USER_AGENT } from "@/lib/osm";
import { worldRegion } from "@/lib/worldRegions";

/** Proxy OpenStreetMap Nominatim:
 *  - the browser can't set the User-Agent Nominatim's policy requires
 *  - lets us cache and keep the upstream + contact off the client
 *  Attribution ("© OpenStreetMap contributors") is shown in the UI. */

export interface GeocodeResult {
  id: string;
  /** Full disambiguated name. */
  label: string;
  /** Short leading token, e.g. "Boston". */
  shortLabel: string;
  /** Secondary line in the menu: where the place is, without repeating its
   *  name ("Suffolk County, Massachusetts, United States"; for a country, its
   *  world region). Empty when there's nothing useful to add. */
  detail: string;
  /** addresstype/class for a small badge, e.g. "city", "country". */
  kind: string;
  /** Polygon/MultiPolygon if this place has a usable boundary, else null.
   *  From search this is a coarse preview (see PREVIEW_THRESHOLD); the full
   *  outline comes from /api/boundary on pick. */
  geometry: Polygon | MultiPolygon | null;
  /** Whether selection should clip this Nominatim boundary to land. */
  needsLandClip: boolean;
  /** OSM ref ("R13816239") for fetching the detailed boundary. */
  osm?: string;
  /** Bounding-box diagonal in degrees; sets how detailed that fetch is. */
  diag?: number;
  /** Set for places in a fictional world. Their geometry loads with the world
   *  on pick, so `geometry` is null in search results. */
  world?: { id: string; name: string; franchiseShort: string };
  /** Set for ski resorts (static dataset, see src/lib/ski.ts). Their outline
   *  loads with the resort file on pick, so `geometry` is null here. */
  ski?: { id: string; passes: ("ikon" | "epic")[] };
}


// Small in-memory cache (per server instance). Nominatim asks for ≤1 req/s;
// debounce + this cache keep us well under for a portfolio tool.
const cache = new Map<string, GeocodeResult[]>();
const CACHE_MAX = 200;
const SEARCH_HEADERS = {
  "Cache-Control": "public, s-maxage=86400, stale-while-revalidate=604800",
};

interface NominatimItem {
  osm_type?: string;
  osm_id?: number;
  /** [south, north, west, east] as strings. */
  boundingbox?: string[];
  display_name?: string;
  name?: string;
  type?: string;
  class?: string;
  addresstype?: string;
  address?: { country_code?: string };
  geojson?: Geometry;
}

/** The display name minus the place's own name (and any postcode), so the
 *  secondary line adds context instead of echoing the title. Countries have
 *  nothing left over, so they get their world region. */
function detailOf(it: NominatimItem, label: string, name: string): string {
  const parts = label.split(",").map((p) => p.trim());
  if (parts[0]?.toLowerCase() === name.toLowerCase()) parts.shift();
  const rest = parts.filter((p) => p && !/^\d[\d\s-]*$/.test(p)).join(", ");
  return rest || worldRegion(it.address?.country_code) || "";
}

function resultsResponse(results: GeocodeResult[]) {
  return Response.json({ results }, { headers: SEARCH_HEADERS });
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const q = searchParams.get("q")?.trim() ?? "";
  if (q.length < 2) return resultsResponse([]);

  const key = q.toLowerCase();
  if (cache.has(key)) return resultsResponse(cache.get(key)!);

  const url = new URL(`${NOMINATIM}/search`);
  url.searchParams.set("format", "jsonv2");
  url.searchParams.set("polygon_geojson", "1");
  url.searchParams.set("polygon_threshold", String(PREVIEW_THRESHOLD));
  url.searchParams.set("addressdetails", "1");
  url.searchParams.set("limit", "6");
  url.searchParams.set("q", q);

  let items: NominatimItem[] = [];
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": USER_AGENT, "Accept-Language": "en" },
      // our own in-memory cache handles dedup; skip Next's persistent data
      // cache so a transient upstream failure can't get pinned for a day
      cache: "no-store",
    });
    if (res.ok) items = (await res.json()) as NominatimItem[];
  } catch {
    return resultsResponse([]);
  }

  const results: GeocodeResult[] = items.map((it) => {
    const label = it.display_name ?? it.name ?? "Unknown";
    const raw = isAreaGeometry(it.geojson) ? it.geojson : null;
    const shortLabel = it.name ?? label.split(",")[0]?.trim() ?? label;
    const [s, n, w, e] = (it.boundingbox ?? []).map(Number);
    const diag = Math.hypot(e - w, n - s);
    const osm =
      it.osm_type && it.osm_id
        ? `${it.osm_type[0].toUpperCase()}${it.osm_id}`
        : undefined;
    return {
      id: `${it.osm_type ?? "n"}${it.osm_id ?? label}`,
      label,
      shortLabel,
      detail: detailOf(it, label, shortLabel),
      kind: it.addresstype ?? it.type ?? it.class ?? "place",
      geometry: raw,
      needsLandClip: !!raw,
      ...(raw && osm && diag > 0 ? { osm, diag } : {}),
    };
  });

  // boundaries first, then points; keep insertion order within each group
  results.sort((a, b) => Number(!!b.geometry) - Number(!!a.geometry));

  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
  cache.set(key, results);

  return resultsResponse(results);
}
