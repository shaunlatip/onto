import { VectorTile } from "@mapbox/vector-tile";
import {
  booleanIntersects,
  booleanWithin,
  difference,
  feature,
  featureCollection,
  union,
} from "@turf/turf";
import type { Feature, MultiPolygon, Polygon, Position } from "geojson";
import Protobuf from "pbf";

/** Water-accurate edges for small places, from the basemap's own vector tiles.
 *
 *  The global land mask is a few hundred meters coarse: fine for a county, but
 *  Manhattan's outline cut straight lines across the Hudson's piers. The map is
 *  already downloading the same tiles for this view, and they carry water
 *  polygons drawn for zoom 13-15, so clipping against them costs no server
 *  calls (Carto's CDN, 30-day browser cache) and usually no extra download.
 *
 *  Only water that crosses the place's outline is removed: a river the
 *  boundary runs down the middle of, the bay off a pier. A lake wholly inside
 *  (Central Park's reservoir) stays part of the place, as it does in its
 *  official area. */

type Area = Polygon | MultiPolygon;

/** Places smaller than this (bbox diagonal, degrees; ~65 km) get the clip.
 *  Bigger ones fit at zooms where the land mask is already finer than a
 *  pixel. */
export const WATER_CLIP_DIAG = 0.6;
/** Most tiles one clip may read; picks the zoom (finest first, from 14). */
const MAX_TILES = 12;
const STYLE_URL = "https://basemaps.cartocdn.com/gl/voyager-gl-style/style.json";
const WATER_KINDS = new Set(["ocean", "water"]);

let templatePromise: Promise<string | null> | null = null;

/** The vector tile URL template, read from the live style (the URL carries a
 *  version that changes when Carto republishes). */
function tileTemplate(): Promise<string | null> {
  templatePromise ??= fetch(STYLE_URL)
    .then((r) => (r.ok ? r.json() : null))
    .then(async (style: { sources?: Record<string, { type: string; tiles?: string[]; url?: string }> } | null) => {
      const src = Object.values(style?.sources ?? {}).find((s) => s.type === "vector");
      if (src?.tiles?.[0]) return src.tiles[0];
      if (!src?.url) return null;
      const tj = (await (await fetch(src.url)).json()) as { tiles?: string[] };
      return tj.tiles?.[0] ?? null;
    })
    .catch(() => null)
    .then((t) => {
      if (!t) templatePromise = null;
      return t;
    });
  return templatePromise;
}

const lon2tile = (lon: number, z: number) => Math.floor(((lon + 180) / 360) * 2 ** z);
const lat2tile = (lat: number, z: number) => {
  const r = (lat * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z);
};

function tilesFor(b: [number, number, number, number]) {
  for (let z = 14; z >= 9; z--) {
    const x0 = lon2tile(b[0], z);
    const x1 = lon2tile(b[2], z);
    const y0 = lat2tile(b[3], z);
    const y1 = lat2tile(b[1], z);
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > MAX_TILES) continue;
    const tiles: [number, number, number][] = [];
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) tiles.push([z, x, y]);
    return tiles;
  }
  return [];
}

async function waterPolygons(
  template: string,
  [z, x, y]: [number, number, number],
): Promise<Feature<Polygon>[]> {
  const url = template
    .replace("{z}", String(z))
    .replace("{x}", String(x))
    .replace("{y}", String(y));
  const res = await fetch(url);
  if (!res.ok) return [];
  const layer = new VectorTile(new Protobuf(new Uint8Array(await res.arrayBuffer()))).layers
    .water;
  const out: Feature<Polygon>[] = [];
  for (let i = 0; i < (layer?.length ?? 0); i++) {
    const f = layer.feature(i);
    if (f.type !== 3 || !WATER_KINDS.has(String(f.properties.kind))) continue;
    const g = f.toGeoJSON(x, y, z).geometry;
    if (g.type === "Polygon") out.push(feature(g));
    else if (g.type === "MultiPolygon")
      for (const c of g.coordinates as Position[][][]) out.push(feature({ type: "Polygon", coordinates: c }));
  }
  return out;
}

/** The place minus the water crossing its outline; the input unchanged when
 *  there's nothing to remove or anything fails. */
export async function clipWater(
  geometry: Area,
  bounds: [number, number, number, number],
): Promise<Area> {
  try {
    const template = await tileTemplate();
    if (!template) return geometry;
    const pieces = (await Promise.all(tilesFor(bounds).map((t) => waterPolygons(template, t)))).flat();
    if (!pieces.length) return geometry;
    const place = feature(geometry);
    const near = pieces.filter((p) => booleanIntersects(p, place));
    if (!near.length) return geometry;
    // Tiles cut water at their edges; merge it back before judging "inside".
    const merged = near.length > 1 ? union(featureCollection(near)) : near[0];
    if (!merged) return geometry;
    const parts: Feature<Polygon>[] =
      merged.geometry.type === "Polygon"
        ? [merged as Feature<Polygon>]
        : merged.geometry.coordinates.map((c) => feature({ type: "Polygon", coordinates: c }));
    const crossing = parts.filter((p) => !booleanWithin(p, place));
    if (!crossing.length) return geometry;
    const water = crossing.length > 1 ? union(featureCollection(crossing)) : crossing[0];
    if (!water) return geometry;
    const clipped = difference(featureCollection([place, water as Feature<Area>]));
    return clipped?.geometry ?? geometry;
  } catch {
    return geometry;
  }
}
