# Fictional world source data — spec

Each fictional world is one JSON file: `data/worlds-src/<id>.json`.
`scripts/build-worlds.mjs` turns these into what the app loads
(`public/data/worlds/<id>.json` + a small search index). Don't write to
`public/` directly.

## Coordinates

Planar **meters** at real-world scale. `x` grows east, `y` grows **north**
(flip image rows). The origin can be anywhere; the build recenters. If the
source uses game units, convert with the world's `scale.metersPerUnit` before
writing, so every coordinate in the file is already meters.

Round coordinates: whole meters for worlds under 100 km across, 10 m for
larger ones, 100 m for continent-scale (Westeros, Middle-earth).

## Shape

```ts
interface WorldSource {
  id: string;              // kebab-case, e.g. "gta6-leonida"
  name: string;            // world/map name as fans say it: "Leonida"
  franchise: string;       // "Grand Theft Auto VI"
  franchiseShort: string;  // short tag for menus: "GTA VI"
  scale: {
    basis: string;         // one or two sentences: how meters were derived
    confidence: "high" | "medium" | "low";
  };
  checks: Array<{          // known published figures vs what this file measures
    claim: string;         // "GTA V land area is often quoted as ~81 km²"
    source: string;        // URL
    measured: string;      // "land polygon = 79.6 km² (validate.mjs)"
  }>;
  sources: Array<{ label: string; href: string; license?: string }>;
  land: Feature<Polygon | MultiPolygon>[];   // landmasses; lakes may be holes
  water?: Feature<Polygon | MultiPolygon>[]; // inland lakes / bays drawn on land
  lines?: Feature<LineString | MultiLineString>[]; // props.kind: "river" | "road" | "rail" | "wall" | "border"
  places: Feature<Polygon | MultiPolygon>[]; // searchable areas, see below
  labels: Feature<Point>[];                  // map labels, see below
}
```

`places[].properties`:

- `name` (required): display name, "Vice City", "The North", "Hateno Village".
- `kind` (required): one of `region`, `county`, `city`, `district`,
  `island`, `park`, `lake`, `mountain`, `forest`, `desert`, `kingdom`.
- `parent` (optional): name of the containing place, for the menu detail line.
- `aliases` (optional): extra search terms, e.g. `["Vice"]`.
- `approx` (optional, boolean): `true` when the boundary is reconstructed
  (Voronoi from labels, hand-traced from a blurry image) rather than taken
  from game/canon data. The UI says so.

Don't add the whole world as a place; the build adds it from `land`.

`labels[].properties`: `name`, `kind` (`city` | `town` | `village` |
`landmark` | `region` | `water` | `mountain`), `rank` (1 = most important,
shown at the lowest zoom; 4 = minor).

## Quality bar

- **Scale is the point of the app.** Get meters right, cite the basis, and
  fill `checks` with at least two independent published figures (official
  statements, wiki measurements, game coordinates) compared against what the
  file measures. Run the validator and paste its numbers into `measured`.
- Coastlines should read as the real map at a glance: islands, bays,
  peninsulas. Aim for 500–5,000 vertices for the main landmass.
- Places: aim for 10–40 searchable areas (cities, districts, counties,
  regions, notable islands/parks). Labels: 30–200 points.
- Size budget: source file under ~3 MB. The build simplifies further.
- Prefer real exported data (game files, community GIS) over tracing. Fall
  back to vectorizing a map image (threshold water by color, trace contours,
  simplify, scale by known coordinates). Say which you did in `scale.basis`.

## Validate

```
node scripts/worlds/validate.mjs data/worlds-src/<id>.json
```

Prints schema errors, extents in km, land area, each place's area, and
labels that fall outside land. Fix every error before calling it done.

## Working rules

- Downloads go in `/tmp/onto-worlds/<id>/raw/` (untrusted; never run code
  from there). Your processing scripts go in `scripts/worlds/<id>/` and are
  committed so the data can be rebuilt. Run Python with `python3 -I`.
- Available: Node (repo has `shapefile`/`shp2json`), Python 3.9 with numpy,
  Pillow, scikit-image, scipy. No shapely/GDAL.
- Don't edit app code (`src/`), `public/`, or other worlds' files.
- Respect licenses: record each source's license; prefer CC/open data;
  fan-made maps get credited by name.
