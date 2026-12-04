import type { GeocodeResult } from "@/app/api/geocode/route";
import { searchMetros } from "./metros";
import { searchRegions } from "./regions";
import { CURATED_PLACES } from "./places";
import { searchSki } from "./ski";
import type { PlaceGeometry, PlacePart } from "./types";
import { searchWorlds, worldOpenZones } from "./worlds";

export type { GeocodeResult };

/** A picked result as one part of a place, with its final outline. */
export function partOf(r: GeocodeResult, geometry: PlaceGeometry): PlacePart {
  // Where a world's map stops on land, its outline is drawn dashed.
  const open = r.world ? worldOpenZones(r.world.id) : undefined;
  return {
    id: r.id,
    label: r.label,
    shortLabel: r.shortLabel,
    geometry,
    ...(r.world ? { world: r.world } : {}),
    ...(open ? { open } : {}),
    ...(r.ski ? { ski: r.ski.id } : {}),
    ...(r.osm && r.diag ? { osm: r.osm, diag: r.diag } : {}),
  };
}

const clientCache = new Map<string, GeocodeResult[]>();
const CLIENT_CACHE_MAX = 50;

/** Merge bundled metros + curated regions (which Nominatim lacks) ahead of the
 *  live OSM admin results. */
export async function geocode(
  q: string,
  signal: AbortSignal,
): Promise<GeocodeResult[]> {
  const [extras, fiction, ski, nominatim] = await Promise.all([
    Promise.all([searchRegions(q), searchMetros(q)]).then(([a, b]) => [
      ...a,
      ...b,
    ]),
    searchWorlds(q),
    searchSki(q),
    fetchNominatim(q, signal),
  ]);
  // Only a curated REGION suppresses an identical-named OSM hit (we don't want
  // the hand-built region AND a worse OSM copy of it). A metro must NOT suppress
  // the city: "Boston" / "Dallas" should list BOTH the city and the metro area —
  // they're different places (city ~125 km² vs metro ~thousands).
  const regionNames = new Set(
    extras
      .filter((e) => e.kind === "region")
      .map((e) => e.shortLabel.toLowerCase()),
  );
  // Fictional names that start with the query lead ("Vice" → Vice City); looser
  // fictional matches trail the real world, so "Miami" stays about Miami.
  // Ski resorts follow the same rule: "Vail" lists Vail the resort beside
  // Vail the town. OSM's own copy of a resort's ski area drops out, since the
  // dataset's has runs, lifts and stats.
  const resortNames = new Set(
    ski.strong.map((s) => s.shortLabel.toLowerCase()),
  );
  const isOsmSkiDupe = (n: GeocodeResult) =>
    /^(winter_sports|ski|resort)$/.test(n.kind) &&
    resortNames.has(n.shortLabel.toLowerCase());
  return [
    ...fiction.strong,
    ...ski.strong,
    ...extras,
    ...nominatim.filter(
      (n) => !regionNames.has(n.shortLabel.toLowerCase()) && !isOsmSkiDupe(n),
    ),
    ...ski.weak,
    ...fiction.weak,
  ];
}

async function fetchNominatim(
  q: string,
  signal: AbortSignal,
): Promise<GeocodeResult[]> {
  // Nominatim ignores case and extra spaces, so the request does too: "Paris"
  // and "paris " share one CDN entry and one function call.
  const key = q.trim().toLowerCase().replace(/\s+/g, " ");
  const cached = clientCache.get(key);
  if (cached) return cached;

  try {
    const res = await fetch(`/api/geocode?q=${encodeURIComponent(key)}`, {
      signal,
    });
    if (!res.ok) return curatedFallback(q);
    const data = (await res.json()) as { results: GeocodeResult[] };
    const results = data.results.length ? data.results : curatedFallback(q);
    if (clientCache.size >= CLIENT_CACHE_MAX) {
      clientCache.delete(clientCache.keys().next().value!);
    }
    clientCache.set(key, results);
    return results;
  } catch (err) {
    if ((err as Error)?.name === "AbortError") throw err;
    return curatedFallback(q);
  }
}

/** If the network is down, still let the curated cities resolve. */
function curatedFallback(q: string): GeocodeResult[] {
  const needle = q.toLowerCase();
  return CURATED_PLACES.filter((p) =>
    p.shortLabel.toLowerCase().includes(needle),
  ).map((p) => ({
    id: `curated-${p.id}`,
    label: p.label,
    shortLabel: p.shortLabel,
    detail: p.label.split(", ").slice(1).join(", "),
    kind: "city",
    geometry: p.feature.geometry,
    needsLandClip: false,
  }));
}
