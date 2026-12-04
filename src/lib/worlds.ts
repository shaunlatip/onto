import type {
  ExpressionSpecification,
  HeatmapLayerSpecification,
  SourceSpecification,
  StyleSpecification,
} from "maplibre-gl";
import type {
  FeatureCollection,
  MultiLineString,
  Point,
  Polygon,
  Position,
} from "geojson";
import type { GeocodeResult } from "@/app/api/geocode/route";
import type { PlaceGeometry, WorldRef } from "./types";

/** Fictional worlds, built by scripts/build-worlds.mjs into public/data/worlds.
 *  Searching only needs the small index; a world's geometry (land, labels,
 *  every place outline) downloads once, the first time one of its places is
 *  picked or its map is shown. */

export interface WorldMeta {
  id: string;
  name: string;
  franchise: string;
  franchiseShort: string;
  confidence: "high" | "medium" | "low";
  /** [west, south, east, north] in the world's lon/lat frame. */
  bbox: [number, number, number, number];
  extentKm: [number, number];
  landKm2: number;
}

interface IndexPlace {
  id: string;
  /** world id */
  w: string;
  /** name */
  n: string;
  /** kind */
  k: string;
  /** parent */
  p?: string;
  /** aliases */
  a?: string[];
  /** approximate boundary */
  x?: 1;
  km2: number;
}

export interface WorldData extends WorldMeta {
  basis: string;
  sources: Array<{ label: string; href: string; license?: string }>;
  land: FeatureCollection;
  water: FeatureCollection;
  lines: FeatureCollection;
  places: FeatureCollection<PlaceGeometry>;
  labels: FeatureCollection<Point>;
  /** Only for worlds whose map stops on land somewhere (mountains, fog, an
   *  invisible wall) instead of at the sea. `open`: bands around those
   *  stretches of the land outline; `coast` / `openLines`: the outline split
   *  into real coast and open edge, for the fades into mist. */
  open?: FeatureCollection<Polygon>;
  coast?: FeatureCollection<MultiLineString>;
  openLines?: FeatureCollection<MultiLineString>;
}

interface WorldIndex {
  worlds: WorldMeta[];
  places: IndexPlace[];
}

const fold = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();

interface Searchable {
  place: IndexPlace;
  world: WorldMeta;
  /** folded name + aliases (+ franchise for whole worlds) */
  terms: string[];
}

let indexPromise: Promise<{ worlds: WorldMeta[]; entries: Searchable[] }> | null =
  null;

function loadIndex() {
  if (!indexPromise) {
    indexPromise = fetch("/data/worlds/index.json")
      .then((r) => (r.ok ? (r.json() as Promise<WorldIndex>) : { worlds: [], places: [] }))
      .then((ix) => {
        const byId = new Map(ix.worlds.map((w) => [w.id, w]));
        const entries: Searchable[] = [];
        for (const p of ix.places) {
          const world = byId.get(p.w);
          if (!world) continue;
          const terms = [p.n, ...(p.a ?? [])];
          if (p.k === "world") terms.push(world.franchise, world.franchiseShort);
          entries.push({ place: p, world, terms: terms.map(fold) });
        }
        return { worlds: ix.worlds, entries };
      })
      .catch(() => {
        indexPromise = null;
        return { worlds: [], entries: [] };
      });
  }
  return indexPromise;
}

/** Warm the index (it's small) as soon as a search field is focused. */
export function prefetchWorldIndex() {
  void loadIndex();
}

const worldRef = (w: WorldMeta): WorldRef => ({
  id: w.id,
  name: w.name,
  franchiseShort: w.franchiseShort,
});

const KIND_WORD: Record<string, string> = {
  world: "World",
  region: "Region",
  kingdom: "Kingdom",
  county: "County",
  city: "City",
  district: "District",
  island: "Island",
  park: "Park",
  lake: "Lake",
  mountain: "Mountain",
  forest: "Forest",
  desert: "Desert",
};

/** "8.4 km²", "83 km²", "10 million km²": the size a world row leads with. */
function landFigure(km2: number): string {
  if (km2 < 10) return `${km2.toFixed(1)} km²`;
  if (km2 < 1e6) return `${Math.round(km2).toLocaleString("en-US")} km²`;
  return `${Math.round(km2 / 1e6)} million km²`;
}

function toResult({ place: p, world: w }: Searchable): GeocodeResult {
  const kindWord = KIND_WORD[p.k] ?? "Place";
  // A world's row already carries its franchise in the badge, so the detail
  // line gives its size instead.
  const where =
    p.k === "world"
      ? `${landFigure(p.km2)} of land`
      : `${kindWord} in ${p.p && p.p !== w.name ? `${p.p}, ` : ""}${w.name}`;
  return {
    id: p.id,
    label: `${p.n} · ${w.name} (${w.franchise})`,
    shortLabel: p.n,
    detail: p.x ? `${where} · approximate boundary` : where,
    kind: p.k,
    geometry: null,
    needsLandClip: false,
    world: worldRef(w),
  };
}

/** How well `terms` match `needle` (lower is better), or -1 for no match:
 *  exact, then prefix, then the start of a later word, then anywhere. */
function score(terms: string[], needle: string): number {
  let best = -1;
  for (const [i, t] of terms.entries()) {
    // Aliases and franchise names rank a notch below the place's own name.
    const penalty = i === 0 ? 0 : 0.5;
    let s = -1;
    if (t === needle) s = 0;
    else if (t.startsWith(needle)) s = 1;
    else if (t.includes(` ${needle}`) || t.includes(`-${needle}`)) s = 2;
    else if (needle.length >= 3 && t.includes(needle)) s = 3;
    if (s >= 0 && (best < 0 || s + penalty < best)) best = s + penalty;
  }
  return best;
}

/** Fictional places matching the query. `strong` are prefix-or-better matches
 *  (they lead the menu); the rest trail the real-world results. */
export async function searchWorlds(
  query: string,
  limit = 6,
): Promise<{ strong: GeocodeResult[]; weak: GeocodeResult[] }> {
  const needle = fold(query.trim());
  if (needle.length < 2) return { strong: [], weak: [] };
  const { entries } = await loadIndex();
  const hits: Array<{ e: Searchable; s: number }> = [];
  for (const e of entries) {
    const s = score(e.terms, needle);
    if (s >= 0) hits.push({ e, s });
  }
  hits.sort(
    (a, b) =>
      a.s - b.s ||
      // whole worlds first, then bigger places, so "the North" beats a hamlet
      Number(b.e.place.k === "world") - Number(a.e.place.k === "world") ||
      b.e.place.km2 - a.e.place.km2,
  );
  const top = hits.slice(0, limit);
  // A franchise word anywhere in a world's title ("zelda", "thrones") is as
  // good as a prefix: nobody types "zelda" looking for a real place.
  const isStrong = (h: { e: Searchable; s: number }) =>
    h.s < 2 || (h.e.place.k === "world" && h.s < 3);
  return {
    strong: top.filter((h) => isStrong(h)).map((h) => toResult(h.e)),
    weak: top.filter((h) => !isStrong(h)).map((h) => toResult(h.e)),
  };
}

/** Every world, as pickable results — the "Fictional worlds" suggestions an
 *  empty search field offers. */
export async function worldSuggestions(): Promise<GeocodeResult[]> {
  const { entries } = await loadIndex();
  return entries.filter((e) => e.place.k === "world").map(toResult);
}

/** One fictional place by its id ("got-known-world/westeros"), for a shared
 *  link. */
export async function worldResultById(id: string): Promise<GeocodeResult | undefined> {
  const e = (await loadIndex()).entries.find((x) => x.place.id === id);
  return e && toResult(e);
}

/** The biggest places inside one world — what an "add another" field offers
 *  when the side already holds a place from that world. */
export async function placesIn(worldId: string, limit = 8): Promise<GeocodeResult[]> {
  const { entries } = await loadIndex();
  return entries
    .filter((e) => e.world.id === worldId && e.place.k !== "world")
    .sort((a, b) => b.place.km2 - a.place.km2)
    .slice(0, limit)
    .map(toResult);
}

const worldCache = new Map<string, WorldData>();
const worldPromises = new Map<string, Promise<WorldData>>();

export function loadWorld(id: string): Promise<WorldData> {
  let p = worldPromises.get(id);
  if (!p) {
    p = fetch(`/data/worlds/${id}.json`)
      .then((r) => {
        if (!r.ok) throw new Error(`world ${id}: ${r.status}`);
        return r.json() as Promise<WorldData>;
      })
      .then((w) => {
        worldCache.set(id, w);
        return w;
      });
    p.catch(() => worldPromises.delete(id));
    worldPromises.set(id, p);
  }
  return p;
}

/** A world already downloaded (every picked fictional place guarantees its
 *  world is), or undefined. */
export function loadedWorld(id: string): WorldData | undefined {
  return worldCache.get(id);
}

/** The zones (outer rings, lon/lat) where a loaded world's map stops on land
 *  rather than at the sea, or undefined when it has none or isn't loaded. */
export function worldOpenZones(worldId: string): Position[][] | undefined {
  const zones = worldCache.get(worldId)?.open?.features;
  return zones?.length ? zones.map((f) => f.geometry.coordinates[0]) : undefined;
}

export async function worldPlaceGeometry(
  worldId: string,
  placeId: string,
): Promise<PlaceGeometry | null> {
  const w = await loadWorld(worldId);
  const f = w.places.features.find((x) => x.properties?.id === placeId);
  return f?.geometry ?? null;
}

// ---------------------------------------------------------------------------
// Map style

/** Same font stacks and glyph server as the CARTO basemaps, so a fictional
 *  map's labels read like the real one's. */
const GLYPHS =
  "https://tiles.basemaps.cartocdn.com/fonts/{fontstack}/{range}.pbf";
const FONT = {
  bold: ["Montserrat SemiBold", "Open Sans Bold", "Noto Sans Regular"],
  medium: ["Montserrat Medium", "Open Sans Regular", "Noto Sans Regular"],
  italic: ["Montserrat Regular Italic", "Open Sans Italic", "Noto Sans Regular"],
};

interface Palette {
  sea: string;
  /** Background beyond a world's open edges: between land and sea, so it
   *  claims neither. */
  mist: string;
  land: string;
  lake: string;
  river: string;
  road: string;
  rail: string;
  border: string;
  text: string;
  halo: string;
  region: string;
  waterText: string;
  waterHalo: string;
}

/** Picked from the three CARTO styles (background, water, place labels,
 *  state borders), so switching the basemap restyles fictional maps too. */
const PALETTES: Record<string, Palette> = {
  voyager: {
    sea: "#b0d0d6",
    mist: "#dfe6e6",
    land: "#fbf8f3",
    lake: "#b0d0d6",
    river: "#a5c9d0",
    road: "#ead9b8",
    rail: "#cfc7bc",
    border: "#dcbfc2",
    text: "#405c78",
    halo: "#f2f5f8",
    region: "#7c8a9b",
    waterText: "#51909c",
    waterHalo: "#e2eef0",
  },
  positron: {
    sea: "#d4dadc",
    mist: "#e6e9ea",
    land: "#fafaf8",
    lake: "#d4dadc",
    river: "#c5d0d4",
    road: "#e6e6e3",
    rail: "#dcdcd8",
    border: "#e1c5c7",
    text: "#697b89",
    halo: "#fafaf8",
    region: "#97a4ae",
    waterText: "#7a96a0",
    waterHalo: "#f5f5f3",
  },
  "dark-matter": {
    sea: "#2c353c",
    mist: "#1e2327",
    land: "#121212",
    lake: "#2c353c",
    river: "#3f5a6d",
    road: "#3a3c47",
    rail: "#33343c",
    border: "#55555f",
    text: "#ccd0e4",
    halo: "#222222",
    region: "#8f9aa3",
    waterText: "#9b9b9b",
    waterHalo: "#181818",
  },
};

/** Zoom at which the whole world fits ~1000 px (MapLibre's 512 px tiles, the
 *  world sits on the equator). Label tiers open relative to it, so a 10 km
 *  game map and a 5,000 km continent both reveal names at the same pace. */
function fitZoom(w: WorldMeta): number {
  const extentM = Math.max(w.extentKm[0], w.extentKm[1], 1) * 1000;
  return Math.log2((40_075_016 * 1000) / (512 * extentM));
}

/** How far the fades reach at the fit zoom, in px (the heatmap kernel radius;
 *  the Gaussian is about spent by then). */
const FADE_PX = 130;
/** Spacing of the points strung along the outline, as a fraction of the
 *  world's extent (~4 px at the fit zoom, well under the kernel's sigma). */
const FADE_STEP = 0.004;

/** Points every `step` degrees along each line. */
function alongLines(lines: FeatureCollection<MultiLineString>, step: number) {
  const features: FeatureCollection<Point>["features"] = [];
  for (const f of lines.features)
    for (const line of f.geometry.coordinates) {
      let t = 0; // distance into the current segment of the next point
      for (let i = 1; i < line.length; i++) {
        const [ax, ay] = line[i - 1];
        const [bx, by] = line[i];
        const len = Math.hypot(bx - ax, by - ay);
        for (; t <= len; t += step) {
          const k = len ? t / len : 0;
          features.push({
            type: "Feature",
            properties: {},
            geometry: { type: "Point", coordinates: [ax + (bx - ax) * k, ay + (by - ay) * k] },
          });
        }
        t -= len;
      }
    }
  return { type: "FeatureCollection" as const, features };
}

const rgba = (hex: string, a: number) => {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
};

/** Sea fading off real coasts and land fading off open edges, into the mist. */
function fogLayers(
  coast: FeatureCollection<MultiLineString>,
  openLines: FeatureCollection<MultiLineString>,
  bbox: WorldMeta["bbox"],
  c: Palette,
  z0: number,
  zoom: (z: number) => number,
): { sources: Record<string, SourceSpecification>; layers: HeatmapLayerSpecification[] } {
  const [west, south, east, north] = bbox;
  const step = FADE_STEP * Math.max(east - west, north - south);
  // Fixed ground reach from 3 zooms out to 2.5 in (base-2 exponential), then
  // fixed px so a close-up doesn't drown in fog.
  const zA = zoom(z0 - 3);
  const zB = Math.max(zA + 0.1, zoom(z0 + 2.5));
  const radiusAt = (z: number) => FADE_PX * 2 ** (z - z0);
  // A row of points spaced s px under a Gaussian of radius r (sigma r/3)
  // sums to about r / 3s; intensity 3s/r puts the outline at density ~1.
  // s scales with zoom; r only between zA and zB, so intensity makes up the
  // difference outside that range.
  const i0 = (3 * FADE_STEP * 1000) / FADE_PX;
  const stops: number[] = [];
  if (zA > 0) stops.push(0, i0 * 2 ** -zA);
  stops.push(zA, i0, zB, i0);
  if (zB < 24) stops.push(24, i0 * 2 ** (24 - zB));
  const heat = (id: string, source: string, color: string): HeatmapLayerSpecification => ({
    id,
    type: "heatmap",
    source,
    paint: {
      "heatmap-radius": ["interpolate", ["exponential", 2], ["zoom"], zA, radiusAt(zA), zB, radiusAt(zB)],
      "heatmap-intensity": ["interpolate", ["exponential", 2], ["zoom"], ...stops] as ExpressionSpecification,
      "heatmap-color": [
        "interpolate",
        ["linear"],
        ["heatmap-density"],
        0,
        rgba(color, 0),
        0.85,
        rgba(color, 1),
      ],
    },
  });
  return {
    sources: {
      coastFade: { type: "geojson", data: alongLines(coast, step) },
      openFade: { type: "geojson", data: alongLines(openLines, step) },
    },
    layers: [heat("coast-fade", "coastFade", c.sea), heat("open-fade", "openFade", c.land)],
  };
}

export function worldStyle(w: WorldData, styleKey: string): StyleSpecification {
  const c = PALETTES[styleKey] ?? PALETTES.voyager;
  const z0 = fitZoom(w);
  // MapLibre rejects zooms outside 0–24 (continents fit below zoom 1).
  const zoom = (z: number) => Math.min(24, Math.max(0, z));
  const rankZoom = (r: number) =>
    zoom([z0 - 3, z0 - 0.8, z0 + 0.2, z0 + 1][r - 1] ?? z0 + 1.5);
  const byRank = (rank: number): ExpressionSpecification => ["==", ["get", "rank"], rank];
  const isKind = (...kinds: string[]): ExpressionSpecification => [
    "in",
    ["get", "kind"],
    ["literal", kinds],
  ];

  const labelLayers = [1, 2, 3, 4].flatMap((rank) => [
    {
      id: `label-region-${rank}`,
      type: "symbol" as const,
      source: "labels",
      minzoom: rankZoom(rank),
      filter: ["all", byRank(rank), isKind("region")] as ExpressionSpecification,
      layout: {
        "text-field": ["get", "name"] as ExpressionSpecification,
        "text-font": FONT.bold,
        "text-size": [16, 14, 12, 11][rank - 1],
        "text-letter-spacing": 0.12,
        "text-max-width": 8,
        "symbol-sort-key": rank,
      },
      paint: {
        "text-color": c.region,
        "text-halo-color": c.halo,
        "text-halo-width": 1.2,
      },
    },
    {
      id: `label-water-${rank}`,
      type: "symbol" as const,
      source: "labels",
      minzoom: rankZoom(rank),
      filter: ["all", byRank(rank), isKind("water")] as ExpressionSpecification,
      layout: {
        "text-field": ["get", "name"] as ExpressionSpecification,
        "text-font": FONT.italic,
        "text-size": [15, 13, 12, 11][rank - 1],
        "text-letter-spacing": 0.06,
        "text-max-width": 8,
        "symbol-sort-key": rank,
      },
      paint: {
        "text-color": c.waterText,
        "text-halo-color": c.waterHalo,
        "text-halo-width": 1,
      },
    },
    {
      id: `label-place-${rank}`,
      type: "symbol" as const,
      source: "labels",
      minzoom: rankZoom(rank),
      filter: [
        "all",
        byRank(rank),
        ["!", isKind("region", "water")],
      ] as ExpressionSpecification,
      layout: {
        "text-field": ["get", "name"] as ExpressionSpecification,
        "text-font": rank <= 2 ? FONT.bold : FONT.medium,
        "text-size": [15, 13, 12, 11][rank - 1],
        "text-max-width": 8,
        "symbol-sort-key": rank,
      },
      paint: {
        "text-color": [
          "match",
          ["get", "kind"],
          "mountain",
          c.region,
          c.text,
        ] as ExpressionSpecification,
        "text-halo-color": c.halo,
        "text-halo-width": 1.2,
      },
    },
  ]);

  // Where a world's map stops on land (Skyrim's mountains, RDR2's every edge)
  // the background is a mist between land and sea, so it claims neither. Real
  // coasts get a soft band of sea and open edges a soft band of land, drawn
  // under the land fill so only their outer side shows, fading into the mist
  // like a vignette. The bands are heatmaps of points strung along the
  // outline: a Gaussian falloff with no line joins to streak on jagged coasts.
  const fadeLayers =
    w.open?.features.length && w.coast && w.openLines
      ? fogLayers(w.coast, w.openLines, w.bbox, c, z0, zoom)
      : null;
  const open = !!fadeLayers;
  // MapLibre composites a heatmap in the translucent pass with depth testing
  // off, so it lands on top of every fill drawn in the opaque pass, whatever
  // the layer order. Opacity a hair under 1 moves the land and lake fills to
  // the translucent pass, where layer order holds; it looks identical.
  const translucent = open ? { "fill-opacity": 0.999 } : {};

  return {
    version: 8,
    glyphs: GLYPHS,
    sources: {
      land: { type: "geojson", data: w.land, tolerance: 0.25 },
      water: { type: "geojson", data: w.water, tolerance: 0.25 },
      lines: { type: "geojson", data: w.lines, tolerance: 0.4 },
      borders: { type: "geojson", data: w.places, tolerance: 0.4 },
      labels: { type: "geojson", data: w.labels },
      ...fadeLayers?.sources,
    },
    layers: [
      { id: "sea", type: "background", paint: { "background-color": open ? c.mist : c.sea } },
      ...(fadeLayers?.layers ?? []),
      { id: "land", type: "fill", source: "land", paint: { "fill-color": c.land, ...translucent } },
      {
        id: "lakes",
        type: "fill",
        source: "water",
        paint: { "fill-color": c.lake, ...translucent },
      },
      {
        id: "rivers",
        type: "line",
        source: "lines",
        filter: isKind("river"),
        layout: { "line-join": "round", "line-cap": "round" },
        paint: {
          "line-color": c.river,
          "line-width": ["interpolate", ["linear"], ["zoom"], z0, 0.8, z0 + 4, 2.4],
        },
      },
      {
        id: "region-borders",
        type: "line",
        source: "borders",
        filter: isKind("region", "kingdom", "county"),
        layout: { "line-join": "round" },
        paint: {
          "line-color": c.border,
          "line-width": ["interpolate", ["linear"], ["zoom"], z0, 0.8, z0 + 4, 1.6],
          "line-dasharray": [3, 2],
        },
      },
      {
        id: "district-borders",
        type: "line",
        source: "borders",
        minzoom: zoom(z0 + 1.2),
        filter: isKind("district", "city"),
        layout: { "line-join": "round" },
        paint: {
          "line-color": c.border,
          "line-opacity": 0.7,
          "line-width": 0.8,
          "line-dasharray": [2, 2],
        },
      },
      {
        id: "roads",
        type: "line",
        source: "lines",
        minzoom: zoom(z0 + 0.6),
        filter: isKind("road"),
        layout: { "line-join": "round", "line-cap": "round" },
        paint: {
          "line-color": c.road,
          "line-width": ["interpolate", ["linear"], ["zoom"], z0, 0.6, z0 + 4, 2],
        },
      },
      {
        id: "rail",
        type: "line",
        source: "lines",
        minzoom: zoom(z0 + 1),
        filter: isKind("rail"),
        paint: { "line-color": c.rail, "line-width": 1, "line-dasharray": [2, 2] },
      },
      {
        id: "walls",
        type: "line",
        source: "lines",
        filter: isKind("wall", "border"),
        paint: {
          "line-color": c.region,
          "line-width": ["interpolate", ["linear"], ["zoom"], z0, 1.2, z0 + 4, 2.4],
        },
      },
      ...labelLayers,
    ],
  } as StyleSpecification;
}

/** Credits for the world on screen, appended to the Onto menu's line. */
export function worldAttribution(w: WorldData) {
  return w.sources.map((s) => ({ label: s.label, href: s.href }));
}

