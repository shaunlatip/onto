import type { FeatureCollection, LineString, MultiLineString, Position } from "geojson";
import type { GeocodeResult } from "@/app/api/geocode/route";
import { localLines, placeLines, type LocalLines } from "./geo";
import type { Place, PlaceGeometry, Pose } from "./types";

/** Ski resorts: a static dataset built by scripts/build-ski.mjs from
 *  OpenSkiMap (© OpenStreetMap contributors, ODbL). A small index loads on
 *  the first search; each resort's file (outline, runs, lifts, stats) loads
 *  when it's picked or pointed at. All of it is static CDN files: no server
 *  function runs for any of it. */

const BASE = "/data/ski";

export type Pass = "ikon" | "epic";
export type Convention = "north_america" | "europe" | "japan";
export type Difficulty =
  | "novice"
  | "easy"
  | "intermediate"
  | "advanced"
  | "expert"
  | "freeride"
  | "extreme"
  | "unknown";

interface IndexEntry {
  id: string;
  n: string;
  r: string;
  cc: string;
  p?: Pass[];
  c: [number, number];
  a?: string[];
}

export interface SkiStats {
  top_m: number | null;
  base_m: number | null;
  vertical_m: number | null;
  runs: {
    count: number;
    km: number;
    longest: { name: string | null; km: number; difficulty: Difficulty } | null;
    byDifficulty: Partial<Record<Difficulty, { count: number; km: number }>>;
  };
  lifts: {
    count: number;
    km: number;
    byType: Record<string, number>;
    longest: { name: string | null; km: number; type: string } | null;
  };
  skiableKm2: number | null;
  steepest?: { name: string | null; gradientPct: number; difficulty: Difficulty } | null;
}

export interface Resort {
  id: string;
  name: string;
  region: string;
  cc: string;
  passes: Pass[];
  convention: Convention;
  boundary: PlaceGeometry;
  stats: SkiStats;
  runs: FeatureCollection<LineString | MultiLineString, { d: Difficulty; n?: string; g?: 1 }>;
  lifts: FeatureCollection<LineString | MultiLineString, { t: string; n?: string }>;
}

let indexPromise: Promise<IndexEntry[]> | null = null;
function loadIndex(): Promise<IndexEntry[]> {
  indexPromise ??= fetch(`${BASE}/index.json`)
    .then((r) => (r.ok ? r.json() : { resorts: [] }))
    .then((j: { resorts: IndexEntry[] }) => j.resorts)
    .catch(() => {
      indexPromise = null;
      return [];
    });
  return indexPromise;
}
export const prefetchSkiIndex = () => void loadIndex();

const resorts = new Map<string, Promise<Resort | null>>();
const loaded = new Map<string, Resort>();
export function loadResort(id: string): Promise<Resort | null> {
  let p = resorts.get(id);
  if (!p) {
    p = fetch(`${BASE}/r/${encodeURIComponent(id)}.json`)
      .then((r) => (r.ok ? (r.json() as Promise<Resort>) : null))
      .then((r) => {
        if (r) loaded.set(id, r);
        else resorts.delete(id);
        return r;
      })
      .catch(() => {
        resorts.delete(id);
        return null;
      });
    resorts.set(id, p);
  }
  return p;
}
export const loadedResort = (id: string) => loaded.get(id);

const PASS_LABEL: Record<Pass, string> = { ikon: "Ikon Pass", epic: "Epic Pass" };
export const passLabel = (p: Pass) => PASS_LABEL[p];

const fold = (s: string) =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** Resorts matching a query, split like the fictional worlds: names that
 *  start with it lead the menu ("Vail" → Vail the resort beside Vail the
 *  town); looser matches trail. */
export async function searchSki(
  query: string,
): Promise<{ strong: GeocodeResult[]; weak: GeocodeResult[] }> {
  const q = fold(query.trim());
  if (q.length < 2) return { strong: [], weak: [] };
  const index = await loadIndex();
  const strong: GeocodeResult[] = [];
  const weak: GeocodeResult[] = [];
  for (const e of index) {
    const names = [e.n, ...(e.a ?? [])].map(fold);
    const starts = names.some((n) => n.startsWith(q) || n.split(/[\s-]+/).some((w) => w.startsWith(q)));
    const has = starts || names.some((n) => n.includes(q));
    if (!has) continue;
    (starts ? strong : weak).push(toResult(e));
    if (strong.length >= 4) break;
  }
  // Pass resorts first, then shorter names (closer matches).
  const rank = (r: GeocodeResult) => (r.ski?.passes.length ? 0 : 1);
  strong.sort((a, b) => rank(a) - rank(b) || a.shortLabel.length - b.shortLabel.length);
  return { strong: strong.slice(0, 3), weak: weak.slice(0, 2) };
}

function toResult(e: IndexEntry): GeocodeResult {
  const passes = e.p ?? [];
  return {
    id: `ski-${e.id}`,
    label: `${e.n}, ${e.r}`,
    shortLabel: e.n,
    detail: [passes.map(passLabel).join(" · "), e.r].filter(Boolean).join(" · "),
    kind: "ski resort",
    geometry: null,
    needsLandClip: false,
    ski: { id: e.id, passes },
  };
}

/** One resort's search result by its dataset id, for a shared link. */
export async function skiResultById(id: string): Promise<GeocodeResult | undefined> {
  const e = (await loadIndex()).find((x) => x.id === id);
  return e && toResult(e);
}

/** The resort's outline for the overlay. */
export async function resortGeometry(id: string): Promise<PlaceGeometry | null> {
  return (await loadResort(id))?.boundary ?? null;
}

/* ------------------------------------------------------------------------ */
/* Map layers: runs in their grade's color, lifts in ink.                    */

interface SkiLines {
  lines: Position[][];
  /** `n`, the run or lift name where OpenStreetMap has one, labels it. */
  props: { kind: "run" | "lift"; c: string; n?: string }[];
}

const LIFT_INK = "#30353b";

function linesOf(r: Resort): SkiLines {
  const color = new Map(grades(r.convention).map((g) => [g.key, g.color]));
  const lines: Position[][] = [];
  const props: SkiLines["props"] = [];
  const add = (g: LineString | MultiLineString, p: SkiLines["props"][number]) => {
    for (const l of g.type === "LineString" ? [g.coordinates] : g.coordinates) {
      if (l.length < 2) continue;
      lines.push(l);
      props.push(p);
    }
  };
  for (const f of r.runs.features) add(f.geometry, { kind: "run", c: color.get(f.properties.d) ?? GREY, n: f.properties.n });
  for (const f of r.lifts.features) add(f.geometry, { kind: "lift", c: LIFT_INK, n: f.properties.n });
  return { lines, props };
}

/** Each part's resort lines (a place can combine several resorts), or null
 *  for a part that isn't a loaded resort. */
function partSkiLines(place: Place): (SkiLines | null)[] {
  return place.parts.map((part) => {
    const r = part.ski ? loadedResort(part.ski) : undefined;
    return r ? linesOf(r) : null;
  });
}

function collect(lines: Position[][], props: SkiLines["props"]): FeatureCollection {
  return {
    type: "FeatureCollection",
    features: lines.map((coordinates, i) => ({
      type: "Feature",
      geometry: { type: "LineString", coordinates },
      properties: props[i],
    })),
  };
}

/** Runs and lifts where the resort really is (the new place, Y). */
export function skiHome(place: Place | null): FeatureCollection | null {
  if (!place) return null;
  const all = partSkiLines(place).filter((s) => s !== null);
  if (!all.length) return null;
  return collect(
    all.flatMap((s) => s.lines),
    all.flatMap((s) => s.props),
  );
}

type Carried = ({ local: LocalLines; props: SkiLines["props"] } | null)[];
const carried = new WeakMap<Place, Carried>();

/** Runs and lifts carried with each part of the familiar place (X) to its
 *  pose. The frame conversion is cached per place, so a drag frame is one
 *  rotation per vertex. `lifted` is the part being held. */
export function skiPlaced(
  place: Place | null,
  poses: Pose[] | null,
  lifted?: { index: number; scale: number },
): FeatureCollection | null {
  if (!place || !poses) return null;
  let c = carried.get(place);
  if (!c) {
    c = partSkiLines(place).map((s, i) =>
      s ? { local: localLines(place.partFrames[i], s.lines), props: s.props } : null,
    );
    // Only remember a hit: the resort file may still be loading.
    if (c.some(Boolean)) carried.set(place, c);
  }
  const lines: Position[][] = [];
  const props: SkiLines["props"] = [];
  c.forEach((part, i) => {
    const pose = poses[i];
    if (!part || !pose) return;
    const scale = lifted?.index === i ? lifted.scale : 1;
    lines.push(...placeLines(place.partFrames[i], part.local, pose, scale));
    props.push(...part.props);
  });
  return lines.length ? collect(lines, props) : null;
}

/** Any part of this place is a ski resort. */
export const hasSki = (place: Place | null) => !!place?.parts.some((p) => p.ski);

/* ------------------------------------------------------------------------ */
/* Difficulty: each region's own trail signs.                                */

export interface Grade {
  key: Difficulty;
  /** "Green", "Double black" */
  label: string;
  color: string;
  /** Trail-sign shape: the second channel, so no grade is color-only. */
  sign: "circle" | "square" | "diamond" | "double-diamond" | "triangle" | "none";
}

// Every grade color carries white text at 4.5:1 or better, so labels on the
// difficulty bar read the same on every block.
const GREEN = "#1e7b3c"; // 5.3:1
const BLUE = "#2563d9"; // 5.4:1
const RED = "#d8323c"; // 4.7:1
const BLACK = "#1d2126"; // 16:1
const ORANGE = "#b4540c"; // 5.0:1
const GREY = "#6b7178"; // 4.9:1

/** Each region's grades in difficulty order, easiest first. Only grades a
 *  resort has are shown. */
const GRADES: Record<Convention, Grade[]> = {
  north_america: [
    { key: "novice", label: "Green", color: GREEN, sign: "circle" },
    { key: "easy", label: "Green", color: GREEN, sign: "circle" },
    { key: "intermediate", label: "Blue", color: BLUE, sign: "square" },
    { key: "advanced", label: "Black", color: BLACK, sign: "diamond" },
    { key: "expert", label: "Double black", color: BLACK, sign: "double-diamond" },
    { key: "freeride", label: "Freeride", color: ORANGE, sign: "triangle" },
    { key: "extreme", label: "Extreme", color: ORANGE, sign: "double-diamond" },
    { key: "unknown", label: "Ungraded", color: GREY, sign: "none" },
  ],
  europe: [
    { key: "novice", label: "Green", color: GREEN, sign: "circle" },
    { key: "easy", label: "Blue", color: BLUE, sign: "circle" },
    { key: "intermediate", label: "Red", color: RED, sign: "circle" },
    { key: "advanced", label: "Black", color: BLACK, sign: "circle" },
    { key: "expert", label: "Expert", color: BLACK, sign: "diamond" },
    { key: "freeride", label: "Freeride", color: ORANGE, sign: "triangle" },
    { key: "extreme", label: "Extreme", color: ORANGE, sign: "diamond" },
    { key: "unknown", label: "Ungraded", color: GREY, sign: "none" },
  ],
  japan: [
    { key: "novice", label: "Green", color: GREEN, sign: "circle" },
    { key: "easy", label: "Green", color: GREEN, sign: "circle" },
    { key: "intermediate", label: "Red", color: RED, sign: "square" },
    { key: "advanced", label: "Black", color: BLACK, sign: "diamond" },
    { key: "expert", label: "Double black", color: BLACK, sign: "double-diamond" },
    { key: "freeride", label: "Freeride", color: ORANGE, sign: "triangle" },
    { key: "extreme", label: "Extreme", color: ORANGE, sign: "double-diamond" },
    { key: "unknown", label: "Ungraded", color: GREY, sign: "none" },
  ],
};

export function grades(convention: Convention): Grade[] {
  return GRADES[convention] ?? GRADES.north_america;
}

export interface MixRow extends Grade {
  count: number;
  km: number;
  /** Share of graded run length (0-1). */
  share: number;
}

/** Run length by grade, merged where a convention gives two keys one sign
 *  (North America's novice and easy are both green). Shares are of length,
 *  not run count: a 4 km green and a 200 m green aren't the same amount of
 *  skiing. */
export function difficultyMix(r: Resort): MixRow[] {
  const by = r.stats.runs.byDifficulty;
  const rows: MixRow[] = [];
  for (const g of grades(r.convention)) {
    const v = by[g.key];
    if (!v || (!v.km && !v.count)) continue;
    const same = rows.find((x) => x.label === g.label && x.sign === g.sign);
    if (same) {
      same.count += v.count;
      same.km += v.km;
    } else rows.push({ ...g, count: v.count, km: v.km, share: 0 });
  }
  const total = rows.reduce((s, x) => s + x.km, 0) || 1;
  for (const x of rows) x.share = x.km / total;
  return rows;
}

const LIFT_LABEL: Record<string, string> = {
  gondola: "Gondolas",
  cable_car: "Trams",
  chair_lift: "Chairlifts",
  mixed_lift: "Chondolas",
  drag_lift: "Surface lifts",
  "t-bar": "Surface lifts",
  "j-bar": "Surface lifts",
  platter: "Surface lifts",
  rope_tow: "Surface lifts",
  magic_carpet: "Carpets",
  funicular: "Funiculars",
  zip_line: "Zip lines",
};

/** Lift counts grouped into what a skier would call them. */
export function liftGroups(r: Resort): { label: string; count: number }[] {
  const out = new Map<string, number>();
  for (const [t, n] of Object.entries(r.stats.lifts.byType)) {
    const label = LIFT_LABEL[t] ?? "Other lifts";
    out.set(label, (out.get(label) ?? 0) + n);
  }
  return [...out].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count);
}
