# Ski resort data

Static files under `public/data/ski/`, served from the CDN with no server code.

- `index.json` lists every resort for search (about 380 KB raw, 120 KB gzipped).
- `r/<id>.json` holds one resort: outline, stats, runs and lifts.

## Sources and license

- [OpenSkiMap](https://openskimap.org) bulk exports (`https://tiles.openskimap.org/geojson/ski_areas.geojson`, `runs.geojson`, `lifts.geojson`), downloaded 2026-12-04. OpenSkiMap is built from OpenStreetMap and skimap.org by [openskidata-processor](https://github.com/russellporter/openskidata-processor).
- Ikon Pass and Epic Pass destination lists for 2026-27 in `passes.json`. Source URLs are listed in that file per pass and per destination.

The map data is licensed under the [Open Database License (ODbL) 1.0](https://opendatacommons.org/licenses/odbl/). Any screen that shows it must carry this attribution:

> © OpenStreetMap contributors, OpenSkiMap

These files are a derived database under the ODbL, so they stay under the ODbL.

## Coverage (build of 2026-12-04)

| | |
|---|---|
| Resorts | 3,577 in 68 countries |
| United States | 471 |
| Ikon Pass | 92 of 92 destinations matched (78 destinations plus 14 Bonus Mountains), 148 OpenSkiMap areas tagged `ikon` |
| Epic Pass | 59 of 59 destinations matched, 92 areas tagged `epic` |
| Total size | 36.3 MB raw, 8.2 MB gzipped. Median resort 4.8 KB, p95 33 KB, max 438 KB |

All downhill ski areas worldwide that pass the filter are included. The 60 MB budget was not reached, so no resort was cut for size.

An OpenSkiMap area is kept when it is operating (or has no status), lists downhill as an activity, has a name, and has at least 3 downhill runs, or at least 1 run and 2 lifts. Pass resorts are kept regardless. This dropped 863 unnamed areas and 1,444 areas without a real downhill network (nordic-only, a single tow, lifts with no mapped runs).

### Multi-mountain pass destinations

Each pass destination maps to one or more OpenSkiMap areas through the hand-checked `osm` id list in `passes.json`. Every mapped area gets the pass in `p` and the destination name as a search alias in `a`.

- When OpenSkiMap has one area for the whole destination (Whistler Blackcomb, Niseko United, Perisher, Verbier 4 Vallées, Sugarbush, Zermatt with Cervinia), that one area is tagged.
- When OpenSkiMap splits a destination into mountains (Aspen Snowmass, Palisades Tahoe, Big Bear, Killington-Pico, SkiBig3, Chamonix, Hakuba Valley, Shiga Kogen, Skirama Dolomiti), each mountain is its own resort, and searching for the destination name finds all of them.
- When OpenSkiMap has both an umbrella area and its members (Dolomiti Superski, Les 3 Vallées, Ski Arlberg), both are tagged. Their runs appear in the umbrella file and in each member file.
- Areas can be renamed for display (`rename` in `passes.json`). Example: OpenSkiMap's "Zermatt - Breuil-Cervinia, Breuil-Cervinia Ski Paradise" shows as "Zermatt Matterhorn", with the original name kept as an alias.

Members with no OpenSkiMap area of their own: Summit Central and Summit East (Snoqualmie), Samedan and S-chanf (St. Moritz), Bruson (Verbier), Smiggin Holes, Guthega and Blue Cow (inside the Perisher area), Brides-les-Bains and Saint-Martin-de-Belleville (villages inside Les 3 Vallées). The "Shiga Kogen" umbrella area has no runs assigned, so only its 11 member areas are built.

## Schema

### `index.json`

```json
{ "version": 1, "resorts": [
  { "id": "03b56bd4", "n": "Snowmass", "r": "Colorado, United States", "cc": "us",
    "p": ["ikon"], "c": [-106.9495, 39.1859], "a": ["Aspen Snowmass"] }
] }
```

- `id` is the shortest prefix of the OpenSkiMap area id that is unique in the build (8 hex characters today). It is stable as long as OpenSkiMap keeps the area id.
- `p` and `a` are omitted when empty.
- `c` is the center of the boundary's bounding box, rounded to 4 decimals.
- There is no `b` (bbox) in the index. Bboxes were 133 KB of a 503 KB index, so they were dropped to get under the 400 KB target. Each resort file has `bbox` and `center`.
- Resorts are sorted by total run length, largest first.
- Names: OpenSkiMap joins name variants with ", " ("ニセコユナイテッド, Niseko United"). The first Latin-script variant is shown and the others become aliases.

### `r/<id>.json`

```
{ id, name, region, cc, passes, convention, center, bbox, boundary, stats, runs, lifts }
```

- `convention` is `north_america`, `europe` or `japan`, from OpenSkiMap's `runConvention`. It tells the UI which color scheme the difficulty values come from.
- `boundary` is a Polygon or MultiPolygon in lon/lat, outer rings counter-clockwise. See "Boundaries" below.
- `runs` is a FeatureCollection of LineStrings with `d` (difficulty), `n` (name, omitted if none), `g: 1` for gladed runs. Downhill runs only. Area-type pistes (polygons) are not drawn as runs; they only shape the derived boundary.
- `lifts` is a FeatureCollection of LineStrings with `t` (OpenSkiMap `liftType`) and `n`. Operating lifts only.
- Coordinates have 5 decimals. Lines are simplified with Douglas-Peucker at 4 m. If a file would exceed 250 KB, the tolerance rises in 2 m steps up to 30 m. That happened for Dolomiti Superski (30 m, 438 KB), Ski amadé (26 m), Les Trois Vallées (10 m) and Les Portes du Soleil (6 m).

Difficulty keys present: `novice`, `easy`, `intermediate`, `advanced`, `expert`, `freeride`, `extreme`, `unknown` (no difficulty tagged).

Lift types present: `chair_lift`, `gondola`, `cable_car`, `funicular`, `railway`, `mixed_lift`, `t-bar`, `j-bar`, `platter`, `drag_lift`, `rope_tow`, `magic_carpet`.

### Stats

- `top_m`, `base_m`: highest and lowest elevation on any downhill run, from OpenSkiMap's DEM-sampled run coordinates. Lifts are used only if no run has elevation. `vertical_m = top_m - base_m`.
- `runs.count`: OSM often splits one piste into several ways. Segments with the same name (or the same piste number when unnamed) and the same difficulty count as one run. Segments with neither count one each. `byDifficulty` counts follow the same rule and sum to `count`.
- `runs.km`, `byDifficulty.*.km`: total length of every run segment.
- `runs.longest`: the longest chain of connected segments (ends within 30 m) that share a name and difficulty.
- `lifts.longest`: the longest single lift.
- `skiableKm2`: area of the boundary polygon. It is the footprint of the resort, not marketed skiable acreage.
- `steepest`: the named run with the steepest 100 m stretch in OpenSkiMap's elevation profile (sampled every ~25 m). Values above 120 % are treated as DEM errors and skipped. Treat it as approximate.

OSM numbers differ from resort marketing. Run counts are usually higher (Whistler Blackcomb: 501 here, 200+ marketed), because OSM maps traverses, connectors and named glades as runs. Verticals are close: within 5 % of the marketed figure for the eight spot-check resorts in `verify-ski.mjs`.

## Boundaries

1. If OpenSkiMap has a polygon outline and it holds at least 98 % of the resort's run vertices, it is used as is (simplified at 5 m). Exception: an outline more than 6 times the area of the derived footprint is replaced by the derived footprint. 1,725 resorts use the OSM outline, 27 hit the exception.
2. If the outline misses runs, it is merged with the derived footprint of the runs (468 resorts).
3. If there is no outline (OpenSkiMap has only a point), the footprint is derived (1,357 resorts).

The derived footprint is a morphological closing on a raster of the runs, lifts and area pistes: every cell within 290 m of a line, shrunk back by 250 m. The result is a 40 m buffer around the runs where gaps narrower than about 500 m are filled. Holes are filled, edges are smoothed and traced with marching squares, then simplified. This follows the resort's shape instead of a convex hull. Separate parts stay separate (MultiPolygon).

## Rebuild

```sh
node scripts/build-ski.mjs --download   # fetch the three exports into .context/ski-src (~1 GB), then build
node scripts/build-ski.mjs              # rebuild from files already in .context/ski-src
node scripts/verify-ski.mjs             # schema, containment and stats checks, plus spot checks
```

A build takes about 35 seconds. The runs export (~850 MB) is streamed line by line. Options are documented at the top of `scripts/build-ski.mjs`. Useful ones:

- `--match-report` prints how each pass destination resolved to OpenSkiMap areas. Run it after a new download, because OpenSkiMap ids can change when the underlying OSM data changes. An `osm` id that no longer exists falls back to name matching within 40 km and is flagged in the report.
- `--only "vail,whistler"` builds a few resorts for debugging (combine with `--out .context/ski-test`).
- `--budget-mb N` changes the size cap. Above the cap, resorts that are neither on a pass nor in the US are dropped, smallest run network first.

To update the pass lists, edit `passes.json` (each destination has `pass`, `name`, `lat`/`lon`, optional `members`, and the hand-checked `osm` list), then run `--match-report` and the build.
