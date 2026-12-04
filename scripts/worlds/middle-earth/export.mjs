// Step 1: export the ME-GIS shapefiles we use to GeoJSON in a work dir.
// Layers with a .cpg file are UTF-8; the rest are Windows-1252.
// Usage: node scripts/worlds/middle-earth/export.mjs [rawDir] [workDir]
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import * as shapefile from "shapefile";

const raw = process.argv[2] ?? "/tmp/onto-worlds/middle-earth/raw/ME-GIS";
const work = process.argv[3] ?? "/tmp/onto-worlds/middle-earth/work";
mkdirSync(work, { recursive: true });

const layers = [
  "Coastline2", "Lakes", "Rivers", "Roads", "Forests", "Wetlands02",
  "Cities", "Towns", "Hamlets", "Citadels", "Ruins", "Towers_and_Keeps",
  "Combined_Placenames", "Regions_Anno", "Mountains_Anno", "Hills",
  "Contours_18", "Vulcanism",
];
for (const l of layers) {
  const encoding = existsSync(`${raw}/${l}.cpg`) ? "utf-8" : "windows-1252";
  const fc = await shapefile.read(`${raw}/${l}.shp`, `${raw}/${l}.dbf`, { encoding });
  writeFileSync(`${work}/${l}.geojson`, JSON.stringify(fc));
  console.log(l, encoding, fc.features.length);
}
