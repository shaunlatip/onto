# Onto

> See what any place looks like on top of anywhere else.

Onto is a small, focused tool for comparing the **true size** of two places. Type a
sentence — _"See **San Francisco** on **Manhattan**"_ — and Onto lays one place's
real outline over the other, at correct ground scale, so you can actually feel the
difference. Pick anything with a boundary: a city, a county, a metro area, a country.

It comes from the everyday habit of thinking about places in analogy ("SF is about
the size of Boston", "Cambridge is smaller than Oakland") and tries to make that
instinct visual and exact.

<!-- Add a screenshot here (capture from a real browser — the map needs WebGL): -->
<!-- ![Onto](docs/screenshot.png) -->

## What it does

- **Compare two places at true size.** The familiar place (X) is drawn as a movable
  overlay; the new place (Y) stays put. Drag X around to line it up.
- **Globe or flat map.** Mercator distorts size toward the poles, so the overlay math
  corrects for latitude — a country dragged north keeps its real ground area.
- **A readout** with area, width, and height for both, and the size multiple.
- **Search anything.** Live OpenStreetMap geocoding, plus bundled metro areas and a few
  curated multi-unit regions (Bay Area, New England, EU) that OSM doesn't return as one
  polygon.

- **Several places on one side.** Hover a place in the sentence and a small + appears;
  add up to five places to either side ("Miami-Dade County, Monroe County and Broward
  County on New York City"). They're unioned into one outline, and the readout gains a
  length metric (the longest great-circle span) for the Miami-to-Key-West kind of
  question.
- **Fictional worlds at real scale.** Thirteen game and fantasy maps (below) sit in the
  same search as real places. Lay Manhattan on Leonida, or Westeros on South America.
  Picking a world swaps the basemap for the world's own map (coast, lakes, rivers,
  roads, borders and labels) on a flat projection.

## Fictional worlds

Each world is drawn in meters from its source, then projected onto the globe with an
inverse Lambert azimuthal equal-area projection, so every area and distance the app
measures is true. The rest of the app doesn't know a world from a country.

| World | Land | Scale from | Confidence |
| --- | --- | --- | --- |
| Leonida (GTA VI) | 83.4 km² | Rockstar's official map poster legend, 2 in = 1 mi, matching its scale bar and mile grid | medium |
| San Andreas (GTA V) | 50.6 km² | In-game satellite map fitted to 61k game path nodes (1 unit = 1 m) | high |
| Liberty City (GTA IV) | 8.4 km² | In-game map fitted to the game's zone boxes | high |
| San Andreas (GTA SA) | 28.6 km² | Radar map, game x/y -3000..3000 m | high |
| Vice City (GTA VC) | 5.8 km² | Fan-redrawn map fitted to 3,952 game object positions | medium |
| Red Dead Redemption 2 | 38.1 km² | Rockstar's map tiles with a game-to-map fit (1 unit = 1 m) | high |
| Hyrule (Breath of the Wild) | 74.2 km² | Game coordinates (1 unit = 1 m) from the zeldamods object map; the 10 × 8 km playable field | high |
| Hyrule (Tears of the Kingdom) | 74.2 km² | Same, from the Tears of the Kingdom surface map | high |
| Skyrim | 15.4 km² | UESP map in game units, 70 units per meter | medium |
| The Highlands (Hogwarts Legacy) | 7.0 km² | Overland map in Unreal units (cm) | high |
| Paldea (Pokémon Scarlet and Violet) | 13.4 km² | In-game map and raid dens, 1 unit taken as 1 m | medium |
| Middle-earth | 10.4M km² | ME-GIS data scaled 2.0× to Tolkien's stated distances (the Shire, the Anduin, Letter 294) | medium |
| The Known World (A Song of Ice and Fire) | 34.4M km² | GoTRelease GIS, scaled so the Wall is 300 miles | medium |

Game maps are land only. Published "map size" figures usually include water or the
whole playable square, so they run higher (GTA V is often quoted at 81 km², Skyrim at
37 km²). Each world's source file records its checks against published figures in
`checks`.

## The parts worth a look

- **Land-accurate boundaries.** Administrative boundaries legally extend over water —
  San Francisco's city-county line runs out into the bay and the Pacific, so the raw
  shape is mostly water and unrecognizable. Onto clips every boundary to land
  (`src/lib/landclip.mjs`): oceans and bays are removed, **inland water is kept** (the
  Great Lakes stay part of a country). SF becomes the peninsula again; Canada loses
  Hudson Bay and the ocean between its Arctic islands.
- **High-resolution coastline.** Clipping is done against OpenStreetMap-derived land
  polygons, so coastlines are crisp (Manhattan keeps its rivers and Roosevelt Island)
  and aligned with the OSM boundaries being clipped. A coarse mask is used for
  country-scale shapes to keep it fast.
- **Legible outlines.** Boundaries are simplified size-adaptively and softened with a
  Chaikin pass, so a jagged municipal line (e.g. Dallas) reads cleanly without losing
  its real shape (`src/lib/shape.mjs`, `src/lib/smooth.mjs`).
- **Glass Lab** (`/glass`). A side project within the project: an interactive playground
  to compare approaches to "liquid glass" on the web (frosted blur → turbulence warp →
  edge-concentrated lens refraction → chromatic aberration), with live sliders.

## Run it locally

```bash
pnpm install
pnpm dev          # http://localhost:3000
```

The bundled data (land masks, metros, regions) is committed, so it runs out of the box.
There are no secrets or API keys — the basemap is keyless CARTO Positron and geocoding
uses the public OSM Nominatim endpoint.

## Regenerating the bundled data

The data under `data/` and `public/data/` is pre-built; you only need this to refresh it.

```bash
# Land masks (OSM simplified land polygons → clip masks)
node scripts/download.mjs https://osmdata.openstreetmap.de/download/simplified-land-polygons-complete-3857.zip /tmp/land.zip
unzip /tmp/land.zip -d /tmp/simplified-3857
node scripts/build-landmask-osm.mjs            # → data/land-mask*.json

# Curated regions (fetched from Nominatim, ~1 req/s)
node scripts/build-regions.mjs                 # → public/data/regions.geojson
```

Metros come from GHS-FUA (JRC R2019A); `scripts/build-metros.mjs` rebuilds
`public/data/metros.geojson` from that ingest (not included in the repo).

Fictional worlds have one source file each in `data/worlds-src/` (format in
`data/worlds-src/SPEC.md`), produced by the per-world scripts in `scripts/worlds/<id>/`
from downloads they document. To rebuild the app's world data from those files:

```bash
node scripts/worlds/validate.mjs data/worlds-src/skyrim.json   # schema, extents, areas
node scripts/build-worlds.mjs                                  # → public/data/worlds/
node scripts/build-worlds.mjs skyrim rdr2                      # just these worlds
```

QA and performance probes (Playwright with SwiftShader, since the map needs WebGL):
`scripts/qa-compound.mjs`, `scripts/qa-worlds.mjs`, `scripts/perf-worlds.mjs`.

## Tech

[Next.js](https://nextjs.org) · [MapLibre GL](https://maplibre.org) via
[react-map-gl](https://visgl.github.io/react-map-gl/) · [Turf.js](https://turfjs.org)
for geometry · Tailwind CSS.

## Data sources & licenses

Onto's code is MIT (see [LICENSE](LICENSE)). The data it uses is under these licenses —
attribution is required and is shown in the app:

- **OpenStreetMap** — boundary geocoding (Nominatim) and the land-polygon clip masks.
  © OpenStreetMap contributors, [ODbL](https://opendatacommons.org/licenses/odbl/).
  Land polygons via [osmdata.openstreetmap.de](https://osmdata.openstreetmap.de/).
- **Basemap** — CARTO Positron, built on OpenStreetMap / OpenMapTiles.
- **Metro areas** — GHS Functional Urban Areas, European Commission JRC (R2019A).
- **Fictional worlds** — the maps, names and places belong to their publishers
  (Rockstar Games, Bethesda, Warner Bros. Games, Nintendo, The Pokémon Company,
  the Tolkien Estate, George R. R. Martin). Outlines were traced for size comparison
  from fan GIS projects and game data; each world's sources and their licenses are
  listed in its `data/worlds-src/<id>.json` and credited in the app. Two need care
  before a public deploy. The Known World's GIS is CC BY-NC-SA 3.0 (non-commercial,
  share-alike), and ME-GIS (Middle-earth) declares no license and asks to be contacted
  first.

If you deploy this publicly, respect the
[Nominatim usage policy](https://operations.osmfoundation.org/policies/nominatim/)
(valid User-Agent, ≤1 req/s, no heavy use) — for real traffic, switch to a hosted
geocoder.
