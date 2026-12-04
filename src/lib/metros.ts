import type { MultiPolygon, Polygon } from "geojson";
import type { GeocodeResult } from "@/app/api/geocode/route";

/** Bundled metro / functional-urban-area polygons (GHS-FUA, JRC R2019A) for
 *  ~all global metros ≥ 1M population. Loaded once on first search. */

interface MetroResult extends GeocodeResult {
  /** lowercased name for matching */
  _search: string;
  pop: number;
}

interface MetroFeature {
  properties: { name: string; country: string; iso: string; pop: number };
  geometry: Polygon | MultiPolygon;
}

let metrosPromise: Promise<MetroResult[]> | null = null;

/** GHS-FUA stores country names with the spaces squeezed out
 *  ("UnitedStates", "DemocraticRepublicoftheCongo"). */
const COUNTRY_FIXES: Record<string, string> = {
  DemocraticRepublicoftheCongo: "Democratic Republic of the Congo",
  RepublicofCongo: "Republic of the Congo",
  CotedIvoire: "Côte d'Ivoire",
  Palestina: "Palestine",
};
function countryName(raw: string): string {
  return COUNTRY_FIXES[raw] ?? raw.replace(/([a-z])([A-Z])/g, "$1 $2");
}

function toResult(f: MetroFeature): MetroResult {
  const raw = f.properties.name;
  const short = raw.split(" [")[0].trim();
  const country = countryName(f.properties.country);
  return {
    id: `metro-${f.properties.iso}-${short}`,
    label: `${short} metropolitan area · ${country}`,
    shortLabel: short,
    detail: country,
    kind: "metro area",
    geometry: f.geometry,
    needsLandClip: false,
    _search: raw.toLowerCase(),
    pop: f.properties.pop,
  };
}

async function loadMetros(): Promise<MetroResult[]> {
  if (!metrosPromise) {
    metrosPromise = fetch("/data/metros.geojson")
      .then((r) => r.json())
      .then((fc: { features: MetroFeature[] }) => fc.features.map(toResult))
      .catch(() => []);
  }
  return metrosPromise;
}

/** One metro by its result id ("metro-USA-Boston"), for a shared link. */
export async function metroById(id: string): Promise<GeocodeResult | undefined> {
  return (await loadMetros()).find((m) => m.id === id);
}

/** Up to `limit` metros whose name contains the query, largest first. */
export async function searchMetros(
  query: string,
  limit = 3,
): Promise<GeocodeResult[]> {
  const needle = query.trim().toLowerCase();
  if (needle.length < 2) return [];
  const all = await loadMetros();
  return all
    .filter((m) => m._search.includes(needle))
    .sort((a, b) => b.pop - a.pop)
    .slice(0, limit)
    .map(({ _search, pop, ...r }) => {
      void _search;
      void pop;
      return r;
    });
}
