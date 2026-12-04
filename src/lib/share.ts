import { DEFAULT_BACKGROUND_KEY, BACKGROUND_STYLES } from "./background";
import { fetchBoundaryWithNames } from "./boundary";
import { PALETTE, type SpanColor } from "./colors";
import { clipSelectedGeometry } from "./landmask";
import { DEFAULT_MAP_STYLE_KEY, MAP_STYLES } from "./map";
import { metroById } from "./metros";
import { partOf, type GeocodeResult } from "./nominatim";
import { DETAIL_FRACTION, PREVIEW_THRESHOLD } from "./osm";
import { curatedById } from "./places";
import { regionById } from "./regions";
import { resortGeometry, skiResultById } from "./ski";
import { MAX_PARTS, type PlaceGeometry, type PlacePart, type Pose } from "./types";
import { worldPlaceGeometry, worldResultById } from "./worlds";

/** A comparison as a link, made only when someone shares it; the page never
 *  writes its state to the address bar otherwise.
 *
 *    /?x=R62149_8.1@-1.2,47.3,30&y=R51477_15&view=flat&map=positron&bg=light
 *
 *  `x` (repeated): a part of the familiar place, optionally `@lon,lat,turn`
 *  where it was dragged and turned to. `y` (repeated): a part of the new
 *  place. Each part is its OSM ref and bounding-box diagonal (live places) or
 *  its id (resorts, regions, metros, fictional places). `c`: each part's
 *  palette index, X's parts then Y's, so the colors match the sender's.
 *  `original=1`: both places shown where they really are. `c`, `view`, `map`,
 *  `bg` and `original` appear only when they differ from the defaults. */

type Projection = "globe" | "mercator";

export interface ShareState {
  reference: PlacePart[];
  target: PlacePart[];
  poses: Record<string, Pose>;
  /** Each part's color, X's parts then Y's. */
  colors: SpanColor[];
  projection: Projection;
  styleKey: string;
  bgKey: string;
  /** Both places shown where they really are, not X over Y. */
  originalLocations: boolean;
}

interface SharedPart {
  token: string;
  pose?: Pose;
  /** Palette index. */
  color?: number;
}

export interface SharedLink {
  reference: SharedPart[];
  target: SharedPart[];
  projection: Projection;
  styleKey?: string;
  bgKey?: string;
  originalLocations: boolean;
}

/** Percent-encode, but leave the characters a query reads fine with. */
function enc(s: string): string {
  return encodeURIComponent(s).replace(/%(2C|2F|3A|40)/gi, (m) =>
    decodeURIComponent(m),
  );
}

const round = (n: number, places: number) => Number(n.toFixed(places));

function tokenOf(p: PlacePart): string {
  // The diagonal to two figures, as the boundary fetch keys it.
  return p.osm && p.diag ? `${p.osm}_${Number(p.diag.toPrecision(2))}` : p.id;
}

function poseText(pose: Pose): string {
  const [lon, lat] = pose.at;
  return `${round(lon, 4)},${round(lat, 4)},${round(pose.rotation, 1)}`;
}

export function shareUrl(base: string, s: ShareState): string {
  const q: string[] = [];
  for (const p of s.reference) {
    const pose = s.poses[p.id];
    q.push(`x=${enc(tokenOf(p))}${pose ? `@${poseText(pose)}` : ""}`);
  }
  for (const p of s.target) q.push(`y=${enc(tokenOf(p))}`);
  // A fresh page hands out 0, 1, 2… in this order; say so only if they differ.
  const colors = s.colors.map((c) => PALETTE.indexOf(c));
  if (colors.some((c, i) => c !== i)) q.push(`c=${colors.join(",")}`);
  if (s.projection === "mercator") q.push("view=flat");
  if (s.styleKey !== DEFAULT_MAP_STYLE_KEY) q.push(`map=${enc(s.styleKey)}`);
  if (s.bgKey !== DEFAULT_BACKGROUND_KEY) q.push(`bg=${enc(s.bgKey)}`);
  if (s.originalLocations) q.push("original=1");
  return `${base}?${q.join("&")}`;
}

function parsePart(raw: string): SharedPart {
  const at = raw.lastIndexOf("@");
  if (at < 0) return { token: raw };
  const [lon, lat, rotation] = raw.slice(at + 1).split(",").map(Number);
  const valid =
    Number.isFinite(lon) &&
    Math.abs(lat) <= 90 &&
    Number.isFinite(rotation);
  return {
    token: raw.slice(0, at),
    ...(valid ? { pose: { at: [lon, lat], rotation } } : {}),
  };
}

/** The comparison in a page's query string, or null when there isn't one. */
export function readShareLink(search: string): SharedLink | null {
  const q = new URLSearchParams(search);
  const colors = q.get("c")?.split(",").map(Number) ?? [];
  const side = (key: string, offset: number) => {
    const parts: SharedPart[] = [];
    q.getAll(key).forEach((raw, i) => {
      const part = parsePart(raw);
      // Skip empties and repeats; a place appears once per side.
      if (!part.token || parts.some((p) => p.token === part.token)) return;
      const c = colors[offset + i];
      if (Number.isInteger(c) && c >= 0 && c < PALETTE.length) part.color = c;
      parts.push(part);
    });
    return parts.slice(0, MAX_PARTS);
  };
  const reference = side("x", 0);
  const target = side("y", q.getAll("x").length);
  if (!reference.length && !target.length) return null;
  const map = q.get("map");
  const bg = q.get("bg");
  return {
    reference,
    target,
    projection: q.get("view") === "flat" ? "mercator" : "globe",
    originalLocations: q.get("original") === "1",
    ...(MAP_STYLES.some((m) => m.key === map) ? { styleKey: map! } : {}),
    ...(BACKGROUND_STYLES.some((b) => b.key === bg) ? { bgKey: bg! } : {}),
  };
}

const OSM_TOKEN = /^([NWR])(\d{1,12})_(\d*\.?\d+(?:e[-+]?\d+)?)$/;
const OSM_TYPE = { N: "node", W: "way", R: "relation" } as const;
/** Places at least this wide (degrees) were picked with the search preview's
 *  outline, which is the boundary at this diagonal's detail. */
const PREVIEW_DIAG = PREVIEW_THRESHOLD / DETAIL_FRACTION;

/** A live OSM place, rebuilt from its ref: the same outline the sender saw,
 *  clipped to land, and its names from the same lookup. */
async function osmPart(m: RegExpExecArray): Promise<PlacePart | null> {
  const [, type, num, d] = m;
  const diag = Number(d);
  const osm = `${type}${num}`;
  const b = await fetchBoundaryWithNames(osm, Math.min(diag, PREVIEW_DIAG));
  if (!b) return null;
  const label = b.label ?? b.name ?? osm;
  return {
    id: `${OSM_TYPE[type as keyof typeof OSM_TYPE]}${num}`,
    label,
    shortLabel: b.name ?? label.split(",")[0].trim(),
    geometry: await clipSelectedGeometry(b.geometry),
    osm,
    diag,
  };
}

/** Everything that isn't live OSM is in the app's own data. */
async function resultById(token: string): Promise<GeocodeResult | undefined> {
  if (token.startsWith("ski-")) return skiResultById(token.slice(4));
  if (token.startsWith("region-")) return regionById(token);
  if (token.startsWith("metro-")) return metroById(token);
  if (token.startsWith("curated-")) {
    const p = curatedById(token.slice("curated-".length));
    return (
      p && {
        id: token,
        label: p.label,
        shortLabel: p.shortLabel,
        detail: "",
        kind: "city",
        geometry: p.feature.geometry,
        needsLandClip: false,
      }
    );
  }
  return worldResultById(token);
}

async function geometryOf(r: GeocodeResult): Promise<PlaceGeometry | null> {
  if (r.world) return worldPlaceGeometry(r.world.id, r.id);
  if (r.ski) return resortGeometry(r.ski.id);
  return r.geometry;
}

async function resolvePart(token: string): Promise<PlacePart | null> {
  const osm = OSM_TOKEN.exec(token);
  if (osm) return osmPart(osm);
  const r = await resultById(token);
  const geometry = r && (await geometryOf(r));
  return r && geometry ? partOf(r, geometry) : null;
}

/** Hand the link over: the share sheet on touch devices that have one, the
 *  clipboard everywhere else. Resolves to what happened. */
export async function sendLink(
  url: string,
): Promise<"shared" | "copied" | "cancelled" | "failed"> {
  const touch = window.matchMedia("(pointer: coarse)").matches;
  if (touch && navigator.share) {
    try {
      await navigator.share({ url });
      return "shared";
    } catch (e) {
      if ((e as Error)?.name === "AbortError") return "cancelled";
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    return "copied";
  } catch {
    return "failed";
  }
}

export interface OpenedLink {
  reference: PlacePart[];
  target: PlacePart[];
  /** Where X's dragged parts sit, by part id. */
  poses: Record<string, Pose>;
  /** The sender's palette index for each part, by part id. */
  colorOf: Record<string, number>;
}

/** Fetch every part of a shared comparison. A part that can't be found drops
 *  out; the rest still open. */
export async function openShareLink(link: SharedLink): Promise<OpenedLink> {
  const resolve = (side: SharedPart[]) =>
    Promise.all(side.map((p) => resolvePart(p.token).catch(() => null)));
  const [ref, tgt] = await Promise.all([
    resolve(link.reference),
    resolve(link.target),
  ]);
  const poses: Record<string, Pose> = {};
  const colorOf: Record<string, number> = {};
  const note = (parts: (PlacePart | null)[], shared: SharedPart[]) =>
    parts.forEach((part, i) => {
      const { pose, color } = shared[i];
      if (!part) return;
      if (pose) poses[part.id] = pose;
      if (color !== undefined) colorOf[part.id] ??= color;
    });
  note(ref, link.reference);
  note(tgt, link.target);
  const present = (parts: (PlacePart | null)[]) =>
    parts.filter((p): p is PlacePart => !!p);
  return { reference: present(ref), target: present(tgt), poses, colorOf };
}
