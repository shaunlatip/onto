// Step 4: assemble data/worlds-src/middle-earth.json from the work files.
//
// Inputs (from export.mjs, land.py, mountains.py) are in raw ME-GIS meters.
// Every coordinate is multiplied by SCALE on output (see SCALE note) and
// rounded to 100 m. Region boundaries are hand-drawn here in raw km,
// following the ME-GIS rivers (see river-trace.mjs) and mountain crests,
// then clipped to land; they are marked approx.
//
// Usage: node scripts/worlds/middle-earth/build.mjs [workDir] [outFile]
import { readFileSync, writeFileSync } from "node:fs";
import { intersection, union } from "polyclip-ts";
import simplify from "@turf/simplify";

const WORK = process.argv[2] ?? "/tmp/onto-worlds/middle-earth/work";
const OUT = process.argv[3] ?? new URL("../../../data/worlds-src/middle-earth.json", import.meta.url).pathname;

// SCALE: ME-GIS draws the map in a 2,000 km frame, which comes out at about
// half of Tolkien's published distances (Shire 40 leagues across, Anduin
// ~1,388 mi, Hobbiton->Minas Tirith "600 miles south"). Each of those gives a
// factor of 1.9-2.3 against the raw data; 2.0 is used. See checks[].
const SCALE = 2.0;
const ROUND = 100;

const load = (n) => JSON.parse(readFileSync(`${WORK}/${n}.geojson`, "utf8")).features;
const km = (pts) => pts.map(([x, y]) => [x * 1000, y * 1000]);
const close = (r) => (r[0][0] === r.at(-1)[0] && r[0][1] === r.at(-1)[1] ? r : [...r, r[0]]);
const dedupe = (pts) => pts.filter((p, i, a) => i === 0 || p[0] !== a[i - 1][0] || p[1] !== a[i - 1][1]);
const poly = (pts) => [[close(km(dedupe(pts)))]]; // MultiPolygon geom for polyclip

// ---------- land ----------
const landPolys = JSON.parse(readFileSync(`${WORK}/land.json`, "utf8")).polygons;
const LAND = landPolys; // MultiPolygon coordinates (raw m)

// ---------- shared boundary lines (raw km) ----------
// Lindon / Eriador: Lune river, the Tower Hills, the southern Ered Luin.
const L1 = [[310, 1400], [330, 1330], [373, 1287], [412, 1260], [407, 1199], [441, 1131], [434, 1112],
  [396, 1099], [390, 1075], [420, 1050], [425, 1000], [420, 950], [410, 880]];
// Misty Mountains crest, Gundabad -> Methedras.
const MM = [[880, 1300], [890, 1260], [905, 1200], [925, 1120], [938, 1094], [935, 1060], [925, 1000],
  [880, 950], [860, 920], [835, 880], [817, 875]];
// Glanduin + Gwathló (Greyflood) to the sea.
const GREYFLOOD = [[817, 875], [784, 873], [757, 892], [742, 891], [734, 898], [724, 892], [697, 905],
  [689, 901], [660, 903], [635, 864], [609, 859], [590, 840], [569, 837], [535, 807], [480, 790]];
// Baranduin (Brandywine), Bridge -> sea.
const BRANDYWINE = [[561, 1046], [549, 1024], [553, 1011], [536, 989], [552, 969], [522, 952], [519, 935],
  [481, 923], [473, 894], [429, 907], [419, 885], [410, 880]];
// Great East Road: Brandywine Bridge -> Weathertop -> Last Bridge.
const ROAD = [[561, 1046], [595, 1045], [640, 1050], [679, 1052], [720, 1052], [772, 1050]];
// Mitheithel from the Last Bridge down to the Bruinen confluence and Tharbad.
const HOARWELL = [[772, 1050], [751, 1005], [746, 971], [688, 933], [660, 903]];
// Bruinen, confluence -> Rivendell -> crest.
const BRUINEN = [[746, 971], [772, 990], [804, 995], [816, 1005], [818, 1026], [825, 1031], [861, 1034],
  [887, 1075], [938, 1094]];
// Arthedain / Rhudaur / Angmar lines.
const WEATHER = [[679, 1052], [645, 1100], [660, 1160], [680, 1250], [650, 1300]];
const ARNOR_N = [[330, 1330], [550, 1330], [650, 1300]];
const ANGMAR_S = [[650, 1300], [760, 1220], [870, 1200], [905, 1200]];
// White Mountains crest, Halifirien -> west end (Rohan / Gondor).
const WHITE = [[1000, 686], [960, 684], [920, 692], [880, 702], [850, 708], [820, 712], [780, 705], [746, 690]];
// Mering Stream + Entwash mouths to the Anduin.
const MERING = [[1000, 686], [1030, 703], [1060, 714], [1082, 720]];
// Ephel Dúath crest, Morannon -> Poros source.
const EPHEL = [[1165, 726], [1178, 690], [1185, 645], [1182, 600], [1180, 540], [1187, 519]];
const POROS = [[1187, 519], [1154, 491], [1121, 479], [1075, 480], [1048, 504]];
const HARNEN = [[1283, 428], [1282, 399], [1272, 388], [1274, 375], [1254, 312], [1230, 308], [1187, 323], [1138, 320]];
// Anduin, Rauros -> Poros mouth (east bank boundary of Ithilien).
const ANDUIN_S = [[1083, 705], [1115, 694], [1126, 680], [1136, 627], [1133, 616], [1116, 609], [1128, 573],
  [1126, 558], [1109, 539], [1078, 525], [1060, 495]];
// Rhovanion / Rhûn line.
const RHUN_W = [[1450, 1250], [1470, 1150], [1480, 1050], [1490, 950], [1460, 860], [1350, 760], [1350, 742]];
const rev = (a) => [...a].reverse();

const REGIONS = [
  { name: "Lindon", kind: "region", aliases: ["Forlindon", "Harlindon"],
    pts: [[100, 1450], [310, 1450], ...L1, [100, 880]] },
  { name: "Eriador", kind: "region", aliases: ["Lone-lands"],
    pts: [[310, 1400], [600, 1400], [800, 1390], ...MM, ...GREYFLOOD.slice(1), [410, 860], ...rev(L1).slice(1)] },
  { name: "Arthedain", kind: "region", parent: "Arnor",
    pts: [...ARNOR_N, ...rev(WEATHER).slice(1, -1), ...rev(ROAD.slice(0, 4)), ...BRANDYWINE.slice(1), ...rev(L1).slice(1, -1)] },
  { name: "Rhudaur", kind: "region", parent: "Arnor",
    pts: [...WEATHER, ...ANGMAR_S.slice(1), [925, 1120], [938, 1094], ...rev(BRUINEN).slice(1), ...rev(HOARWELL.slice(0, 3)).slice(1), ...rev(ROAD.slice(3)).slice(0, -1)] },
  { name: "Cardolan", kind: "region", parent: "Arnor", aliases: ["Minhiriath"],
    pts: [...ROAD, ...HOARWELL.slice(1), ...GREYFLOOD.slice(9), [410, 860], ...rev(BRANDYWINE).slice(0, -1)] },
  { name: "Angmar", kind: "region", parent: "Eriador",
    pts: [...ANGMAR_S, [890, 1260], [880, 1300], [800, 1385], [700, 1360]] },
  { name: "The Shire", kind: "region", parent: "Eriador", aliases: ["Shire", "Buckland"],
    pts: [[452, 995], [450, 1030], [452, 1065], [462, 1085], [485, 1097], [520, 1100], [550, 1100], [578, 1099],
      [559, 1067], [561, 1047], [566, 1046], [566, 1035], [562, 1020], [556, 1012], [553, 1011], [536, 989],
      [520, 985], [480, 990]] },
  { name: "Bree-land", kind: "district", parent: "Eriador", aliases: ["Bree"],
    pts: [[585, 1040], [588, 1055], [600, 1062], [618, 1058], [622, 1045], [610, 1035], [595, 1032]] },
  { name: "Enedwaith", kind: "region",
    pts: [...rev(GREYFLOOD), [812, 832], [805, 818], [802, 775], [792, 764], [740, 761], [724, 751],
      [682, 764], [640, 735], [609, 750], [591, 749], [564, 716], [520, 750]] },
  { name: "Dunland", kind: "district", parent: "Enedwaith",
    pts: [[757, 892], [784, 873], [817, 875], [812, 832], [805, 818], [790, 800], [760, 800], [730, 820], [720, 860], [734, 898], [742, 891]] },
  { name: "Rohan", kind: "kingdom", aliases: ["The Mark", "Riddermark", "Calenardhon"],
    pts: [[805, 818], [830, 805], [870, 795], [915, 795], [930, 830], [932, 862], [947, 873], [966, 876], [977, 865],
      [1009, 858], [1027, 851], [1050, 859], [1063, 850], [1057, 820], [1050, 790], [1065, 755], ...rev(MERING),
      ...WHITE.slice(1), [730, 715], [724, 751], [740, 761], [792, 764], [802, 775]] },
  { name: "Gondor", kind: "kingdom", aliases: ["South-kingdom"],
    pts: [[430, 380], [480, 560], [560, 620], [640, 660], ...rev(WHITE), ...MERING.slice(1), [1100, 728], ...EPHEL,
      ...POROS.slice(1), [1000, 460], [990, 380]] },
  { name: "Ithilien", kind: "region", parent: "Gondor",
    pts: [[1090, 728], ...EPHEL, ...POROS.slice(1), ...rev(ANDUIN_S)] },
  { name: "Anórien", kind: "region", parent: "Gondor", aliases: ["Anorien", "Sunlending"],
    pts: [...MERING, [1083, 705], [1115, 694], [1126, 680], [1130, 650], [1115, 630], [1095, 640], [1060, 655], [1030, 670]] },
  { name: "Lebennin", kind: "region", parent: "Gondor",
    pts: [[1008, 649], [1050, 640], [1095, 622], [1100, 586], [1123, 554], [1109, 539], [1078, 525], [1048, 504],
      [1000, 460], [960, 470], [986, 542], [997, 559], [995, 572], [1010, 616]] },
  { name: "Belfalas", kind: "region", parent: "Gondor", aliases: ["Dor-en-Ernil"],
    pts: [[830, 560], [880, 585], [940, 590], [995, 572], [997, 559], [986, 542], [960, 470], [900, 400], [820, 440], [820, 520]] },
  { name: "Harondor", kind: "region", aliases: ["South Gondor"],
    pts: [...POROS, [1000, 460], [950, 300], ...rev(HARNEN), [1200, 470]] },
  { name: "Harad", kind: "region", aliases: ["Haradwaith", "Near Harad", "Far Harad", "Sunlands"],
    pts: [...rev(HARNEN), [1400, 430], [1600, 420], [1700, 380], [1700, 0], [880, 0], [880, 320]] },
  { name: "Mordor", kind: "region", aliases: ["Black Land"],
    pts: [[1165, 726], [1260, 733], [1350, 742], [1450, 738], [1540, 735], [1540, 640], [1510, 580], [1470, 500],
      [1430, 455], [1300, 450], [1200, 455], [1187, 519], ...rev(EPHEL).slice(1)] },
  { name: "Gorgoroth", kind: "region", parent: "Mordor",
    pts: [[1185, 700], [1260, 715], [1330, 712], [1335, 625], [1280, 605], [1200, 615]] },
  { name: "Nurn", kind: "region", parent: "Mordor", aliases: ["Núrn"],
    pts: [[1195, 600], [1300, 590], [1400, 610], [1500, 620], [1480, 500], [1430, 468], [1205, 470]] },
  { name: "Rhovanion", kind: "region", aliases: ["Wilderland"],
    pts: [...rev(MM.slice(0, 7)), [1000, 1270], [1100, 1265], [1200, 1262], [1300, 1260], ...RHUN_W,
      [1250, 745], [1180, 740], [1165, 726], [1139, 759], [1090, 777], [1089, 795], [1085, 809], [1057, 820],
      [1063, 850], [1050, 859], [1027, 851], [1009, 858], [977, 865], [966, 876], [947, 873], [932, 862],
      [925, 900], [880, 950], [925, 1000]].filter((p, i, a) => i === 0 || p[0] !== a[i - 1][0] || p[1] !== a[i - 1][1]) },
  { name: "Rhûn", kind: "region", aliases: ["Rhun", "the East"],
    pts: [[1450, 1250], [1600, 1330], [2000, 1330], [2000, 720], [1540, 735], [1450, 738], ...rev(RHUN_W).slice(0, -1)] },
];

// ---------- helpers ----------
function ringArea(r) {
  let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] + r[i][0]) * (r[j][1] - r[i][1]);
  return a / 2;
}
function geomArea(mp) {
  let a = 0;
  for (const p of mp) { a += Math.abs(ringArea(p[0])); for (const h of p.slice(1)) a -= Math.abs(ringArea(h)); }
  return a;
}
const MIN_PART = 2e6; // raw m^2; drop clipping slivers under 2 km^2 raw (8 km^2 scaled)
function clean(mp) {
  return mp.filter((p) => Math.abs(ringArea(p[0])) > MIN_PART);
}
function simplifyMP(mp, tolM) {
  const out = [];
  for (const p of mp) {
    const rings = [];
    for (const r of p) {
      const s = simplify({ type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [r] } },
        { tolerance: tolM, highQuality: true });
      const rr = s.geometry.coordinates[0];
      if (rr.length >= 4) rings.push(rr);
    }
    if (rings.length) out.push(rings);
  }
  return out;
}
// Scale, round, drop repeated points, keep rings closed and valid.
function outMP(mp) {
  const res = [];
  for (const p of mp) {
    const rings = [];
    for (const r of p) {
      const rr = [];
      for (const [x, y] of r) {
        const q = [Math.round((x * SCALE) / ROUND) * ROUND, Math.round((y * SCALE) / ROUND) * ROUND];
        const last = rr.at(-1);
        if (!last || last[0] !== q[0] || last[1] !== q[1]) rr.push(q);
      }
      if (rr.length && (rr[0][0] !== rr.at(-1)[0] || rr[0][1] !== rr.at(-1)[1])) rr.push(rr[0]);
      if (rr.length >= 4 && Math.abs(ringArea(rr)) > 0) rings.push(rr);
    }
    if (rings.length && rings[0]) res.push(rings);
  }
  return res;
}
function geom(mp) {
  const o = outMP(mp);
  return o.length === 1 ? { type: "Polygon", coordinates: o[0] } : { type: "MultiPolygon", coordinates: o };
}
const outPt = ([x, y]) => [Math.round((x * SCALE) / ROUND) * ROUND, Math.round((y * SCALE) / ROUND) * ROUND];
const outLine = (c) => {
  const r = [];
  for (const p of c) {
    const q = outPt(p);
    const last = r.at(-1);
    if (!last || last[0] !== q[0] || last[1] !== q[1]) r.push(q);
  }
  return r;
};

// ---------- places ----------
const places = [];
const regionGeoms = {};
for (const R of REGIONS) {
  const clipped = clean(intersection(poly(R.pts), LAND));
  if (!clipped.length) { console.error("empty region", R.name); continue; }
  regionGeoms[R.name] = clipped;
  places.push({ type: "Feature", properties: { name: R.name, kind: R.kind, ...(R.parent && { parent: R.parent }),
    ...(R.aliases && { aliases: R.aliases }), approx: true }, geometry: clipped });
}
// Arnor = its three divisions.
const arnor = clean(union(regionGeoms.Arthedain, regionGeoms.Rhudaur, regionGeoms.Cardolan));
places.push({ type: "Feature", properties: { name: "Arnor", kind: "kingdom", parent: "Eriador",
  aliases: ["North-kingdom"], approx: true }, geometry: arnor });

// Forests straight from ME-GIS (named polygons).
const FOREST = { Mirkwood: ["Mirkwood", "Rhovanion", ["Greenwood the Great", "Taur-e-Ndaedelos"]],
  Fangorn: ["Fangorn", "Rohan", ["Fangorn Forest", "Entwood"]],
  Lothlorien: ["Lothlórien", "Rhovanion", ["Lorien", "Lórien", "Lothlorien", "Golden Wood"]],
  "Old Forest": ["Old Forest", "Eriador", []] };
const forests = load("Forests");
for (const [src, [name, parent, aliases]] of Object.entries(FOREST)) {
  const parts = forests.filter((f) => f.properties.NAME === src).map((f) =>
    f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.coordinates);
  const g = clean(intersection(union(...parts), LAND));
  places.push({ type: "Feature", properties: { name, kind: "forest", parent, aliases }, geometry: simplifyMP(g, 300) });
}

// Mountain ranges (contour-derived).
const mountains = JSON.parse(readFileSync(`${WORK}/mountains.json`, "utf8"));
const MOUNT = { "Misty Mountains": ["Hithaeglir"], "White Mountains": ["Ered Nimrais"], "Blue Mountains": ["Ered Luin"],
  "Grey Mountains": ["Ered Mithrin"], "Ash Mountains": ["Ered Lithui"], "Mountains of Shadow": ["Ephel Dúath", "Ephel Duath"] };
for (const [name, aliases] of Object.entries(MOUNT)) {
  if (!mountains[name]?.length) continue;
  const g = clean(intersection(mountains[name], LAND));
  places.push({ type: "Feature", properties: { name, kind: "mountain", aliases }, geometry: g });
}

// Lakes from ME-GIS.
const lakes = load("Lakes");
const LAKES = { "Sea of Rhûn": ["Sea of Rhun"], "Sea of Núrnen": ["Sea of Nurnen", "Núrnen"], "Lake Evendim": ["Nenuial"],
  "Long Lake": [], "Nen Hithoel": [] };
for (const [name, aliases] of Object.entries(LAKES)) {
  const f = lakes.find((l) => l.properties.NAME === name);
  const g = f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.coordinates;
  places.push({ type: "Feature", properties: { name, kind: "lake", aliases }, geometry: simplifyMP(g, 200) });
}

// Tolfalas: the land polygon under its label.
function inRing(pt, r) {
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, yi] = r[i], [xj, yj] = r[j];
    if (yi > pt[1] !== yj > pt[1] && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
const tol = LAND.find((p) => inRing([943000, 432000], p[0]));
if (tol) places.push({ type: "Feature", properties: { name: "Tolfalas", kind: "island", parent: "Gondor" }, geometry: [tol] });

// finalize place geometry
for (const p of places) p.geometry = geom(p.geometry);

// ---------- land / water / lines ----------
const land = LAND.map((p) => ({ type: "Feature", properties: {}, geometry: geom([p]) }));
const water = [];
for (const f of lakes) {
  const g = f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.coordinates;
  if (geomArea(g) < 20e6) continue; // 20 km^2 raw
  water.push({ type: "Feature", properties: { name: f.properties.NAME ?? undefined, kind: "lake" }, geometry: geom(simplifyMP(g, 200)) });
}
const lines = [];
for (const f of load("Rivers")) {
  const p = f.properties;
  const major = p.TYPE && p.TYPE !== "Stream";
  if (!(major || (p.NAME && p.ORIGIN !== "MERP"))) continue;
  const s = simplify(f, { tolerance: 600, highQuality: false });
  const c = outLine(s.geometry.coordinates);
  if (c.length >= 2) lines.push({ type: "Feature", properties: { kind: "river", ...(p.NAME && { name: p.NAME }) }, geometry: { type: "LineString", coordinates: c } });
}
for (const f of load("Roads")) {
  const p = f.properties;
  if (p.ORIGIN === "MERP" || p.TYPE !== "PRIMARY") continue;
  const s = simplify(f, { tolerance: 600, highQuality: false });
  const c = outLine(s.geometry.coordinates);
  if (c.length >= 2) lines.push({ type: "Feature", properties: { kind: "road", ...(p.NAME && { name: p.NAME }) }, geometry: { type: "LineString", coordinates: c } });
}

// ---------- labels ----------
const pts = {};
for (const l of ["Cities", "Combined_Placenames"])
  for (const f of load(l)) {
    const n = f.properties.NAME ?? f.properties.Name;
    if (!n || f.properties.ORIGIN === "MERP") continue;
    (pts[n] ??= f.geometry.coordinates);
  }
// [display name, source name, kind, rank]
const LABELS = [
  ["Minas Tirith", "Minas Tirith", "city", 1], ["Rivendell", "Rivendell", "town", 1], ["Hobbiton", "Hobbiton", "village", 1],
  ["Edoras", "Edoras", "city", 1], ["Barad-dûr", "Barad-dûr", "landmark", 1], ["Mount Doom", "Mt Doom", "mountain", 1],
  ["Bree", "Bree", "village", 1], ["Isengard", "Isengard", "landmark", 1], ["Moria", "Khazad Dûm", "landmark", 1],
  ["Erebor", "Erebor", "mountain", 1], ["Grey Havens", "Grey Havens", "town", 1],
  ["Helm's Deep", "Helm's Deep", "landmark", 2], ["Osgiliath", "Osgiliath", "city", 2], ["Minas Morgul", "Minas Ithil", "city", 2],
  ["Pelargir", "Pelargir", "city", 2], ["Dol Amroth", "Dol Amroth", "city", 2], ["Lake-town", "Esgaroth", "town", 2],
  ["Dale", "Dale", "town", 2], ["Caras Galadhon", "Caras Galadhon", "city", 2], ["Weathertop", "Weathertop", "landmark", 2],
  ["Fornost", "Fornost Erain", "city", 2], ["Annúminas", "Annúminas", "landmark", 2], ["Tharbad", "Tharbad", "landmark", 2],
  ["Umbar", "Umbar", "city", 2], ["Dol Guldur", "Dol Guldur", "landmark", 2], ["Black Gate", "Morannon Gate", "landmark", 2],
  ["Cirith Ungol", "Cirith Ungol", "landmark", 2], ["Thranduil's Halls", "Halls of the Elven King", "landmark", 2],
  ["Michel Delving", "Michel Delving", "village", 2], ["Carn Dûm", "Carn Dûm", "landmark", 2], ["Gundabad", "Gundabad", "mountain", 2],
  ["Argonath", "Argonath", "landmark", 2], ["Rauros", "Rauros", "landmark", 2], ["Caradhras", "Caradhras", "mountain", 2],
  ["Dead Marshes", "Dead Marshes", "landmark", 2], ["Fords of Isen", "Fords of Isen", "landmark", 3],
  ["Bywater", "Bywater", "village", 3], ["Tuckborough", "Tuckborough", "village", 3], ["Frogmorton", "Frogmorton", "village", 3],
  ["Bucklebury", "Bucklebury", "village", 3], ["Hardbottle", "Hardbottle", "village", 4], ["Waymeet", "Waymeet", "village", 4],
  ["Archet", "Archet", "village", 3], ["Staddle", "Staddle", "village", 4], ["Combe", "Combe", "village", 4],
  ["Mithlond", "Mithlond", "town", 3], ["Harlond", "Harlond", "town", 4], ["Forlond", "Forlond", "town", 4],
  ["Lond Daer", "Lond Daer", "landmark", 3], ["Ost-in-Edhil", "Ost-in-Edhil", "landmark", 3], ["Linhir", "Linhir", "town", 3],
  ["Ethring", "Ethring", "town", 4], ["Calembel", "Calembel", "town", 4], ["Edhellond", "Edhellond", "landmark", 3],
  ["Erech", "Erech", "landmark", 3], ["Henneth Annûn", "Henneth Arnen", "landmark", 3], ["Cair Andros", "Cair Andros", "landmark", 3],
  ["Gladden Fields", "Gladden Fields", "landmark", 3], ["Carrock", "Carrock", "landmark", 3], ["Rhosgobel", "Rhosgobel", "landmark", 3],
  ["Durthang", "Durthang", "landmark", 3], ["Dimrill Dale", "Dimrill Dale", "landmark", 3], ["Cerin Amroth", "Cerin Amroth", "landmark", 4],
  ["High Pass", "High Pass", "mountain", 3], ["Methedras", "Methedras", "mountain", 3], ["Celebdil", "Celebdil", "mountain", 4],
  ["Amon Dîn", "Amon Dîn", "landmark", 4], ["Halifirien", "Halifirien", "landmark", 4], ["Emyn Muil", "Emyn Muil", "landmark", 3],
  ["Barrow-downs", "Barrow Downs", "landmark", 3], ["Weather Hills", "Weather Hills", "mountain", 3], ["North Downs", "North Downs", "landmark", 4],
  ["Tower Hills", "Emyn Beriad", "landmark", 4], ["Ettenmoors", "Ettenmoors", "landmark", 4], ["Midgewater Marshes", "Midgewater Marshes", "landmark", 4],
  ["Dagorlad", "Dagorlad", "landmark", 3], ["Udûn", "Udûn", "landmark", 4], ["Nindalf", "Nindalf", "landmark", 4],
  ["Derndingle", "Derndingle", "landmark", 4], ["Wellinghall", "Wellinghall", "landmark", 4], ["Gram", "Gram", "mountain", 4],
  ["Haudh-in-Gwanûr", "Haudh-in-Gwanûr", "landmark", 4], ["Buhr Fram", "Buhr Fram", "landmark", 4], ["Withered Heath", "Withered Heath", "landmark", 3],
  ["Iron Hills", "Iron Hills", "mountain", 3], ["Dorwinion", "Dorwinion", "region", 3],
  // regions
  ["The Shire", "Shire", "region", 1], ["Eriador", "Eriador", "region", 1], ["Rohan", "Rohan", "region", 1], ["Gondor", [1010, 610], "region", 1],
  ["Mordor", "Mordor", "region", 1], ["Rhovanion", "Rhovanion", "region", 1], ["Rhûn", "Rhun", "region", 1], ["Harad", "Haradwaith", "region", 1],
  ["Lindon", "Forlindon", "region", 2], ["Enedwaith", "Enedwaith", "region", 2], ["Dunland", "Dunland", "region", 2], ["Angmar", "Angmar", "region", 2],
  ["Arthedain", "Arthedain", "region", 3], ["Cardolan", "Cardolan", "region", 3], ["Rhudaur", "Rhudaur", "region", 3], ["Eregion", "Eregion", "region", 3],
  ["Minhiriath", "Minhiriath", "region", 3], ["Belfalas", "Belfalas", "region", 3], ["Lebennin", "Lebenin", "region", 3], ["Lamedon", "Lamedon", "region", 4],
  ["Anfalas", "Anfalas", "region", 3], ["Harondor", "Harondor", "region", 3], ["Gorgoroth", "Gorgoroth", "region", 3], ["Nurn", "Nurn", "region", 3],
  ["Mirkwood", "Mirkwood", "region", 2], ["Fangorn", "Fangorn", "region", 2], ["Lothlórien", "Lórien", "region", 2], ["Old Forest", "Old Forest", "region", 3],
  ["Misty Mountains", "Misty Mountains", "mountain", 1], ["White Mountains", "Ered Nimrais", "mountain", 2], ["Blue Mountains", "Ered Luin", "mountain", 2],
  ["Grey Mountains", "Ered Mithrin", "mountain", 2], ["Ash Mountains", "Ered Lithui", "mountain", 3], ["Mountains of Shadow", "Ephel Duath", "mountain", 2],
  // water
  ["Belegaer", "Belegaer", "water", 1], ["Bay of Belfalas", "Bay of Balfalas", "water", 2], ["Gulf of Lhûn", "Gulf of Lhun", "water", 2],
  ["Sea of Rhûn", "Sea of Rhun", "water", 2], ["Sea of Núrnen", "Sea of Nurn", "water", 3], ["Ethir Anduin", "Ethir Anduin", "water", 3],
  ["Nen Hithoel", "Nen Hithoel", "water", 3], ["Long Lake", "Long Lake", "water", 3], ["Lake Evendim", "Nenuial", "water", 3],
  ["Mirrormere", "Mirrormere", "water", 4], ["Anduin", "R. Anduin", "water", 2], ["Brandywine", "R. Baranduin", "water", 3],
  ["Greyflood", "R. Gwathló", "water", 3], ["Isen", [700, 758], "water", 3],
];
const labels = [];
for (const [name, src, kind, rank] of LABELS) {
  let c = Array.isArray(src) ? km([src])[0] : pts[src];
  if (!c) {
    // river label points are only in the full placename layer (some MERP-tagged)
    const f = load("Combined_Placenames").find((g) => g.properties.NAME === src);
    c = f?.geometry.coordinates;
  }
  if (!c) { console.error("label missing source point:", src); continue; }
  labels.push({ type: "Feature", properties: { name, kind, rank }, geometry: { type: "Point", coordinates: outPt(c) } });
}

// ---------- assemble ----------
const checksPath = `${WORK}/checks.json`;
let checks = [];
try { checks = JSON.parse(readFileSync(checksPath, "utf8")); } catch {}
const world = {
  id: "middle-earth",
  name: "Middle-earth",
  franchise: "The Lord of the Rings",
  franchiseShort: "LOTR",
  scale: {
    basis: "Coastline, lakes, rivers, forests and contours from the ME-GIS shapefiles (planar meters in a 2,000 km frame), multiplied by 2.0 so the map matches Tolkien's published distances: the Prologue's 40-league Shire, the Anduin's ~1,388 mi (Fonstad), and Letter 294's Minas Tirith 600 mi south of Hobbiton each imply a factor of 1.9-2.3 against the raw data. Region boundaries are hand-drawn along ME-GIS rivers and mountain crests (approx); mountain ranges are the 5,000 ft contour.",
    confidence: "medium",
  },
  checks,
  sources: [
    { label: "ME-GIS (ME-DEM project GIS layers by monks, SeerBlue, Redrobes; maintained by jvangeld)", href: "https://github.com/jvangeld/ME-GIS", license: "No license declared; README: \"If you want to use the data, just ask.\" Permission not yet requested." },
    { label: "J.R.R. Tolkien, The Lord of the Rings, Prologue (Shire dimensions)", href: "https://en.wikipedia.org/wiki/Shire_(Middle-earth)" },
    { label: "J.R.R. Tolkien, Letter 294 (Hobbiton to Minas Tirith distance)", href: "https://en.wikipedia.org/wiki/Middle-earth" },
    { label: "Karen Wynn Fonstad, The Atlas of Middle-earth (Anduin length)", href: "https://tolkiengateway.net/wiki/Anduin" },
  ],
  land,
  water,
  lines,
  places,
  labels,
};
writeFileSync(OUT, JSON.stringify(world));
console.log("wrote", OUT, "places", places.length, "labels", labels.length, "lines", lines.length, "water", water.length);
