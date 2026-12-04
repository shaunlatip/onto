import type { Feature, Polygon, MultiPolygon, Position } from "geojson";

export type PlaceGeometry = Polygon | MultiPolygon;

/** A place's vertices as unit vectors on the sphere, in a frame where its
 *  centroid sits at lon 0 / lat 0 (the +x axis; +y east, +z north). MultiPolygon
 *  nesting (polygons → rings), each ring an interleaved xyz array. Precomputed
 *  once on select so dragging is one rotation per vertex, no Turf. */
export type LocalRings = Float64Array[][];

/** One outline that can be moved over the sphere on its own: its centroid,
 *  its rings in that centroid's frame, its outline at home (for the
 *  latitude-pinned slide) and the centroid latitudes it can reach. */
export interface Frame {
  center: [number, number];
  local: LocalRings;
  home: Feature<PlaceGeometry>;
  latRange: [number, number];
}

/** Where one moving outline sits: its centroid's lon/lat and its turn about
 *  that centroid, in degrees clockwise. */
export interface Pose {
  at: [number, number];
  rotation: number;
}

/** Which fictional world a place belongs to. Absent = the real Earth. */
export interface WorldRef {
  id: string;
  /** "Leonida" */
  name: string;
  /** "GTA VI" */
  franchiseShort: string;
}

/** One picked place, before it's combined with others in the same slot. The
 *  geometry is final (already land-clipped), not yet cleaned or smoothed. */
export interface PlacePart {
  id: string;
  label: string;
  shortLabel: string;
  geometry: PlaceGeometry;
  world?: WorldRef;
  /** Fictional places only: areas (lon/lat rings) where the world's map just
   *  stops. Outline there is a map edge, not a coast, and draws dashed. */
  open?: Position[][];
  /** Ski resorts: the resort's id in the ski dataset (runs, lifts, stats). */
  ski?: string;
  /** Live OSM places: the OSM ref ("R52411") and bounding-box diagonal in
   *  degrees, enough for a shared link to fetch the same outline again. */
  osm?: string;
  diag?: number;
}

/** The "Original locations" setting: both places shown where they really are
 *  instead of X laid over Y. */
export interface OriginalLocationsSetting {
  on: boolean;
  /** False while the two places sit on different maps (a fictional place
   *  beside a real one), where the setting can't apply. */
  available: boolean;
  onToggle: () => void;
}

/** Most places a single slot can combine ("Miami-Dade County, Monroe County…"). */
export const MAX_PARTS = 5;

export interface Place {
  id: string;
  /** Full disambiguated name, e.g. "Boston, Massachusetts, United States". */
  label: string;
  /** Short name for the sentence + readout, e.g. "Boston". */
  shortLabel: string;
  /** The picks this place is made of — one, or up to MAX_PARTS combined. */
  parts: PlacePart[];
  /** Set when the place is in a fictional world. */
  world?: WorldRef;
  /** [lon, lat] centroid of the real-world geometry. */
  center: [number, number];
  /** Geodesic ("true") area in square kilometers. */
  trueAreaKm2: number;
  /** True east-west and north-south extent of the bounding box, in km. */
  widthKm: number;
  heightKm: number;
  /** Longest straight-line span across the outline (great-circle), in km. */
  lengthKm: number;
  /** Original geometry at its real-world location (used for the static target Y). */
  feature: Feature<PlaceGeometry>;
  /** Outline in its centroid's frame, for fast overlay placement (the moving X). */
  local: LocalRings;
  /** Each part's own outline at home, drawn in its own color (for Y). */
  partFeatures: Feature<PlaceGeometry>[];
  /** Each part in its own centroid's frame, so on the moving side (X) every
   *  part is dragged and turned on its own. */
  partFrames: Frame[];
  /** Per part, polygon, ring: 1 where the segment from vertex i to i+1 runs
   *  along a fictional map's edge. Null for a part with no such edges. */
  partOpen: (Uint8Array[][] | null)[];
  /** Centroid latitudes [south, north] between which the placed outline stays
   *  inside the map's ±85.05° edge. Always includes the place's own latitude. */
  latRange: [number, number];
}
