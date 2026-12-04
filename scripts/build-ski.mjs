#!/usr/bin/env node
/**
 * Build the static ski-resort dataset from OpenSkiMap's bulk GeoJSON exports.
 *
 * Usage
 *   node scripts/build-ski.mjs [--download] [--src DIR] [--out DIR] [--budget-mb N]
 *                              [--only "name or id,..."] [--match-report]
 *
 *   --download      Fetch ski_areas/runs/lifts.geojson from tiles.openskimap.org into --src first.
 *   --src DIR       Where the exports live. Default .context/ski-src (gitignored scratch).
 *   --out DIR       Output root. Default public/data/ski. Writes index.json and r/<id>.json,
 *                   and deletes stale r/*.json from earlier builds (full builds only).
 *   --budget-mb N   Total output size cap in MB (default 60). If the full build is larger,
 *                   resorts that are neither on a pass nor in the US are dropped, smallest
 *                   run network first, until it fits.
 *   --only LIST     Debug: build only areas whose id prefix or name matches. Writes to --out
 *                   without touching other files and without writing index.json.
 *   --match-report  Print how each pass destination in data/ski/passes.json resolved to
 *                   OpenSkiMap areas, then exit. Use this when updating passes.json.
 *
 * Inputs
 *   <src>/ski_areas.geojson, <src>/runs.geojson, <src>/lifts.geojson
 *     Newline-delimited FeatureCollections (one feature per line), streamed line by line.
 *     The runs file is ~850 MB, so it is never loaded whole. Downloads are treated as data only.
 *   data/ski/passes.json
 *     Hand-checked Ikon / Epic destination lists with OpenSkiMap area ids.
 *
 * Output schema: see data/ski/README.md.
 *
 * Data: (c) OpenStreetMap contributors, OpenSkiMap. ODbL 1.0.
 */
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { area as turfArea } from '@turf/turf';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ---------------------------------------------------------------- options
const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const opt = (name, def) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : def;
};
const SRC = path.resolve(ROOT, opt('--src', '.context/ski-src'));
const OUT = path.resolve(ROOT, opt('--out', 'public/data/ski'));
const BUDGET = Number(opt('--budget-mb', '60')) * 1e6;
const ONLY = opt('--only', '')
  .split(',')
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);
const PASSES_FILE = path.join(ROOT, 'data/ski/passes.json');
const BASE_URL = 'https://tiles.openskimap.org/geojson/';
const FILES = ['ski_areas.geojson', 'runs.geojson', 'lifts.geojson'];

// Geometry tuning (meters).
const RUN_TOL = 4; // Douglas-Peucker tolerance for runs and lifts
const MAX_RESORT_BYTES = 250_000; // re-simplify harder above this
const BUF = 40; // footprint buffer around runs and lifts
const CLOSE = 250; // closing radius: gaps narrower than ~2x this get filled
const OSM_CONTAIN_MIN = 0.98; // OSM outline is used as-is when it holds this share of vertices
const OSM_MAX_RATIO = 6; // ...and is not more than this many times the derived footprint

// ---------------------------------------------------------------- small helpers
const r5 = (v) => Math.round(v * 1e5) / 1e5;
const r4 = (v) => Math.round(v * 1e4) / 1e4;
const r2 = (v) => Math.round(v * 100) / 100;
const R_EARTH = 6371008.8;
const toRad = Math.PI / 180;

function haversine(a, b) {
  const dLat = (b[1] - a[1]) * toRad;
  const dLon = (b[0] - a[0]) * toRad;
  const s =
    Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * toRad) * Math.cos(b[1] * toRad) * Math.sin(dLon / 2) ** 2;
  return 2 * R_EARTH * Math.asin(Math.min(1, Math.sqrt(s)));
}

function lineLength(coords) {
  let m = 0;
  for (let i = 1; i < coords.length; i++) m += haversine(coords[i - 1], coords[i]);
  return m;
}

// Douglas-Peucker on lon/lat with a local equirectangular metric. Returns rounded 2D coords.
function simplify(coords, tolM) {
  const n = coords.length;
  if (n < 2) return [];
  const lat0 = coords[0][1] * toRad;
  const kx = Math.cos(lat0) * 111320;
  const ky = 110540;
  const xs = new Float64Array(n);
  const ys = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    xs[i] = coords[i][0] * kx;
    ys[i] = coords[i][1] * ky;
  }
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  const tol2 = tolM * tolM;
  while (stack.length) {
    const [s, e] = stack.pop();
    const dx = xs[e] - xs[s];
    const dy = ys[e] - ys[s];
    const len2 = dx * dx + dy * dy;
    let best = -1;
    let bestD = tol2;
    for (let i = s + 1; i < e; i++) {
      let px = xs[i] - xs[s];
      let py = ys[i] - ys[s];
      let d2;
      if (len2 === 0) d2 = px * px + py * py;
      else {
        const t = Math.max(0, Math.min(1, (px * dx + py * dy) / len2));
        px -= t * dx;
        py -= t * dy;
        d2 = px * px + py * py;
      }
      if (d2 > bestD) {
        bestD = d2;
        best = i;
      }
    }
    if (best >= 0) {
      keep[best] = 1;
      stack.push([s, best], [best, e]);
    }
  }
  const out = [];
  for (let i = 0; i < n; i++) {
    if (!keep[i]) continue;
    const p = [r5(coords[i][0]), r5(coords[i][1])];
    const last = out[out.length - 1];
    if (!last || last[0] !== p[0] || last[1] !== p[1]) out.push(p);
  }
  return out;
}

function simplifyRing(ring, tolM) {
  const s = simplify(ring, tolM);
  if (s.length && (s[0][0] !== s[s.length - 1][0] || s[0][1] !== s[s.length - 1][1])) s.push(s[0]);
  return s.length >= 4 ? s : null;
}

// Ray-casting point in polygon (rings in lon/lat; first ring outer, rest holes).
function inRing(pt, ring) {
  let inside = false;
  const [x, y] = pt;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function polygonsOf(geom) {
  if (!geom) return [];
  if (geom.type === 'Polygon') return [geom.coordinates];
  if (geom.type === 'MultiPolygon') return geom.coordinates;
  return [];
}

function makeContainsTest(geom) {
  const polys = polygonsOf(geom).map((rings) => {
    let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
    for (const [x, y] of rings[0]) {
      if (x < w) w = x;
      if (x > e) e = x;
      if (y < s) s = y;
      if (y > n) n = y;
    }
    return { rings, bb: [w, s, e, n] };
  });
  return (pt) => {
    for (const { rings, bb } of polys) {
      if (pt[0] < bb[0] || pt[0] > bb[2] || pt[1] < bb[1] || pt[1] > bb[3]) continue;
      if (!inRing(pt, rings[0])) continue;
      let inHole = false;
      for (let k = 1; k < rings.length; k++) if (inRing(pt, rings[k])) inHole = true;
      if (!inHole) return true;
    }
    return false;
  };
}

async function* features(file) {
  const rl = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
  for await (let line of rl) {
    if (line.length < 10) continue;
    if (line.startsWith('{"type": "FeatureCollection"')) continue;
    if (line.startsWith(',')) line = line.slice(1);
    if (line.endsWith(',')) line = line.slice(0, -1);
    if (!line.startsWith('{')) continue;
    yield line;
  }
}

async function download() {
  fs.mkdirSync(SRC, { recursive: true });
  for (const f of FILES) {
    const url = BASE_URL + f;
    console.log('downloading', url);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(path.join(SRC, f)));
  }
}

// ---------------------------------------------------------------- names
const STOP = new Set([
  'ski', 'resort', 'area', 'mountain', 'mountains', 'the', 'mt', 'mount', 'skigebiet', 'station',
  'de', 'du', 'la', 'le', 'les', 'di', 'del', 'and', 'snow', 'resorts', 'ski-area', 'skiing', 'bowl',
  'domaine', 'skiable', 'peak', 'valley', 'basin', 'center', 'centre', 'skiarena', 'arena',
]);
const norm = (s) =>
  String(s || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
const tokens = (s) => norm(s).split(' ').filter((t) => t && !STOP.has(t));

function nameScore(a, b) {
  const na = norm(a).replace(/ /g, '');
  const nb = norm(b).replace(/ /g, '');
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const ta = tokens(a);
  const tb = tokens(b);
  if (!ta.length || !tb.length) return 0;
  const sa = new Set(ta);
  const sb = new Set(tb);
  let inter = 0;
  for (const t of sa) if (sb.has(t)) inter++;
  // Containment of the shorter token set reads as a strong match ("Vail" vs "Vail Mountain").
  const contain = inter / Math.min(sa.size, sb.size);
  const jacc = inter / (sa.size + sb.size - inter);
  let s = Math.max(jacc, contain * 0.85);
  const ja = ta.join('');
  const jb = tb.join('');
  if (s < 0.6 && ja.length >= 5 && jb.length >= 5 && (ja.includes(jb) || jb.includes(ja))) s = 0.7;
  return s;
}

// OpenSkiMap joins name variants with ", " (e.g. "ニセコユナイテッド, Niseko United" or
// "Val Gardena, Gröden, Gherdëina"). Show the first Latin-script variant and keep the rest
// as search aliases.
const NON_LATIN = /[Ͱ-ϿЀ-ӿ֐-ۿ฀-๿぀-ヿ㐀-鿿가-힯]/;
function cleanName(raw) {
  if (!raw) return { name: null, alt: [] };
  const parts = raw.split(/,\s+/).map((s) => s.trim()).filter(Boolean);
  if (parts.length < 2) return { name: raw.trim(), alt: [] };
  const name = parts.find((p) => !NON_LATIN.test(p) && /[A-Za-z]/.test(p)) || parts[0];
  return { name, alt: parts.filter((p) => p !== name) };
}

// ---------------------------------------------------------------- 1. ski areas
function regionLine(place) {
  const en = place?.localized?.en;
  if (!en) return '';
  return [en.region, en.country].filter(Boolean).join(', ');
}

async function loadAreas() {
  const areas = new Map();
  for await (const line of features(path.join(SRC, 'ski_areas.geojson'))) {
    const f = JSON.parse(line);
    const p = f.properties;
    const place = p.places?.[0];
    const center = p.viewportHint?.center || centerOf(f.geometry);
    areas.set(p.id, {
      id: p.id,
      name: p.name || null,
      status: p.status,
      activities: p.activities || [],
      convention: p.runConvention || 'europe',
      region: regionLine(place),
      cc: (place?.iso3166_1Alpha2 || '').toLowerCase(),
      center,
      geometry: f.geometry,
      dhRunsStat: p.statistics?.runs?.byActivity?.downhill ? 1 : 0,
      runs: [],
      polys: [],
      lifts: [],
    });
  }
  return areas;
}

function centerOf(geom) {
  if (!geom) return null;
  if (geom.type === 'Point') return geom.coordinates;
  const ring = polygonsOf(geom)[0]?.[0];
  if (!ring) return null;
  let x = 0, y = 0;
  for (const c of ring) {
    x += c[0];
    y += c[1];
  }
  return [x / ring.length, y / ring.length];
}

// Run grades corrected from the resort's own ratings (data/ski/grades.json):
// area id -> run name -> difficulty.
const GRADES_FILE = path.join(ROOT, 'data/ski/grades.json');
const GRADE_FIXES = new Map(
  Object.entries(fs.existsSync(GRADES_FILE) ? JSON.parse(fs.readFileSync(GRADES_FILE, 'utf8')).areas : {})
    .map(([id, a]) => [id, a.runs]),
);

// ---------------------------------------------------------------- 2. passes
function loadPasses() {
  if (!fs.existsSync(PASSES_FILE)) return { destinations: [] };
  return JSON.parse(fs.readFileSync(PASSES_FILE, 'utf8'));
}

function matchPasses(passes, areas) {
  const byArea = new Map(); // areaId -> { passes:Set, alias:Set, rename }
  const report = [];
  const pool = [...areas.values()].filter(
    (a) => a.name && a.center && a.status !== 'abandoned' && a.status !== 'never_opened' && a.status !== 'proposed',
  );
  const near = (lat, lon, km) => {
    const out = [];
    for (const a of pool) {
      const d = haversine([lon, lat], a.center) / 1000;
      if (d <= km) out.push({ a, d });
    }
    return out;
  };
  const tag = (areaId, d, member) => {
    const e = byArea.get(areaId) || { passes: new Set(), alias: new Set(), rename: null };
    e.passes.add(d.pass);
    e.alias.add(d.name);
    if (member) e.alias.add(member);
    for (const [k, v] of Object.entries(d.rename || {})) if (areaId.startsWith(k)) e.rename = v;
    byArea.set(areaId, e);
  };
  for (const d of passes.destinations || []) {
    const rec = { pass: d.pass, name: d.name, matched: [], missing: [] };
    if (Array.isArray(d.osm) && d.osm.length) {
      for (const id of d.osm) {
        const full = [...areas.keys()].find((k) => k.startsWith(id));
        if (full) {
          tag(full, d, null);
          rec.matched.push({ id: full, name: areas.get(full).name, how: 'osm id' });
        } else rec.missing.push(`osm id ${id} not in data`);
      }
      if (rec.matched.length) {
        report.push(rec);
        continue;
      }
    }
    if (d.unmatched) {
      rec.missing.push(`no OpenSkiMap area: ${d.unmatched}`);
      report.push(rec);
      continue;
    }
    const targets = d.members?.length ? d.members : [d.name];
    const cands = near(d.lat, d.lon, 40);
    for (const t of targets) {
      let best = null;
      for (const { a, d: km } of cands) {
        const s = nameScore(t, a.name) - km / 400;
        if (s >= 0.5 && (!best || s > best.s)) best = { a, s, km };
      }
      if (best) {
        tag(best.a.id, d, d.members?.length ? t : null);
        rec.matched.push({ id: best.a.id, name: best.a.name, how: `name ${best.s.toFixed(2)} @${best.km.toFixed(1)}km`, target: t });
      } else {
        const nearest = cands.sort((x, y) => x.d - y.d).slice(0, 4).map((c) => `${c.a.name} [${c.a.id.slice(0, 10)}] ${c.d.toFixed(1)}km`);
        rec.missing.push(`${t}: nearest ${nearest.join(' | ') || 'none'}`);
      }
    }
    report.push(rec);
  }
  return { byArea, report };
}

// ---------------------------------------------------------------- 3. lifts and runs
function wanted(a) {
  if (a.status !== 'operating' && a.status !== null) return false;
  return a.activities.includes('downhill') || a.dhRunsStat;
}

async function loadLifts(areas, keep) {
  let n = 0;
  for await (const line of features(path.join(SRC, 'lifts.geojson'))) {
    const f = JSON.parse(line);
    const p = f.properties;
    if (p.status !== 'operating') continue;
    const ids = (p.skiAreas || []).map((s) => s.properties.id).filter((id) => keep.has(id));
    if (!ids.length || f.geometry?.type !== 'LineString') continue;
    const c = f.geometry.coordinates;
    let zmax = -Infinity, zmin = Infinity;
    for (const q of c) if (q[2] != null) {
      if (q[2] > zmax) zmax = q[2];
      if (q[2] < zmin) zmin = q[2];
    }
    const lift = {
      t: p.liftType || 'unknown',
      n: cleanName(p.name).name,
      m: lineLength(c),
      zmax: Number.isFinite(zmax) ? zmax : null,
      zmin: Number.isFinite(zmin) ? zmin : null,
      raw: c,
    };
    for (const id of ids) areas.get(id).lifts.push(lift);
    n++;
  }
  return n;
}

function steepestOf(profile, lengthM) {
  // Steepest 100 m stretch from the DEM-sampled elevation profile (~25 m spacing).
  const h = profile?.heights;
  const res = profile?.resolution;
  if (!h || !res || h.length < 3 || lengthM < 150) return null;
  const w = Math.max(1, Math.round(100 / res));
  if (h.length <= w) return null;
  let best = 0;
  for (let i = 0; i + w < h.length; i++) {
    const g = Math.abs(h[i] - h[i + w]) / (w * res);
    if (g > best) best = g;
  }
  return best * 100;
}

async function loadRuns(areas, keep) {
  let n = 0;
  for await (const line of features(path.join(SRC, 'runs.geojson'))) {
    if (!line.includes('"downhill"')) continue;
    const f = JSON.parse(line);
    const p = f.properties;
    if (!(p.uses || []).includes('downhill')) continue;
    const ids = (p.skiAreas || []).map((s) => s.properties.id).filter((id) => keep.has(id));
    if (!ids.length) continue;
    const g = f.geometry;
    if (g.type === 'Polygon' || g.type === 'MultiPolygon') {
      // Area-type pistes: not drawn as runs, but they shape the derived footprint.
      for (const rings of polygonsOf(g)) for (const id of ids) areas.get(id).polys.push(rings[0]);
      continue;
    }
    const lines = g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [];
    for (const c of lines) {
      if (c.length < 2) continue;
      let zmax = -Infinity, zmin = Infinity;
      for (const q of c) if (q[2] != null) {
        if (q[2] > zmax) zmax = q[2];
        if (q[2] < zmin) zmin = q[2];
      }
      if (!Number.isFinite(zmax) && p.elevationProfile?.heights?.length) {
        zmax = Math.max(...p.elevationProfile.heights);
        zmin = Math.min(...p.elevationProfile.heights);
      }
      const m = lineLength(c);
      const run = {
        d: p.difficulty || 'unknown',
        n: cleanName(p.name).name,
        ref: p.ref || null,
        g: p.gladed === true ? 1 : 0,
        m,
        zmax: Number.isFinite(zmax) ? zmax : null,
        zmin: Number.isFinite(zmin) ? zmin : null,
        steep: lines.length === 1 ? steepestOf(p.elevationProfile, m) : null,
        a: c[0],
        b: c[c.length - 1],
        raw: c,
      };
      for (const id of ids) {
        const fixed = run.n && GRADE_FIXES.get(id)?.[run.n];
        areas.get(id).runs.push(fixed ? { ...run, d: fixed } : run);
      }
    }
    n++;
  }
  return n;
}

// ---------------------------------------------------------------- 4. stats
function runStats(runs) {
  // Counting: OSM splits one piste into several ways, so segments that share a name (or, when
  // unnamed, a piste number "ref") and a difficulty count as one run. Segments with neither
  // count one each. Longest run: total length of connected same-named segments (ends within 30 m).
  const groups = new Map();
  const byDifficulty = {};
  let km = 0;
  let count = 0;
  for (const r of runs) {
    byDifficulty[r.d] ??= { count: 0, km: 0 };
    byDifficulty[r.d].km += r.m / 1000;
    km += r.m / 1000;
    const id = r.n || r.ref;
    if (!id) {
      byDifficulty[r.d].count++;
      count++;
      continue;
    }
    const k = `${r.d}\u0000${r.n ? 'n' : 'r'}\u0000${id.toLowerCase()}`;
    if (!groups.has(k)) {
      groups.set(k, []);
      byDifficulty[r.d].count++;
      count++;
    }
    groups.get(k).push(r);
  }
  const comps = [];
  for (const segs of groups.values()) {
    if (!segs[0].n) continue;
    const parent = segs.map((_, i) => i);
    const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
    for (let i = 0; i < segs.length; i++)
      for (let j = i + 1; j < segs.length; j++) {
        const A = segs[i];
        const B = segs[j];
        const close =
          haversine(A.a, B.a) < 30 || haversine(A.a, B.b) < 30 || haversine(A.b, B.a) < 30 || haversine(A.b, B.b) < 30;
        if (close) parent[find(i)] = find(j);
      }
    const sums = new Map();
    for (let i = 0; i < segs.length; i++) {
      const r = find(i);
      sums.set(r, (sums.get(r) || 0) + segs[i].m);
    }
    for (const m of sums.values()) comps.push({ n: segs[0].n, d: segs[0].d, m });
  }
  for (const v of Object.values(byDifficulty)) v.km = r2(v.km);
  let longest = null;
  for (const c of comps) if (!longest || c.m > longest.m) longest = c;
  return {
    count,
    km: r2(km),
    longest: longest ? { name: longest.n, km: r2(longest.m / 1000), difficulty: longest.d } : null,
    byDifficulty,
  };
}

function liftStats(lifts) {
  const byType = {};
  let km = 0;
  let longest = null;
  for (const l of lifts) {
    byType[l.t] = (byType[l.t] || 0) + 1;
    km += l.m / 1000;
    if (!longest || l.m > longest.m) longest = l;
  }
  return {
    count: lifts.length,
    km: r2(km),
    byType,
    longest: longest ? { name: longest.n, km: r2(longest.m / 1000), type: longest.t } : null,
  };
}

function steepest(runs) {
  // Named runs only, and capped at 120 % (50 deg): anything above that over 100 m is a DEM artifact.
  let best = null;
  for (const r of runs) {
    if (!r.n || r.steep == null || r.steep > 120) continue;
    if (!best || r.steep > best.steep) best = r;
  }
  return best ? { name: best.n, gradientPct: Math.round(best.steep), difficulty: best.d } : null;
}

// ---------------------------------------------------------------- 5. footprint raster
// Felzenszwalb-Huttenlocher 1D squared distance transform.
function edt1d(f, n, d, v, z) {
  let k = 0;
  v[0] = 0;
  z[0] = -Infinity;
  z[1] = Infinity;
  for (let q = 1; q < n; q++) {
    let s;
    for (;;) {
      const p = v[k];
      s = (f[q] + q * q - (f[p] + p * p)) / (2 * q - 2 * p);
      if (s <= z[k] && k > 0) k--;
      else break;
    }
    if (s <= z[k]) {
      // k === 0 and parabola dominates: replace.
      v[0] = q;
      z[0] = -Infinity;
      z[1] = Infinity;
      continue;
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = Infinity;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    const p = v[k];
    d[q] = (q - p) * (q - p) + f[p];
  }
}

// Squared distance (in cells) from every cell to the nearest seed cell.
function edt(seed, W, H) {
  const INF = 1e20;
  const out = new Float64Array(W * H);
  for (let i = 0; i < W * H; i++) out[i] = seed[i] ? 0 : INF;
  const N = Math.max(W, H);
  const f = new Float64Array(N);
  const d = new Float64Array(N);
  const v = new Int32Array(N);
  const z = new Float64Array(N + 1);
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < H; y++) f[y] = out[y * W + x];
    edt1d(f, H, d, v, z);
    for (let y = 0; y < H; y++) out[y * W + x] = d[y];
  }
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) f[x] = out[y * W + x];
    edt1d(f, W, d, v, z);
    for (let x = 0; x < W; x++) out[y * W + x] = d[x];
  }
  return out;
}

function footprint(lines, osmGeom) {
  // lines: arrays of lon/lat coords. Returns a MultiPolygon coordinate array (outer rings only).
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const c of lines)
    for (const q of c) {
      if (q[0] < w) w = q[0];
      if (q[0] > e) e = q[0];
      if (q[1] < s) s = q[1];
      if (q[1] > n) n = q[1];
    }
  for (const rings of polygonsOf(osmGeom))
    for (const q of rings[0]) {
      if (q[0] < w) w = q[0];
      if (q[0] > e) e = q[0];
      if (q[1] < s) s = q[1];
      if (q[1] > n) n = q[1];
    }
  const lat0 = ((s + n) / 2) * toRad;
  const kx = Math.cos(lat0) * 111320;
  const ky = 110540;
  const spanX = (e - w) * kx;
  const spanY = (n - s) * ky;
  const cs = Math.max(15, Math.ceil(Math.sqrt(((spanX + 1200) * (spanY + 1200)) / 3e6)));
  const buf = Math.max(BUF, cs * 1.5);
  const dil = CLOSE + buf;
  const margin = Math.ceil(dil / cs) + 4;
  const W = Math.ceil(spanX / cs) + 2 * margin + 1;
  const H = Math.ceil(spanY / cs) + 2 * margin + 1;
  const x0 = w * kx - margin * cs; // cell (0,0) center
  const y1 = n * ky + margin * cs; // rows go north to south
  const toCell = (q) => [(q[0] * kx - x0) / cs, (y1 - q[1] * ky) / cs];

  const seed = new Uint8Array(W * H);
  const mark = (cx, cy) => {
    const ix = Math.round(cx);
    const iy = Math.round(cy);
    if (ix >= 0 && iy >= 0 && ix < W && iy < H) seed[iy * W + ix] = 1;
  };
  for (const c of lines) {
    for (let i = 0; i < c.length; i++) {
      const [ax, ay] = toCell(c[i]);
      mark(ax, ay);
      if (i === 0) continue;
      const [bx, by] = toCell(c[i - 1]);
      const steps = Math.ceil(Math.hypot(ax - bx, ay - by) * 2);
      for (let k = 1; k < steps; k++) mark(bx + ((ax - bx) * k) / steps, by + ((ay - by) * k) / steps);
    }
  }
  // Closing: dilate by (CLOSE + buf), erode by CLOSE.
  const d1 = edt(seed, W, H);
  const dil2 = (dil / cs) ** 2;
  const outside = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) outside[i] = d1[i] > dil2 ? 1 : 0;
  const d2 = edt(outside, W, H);
  const ero2 = (CLOSE / cs) ** 2;
  const mask = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) mask[i] = d2[i] > ero2 ? 1 : 0;

  // Union with the OSM outline when one exists.
  for (const rings of polygonsOf(osmGeom)) {
    const ring = rings[0].map(toCell);
    for (let y = 0; y < H; y++) {
      const xs = [];
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i];
        const [xj, yj] = ring[j];
        if (yi > y !== yj > y) xs.push(xi + ((y - yi) * (xj - xi)) / (yj - yi));
      }
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const a = Math.max(0, Math.ceil(xs[k]));
        const b = Math.min(W - 1, Math.floor(xs[k + 1]));
        for (let x = a; x <= b; x++) mask[y * W + x] = 1;
      }
    }
  }

  // Fill holes: flood the outside from the border; whatever outside cell is unreached is a hole.
  const reach = new Uint8Array(W * H);
  const stack = [];
  const push = (i) => {
    if (!reach[i] && !mask[i]) {
      reach[i] = 1;
      stack.push(i);
    }
  };
  for (let x = 0; x < W; x++) {
    push(x);
    push((H - 1) * W + x);
  }
  for (let y = 0; y < H; y++) {
    push(y * W);
    push(y * W + W - 1);
  }
  while (stack.length) {
    const i = stack.pop();
    const x = i % W;
    if (x > 0) push(i - 1);
    if (x < W - 1) push(i + 1);
    if (i >= W) push(i - W);
    if (i < W * (H - 1)) push(i + W);
  }
  // Smooth the binary mask (two 3x3 box passes) so the 0.5 contour is not a staircase.
  let field = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) field[i] = reach[i] ? 0 : 1;
  for (let pass = 0; pass < 2; pass++) {
    const next = new Float32Array(W * H);
    for (let y = 1; y < H - 1; y++)
      for (let x = 1; x < W - 1; x++) {
        let sum = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) sum += field[(y + dy) * W + x + dx];
        next[y * W + x] = sum / 9;
      }
    field = next;
  }
  const rings = marchingSquares(field, W, H, 0.5);
  const geo = rings
    .map((r) => r.map(([cx, cy]) => [(x0 + cx * cs) / kx, (y1 - cy * cs) / ky]))
    .map((r) => ({ r, a: signedArea(r) }));
  // Keep outer rings that are not inside another ring; drop specks.
  const minArea = (cs * cs * 6) / (kx * ky);
  const outers = [];
  for (const g of geo) {
    if (Math.abs(g.a) < minArea) continue;
    const inside = geo.some((o) => o !== g && Math.abs(o.a) > Math.abs(g.a) && inRing(g.r[0], o.r));
    if (inside) continue;
    let ring = g.a < 0 ? g.r.slice().reverse() : g.r; // CCW outer rings (RFC 7946)
    ring = simplifyRing(ring, Math.max(6, cs * 0.4));
    if (ring) outers.push([ring]);
  }
  return outers;
}

function signedArea(ring) {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += (ring[j][0] - ring[i][0]) * (ring[j][1] + ring[i][1]);
  return a / 2; // >0 for CCW in x-right / y-up
}

// Marching squares on a W x H grid (x = column, y = row). Returns closed rings in grid coords.
function marchingSquares(F, W, H, t) {
  const segs = [];
  const pts = new Map();
  const point = (key, x, y) => {
    if (!pts.has(key)) pts.set(key, [x, y]);
    return key;
  };
  const hKey = (y, x) => (y * W + x) * 2; // edge (x,y)-(x+1,y)
  const vKey = (y, x) => (y * W + x) * 2 + 1; // edge (x,y)-(x,y+1)
  for (let y = 0; y < H - 1; y++) {
    for (let x = 0; x < W - 1; x++) {
      const tl = F[y * W + x];
      const tr = F[y * W + x + 1];
      const br = F[(y + 1) * W + x + 1];
      const bl = F[(y + 1) * W + x];
      const c = (tl >= t ? 8 : 0) | (tr >= t ? 4 : 0) | (br >= t ? 2 : 0) | (bl >= t ? 1 : 0);
      if (c === 0 || c === 15) continue;
      const top = () => point(hKey(y, x), x + (t - tl) / (tr - tl), y);
      const bottom = () => point(hKey(y + 1, x), x + (t - bl) / (br - bl), y + 1);
      const left = () => point(vKey(y, x), x, y + (t - tl) / (bl - tl));
      const right = () => point(vKey(y, x + 1), x + 1, y + (t - tr) / (br - tr));
      const center = (tl + tr + br + bl) / 4 >= t;
      switch (c) {
        case 1: case 14: segs.push([left(), bottom()]); break;
        case 2: case 13: segs.push([bottom(), right()]); break;
        case 3: case 12: segs.push([left(), right()]); break;
        case 4: case 11: segs.push([top(), right()]); break;
        case 6: case 9: segs.push([top(), bottom()]); break;
        case 7: case 8: segs.push([left(), top()]); break;
        case 5:
          if (center) segs.push([left(), top()], [bottom(), right()]);
          else segs.push([left(), bottom()], [top(), right()]);
          break;
        case 10:
          if (center) segs.push([top(), right()], [left(), bottom()]);
          else segs.push([left(), top()], [bottom(), right()]);
          break;
      }
    }
  }
  const at = new Map();
  segs.forEach((sg, i) => {
    for (const k of sg) {
      if (!at.has(k)) at.set(k, []);
      at.get(k).push(i);
    }
  });
  const used = new Uint8Array(segs.length);
  const rings = [];
  for (let i = 0; i < segs.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const start = segs[i][0];
    let cur = segs[i][1];
    const ring = [pts.get(start), pts.get(cur)];
    let guard = 0;
    while (cur !== start && guard++ < 1e7) {
      const nextSeg = at.get(cur).find((j) => !used[j]);
      if (nextSeg === undefined) break;
      used[nextSeg] = 1;
      const sg = segs[nextSeg];
      cur = sg[0] === cur ? sg[1] : sg[0];
      ring.push(pts.get(cur));
    }
    if (ring.length >= 4) rings.push(ring);
  }
  return rings;
}

// ---------------------------------------------------------------- 6. per-resort build
function vertexShare(test, lines) {
  let n = 0, k = 0;
  for (const c of lines) for (const q of c) {
    n++;
    if (test(q)) k++;
  }
  return n ? k / n : 1;
}

function bboxOf(geom) {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const rings of polygonsOf(geom))
    for (const q of rings[0]) {
      if (q[0] < w) w = q[0];
      if (q[0] > e) e = q[0];
      if (q[1] < s) s = q[1];
      if (q[1] > n) n = q[1];
    }
  return [w, s, e, n];
}

function simplifyGeom(geom, tol) {
  const polys = [];
  for (const rings of polygonsOf(geom)) {
    const outer = simplifyRing(rings[0], tol);
    if (!outer) continue;
    const holes = rings.slice(1).map((r) => simplifyRing(r, tol)).filter(Boolean);
    polys.push([outer, ...holes]);
  }
  return polys;
}

function asGeom(polys) {
  return polys.length === 1 ? { type: 'Polygon', coordinates: polys[0] } : { type: 'MultiPolygon', coordinates: polys };
}

function buildBoundary(a) {
  const lines = [...a.runs.map((r) => r.raw), ...a.lifts.map((l) => l.raw), ...a.polys];
  const osm = a.geometry && a.geometry.type !== 'Point' ? a.geometry : null;
  let derived = null;
  const getDerived = () => (derived ??= footprint(lines, null));
  if (osm) {
    // Judge the OSM outline on the run vertices as written (simplified), the same test verify-ski runs.
    const runLines = a.runs.map((r) => (r.s ??= simplify(r.raw, RUN_TOL)));
    const osmPolys = simplifyGeom(osm, 5);
    const share = osmPolys.length ? vertexShare(makeContainsTest(asGeom(osmPolys)), runLines.length ? runLines : lines) : 0;
    if (share >= OSM_CONTAIN_MIN) {
      const osmArea = turfArea(osm);
      const dArea = turfArea(asGeom(getDerived()));
      if (osmArea <= dArea * OSM_MAX_RATIO) return { polys: osmPolys, source: 'osm' };
      return { polys: getDerived(), source: 'derived (osm outline too large)' };
    }
    return { polys: footprint(lines, osm), source: 'osm+runs' };
  }
  return { polys: getDerived(), source: 'derived' };
}

function serializeResort(a, meta, tol) {
  const runs = {
    type: 'FeatureCollection',
    features: [],
  };
  for (const r of a.runs) {
    const c = tol === RUN_TOL && r.s ? r.s : simplify(r.raw, tol);
    if (c.length < 2) continue;
    const props = { d: r.d };
    if (r.n) props.n = r.n;
    if (r.g) props.g = 1;
    runs.features.push({ type: 'Feature', properties: props, geometry: { type: 'LineString', coordinates: c } });
  }
  const lifts = { type: 'FeatureCollection', features: [] };
  for (const l of a.lifts) {
    const c = simplify(l.raw, tol);
    if (c.length < 2) continue;
    const props = { t: l.t };
    if (l.n) props.n = l.n;
    lifts.features.push({ type: 'Feature', properties: props, geometry: { type: 'LineString', coordinates: c } });
  }
  const doc = {
    id: meta.id,
    name: meta.n,
    region: meta.r,
    cc: meta.cc,
    passes: meta.p || [],
    convention: a.convention,
    center: meta.c,
    bbox: meta.b,
    boundary: meta.boundary,
    stats: meta.stats,
    runs,
    lifts,
  };
  return JSON.stringify(doc);
}

function elevation(a) {
  let top = -Infinity, base = Infinity;
  for (const r of a.runs) {
    if (r.zmax != null && r.zmax > top) top = r.zmax;
    if (r.zmin != null && r.zmin < base) base = r.zmin;
  }
  if (!Number.isFinite(top))
    for (const l of a.lifts) {
      if (l.zmax != null && l.zmax > top) top = l.zmax;
      if (l.zmin != null && l.zmin < base) base = l.zmin;
    }
  if (!Number.isFinite(top)) return { top_m: null, base_m: null, vertical_m: null };
  return { top_m: Math.round(top), base_m: Math.round(base), vertical_m: Math.round(top) - Math.round(base) };
}

function isRealDownhill(a) {
  const n = a.runs.length;
  if (n >= 3) return true;
  if (n >= 1 && a.lifts.length >= 2) return true;
  return false;
}

// ---------------------------------------------------------------- main
async function main() {
  if (flag('--download')) await download();
  for (const f of FILES)
    if (!fs.existsSync(path.join(SRC, f))) throw new Error(`missing ${path.join(SRC, f)} (run with --download)`);

  console.time('areas');
  const areas = await loadAreas();
  console.timeEnd('areas');
  const passes = loadPasses();
  const { byArea: passMap, report } = matchPasses(passes, areas);

  if (flag('--match-report')) {
    for (const r of report) {
      const ok = r.matched.map((m) => `${m.name} [${m.id.slice(0, 10)}] (${m.how})`).join('; ');
      console.log(`${r.pass.padEnd(4)} ${r.name.padEnd(34)} ${ok || '-'}${r.missing.length ? '  MISSING: ' + r.missing.join(' ; ') : ''}`);
    }
    return;
  }

  const keep = new Set();
  for (const a of areas.values()) {
    if (!(wanted(a) || passMap.has(a.id))) continue;
    if (ONLY.length && !ONLY.some((o) => a.id.startsWith(o) || (a.name || '').toLowerCase().includes(o))) continue;
    keep.add(a.id);
  }
  console.log('candidate areas', keep.size);
  console.time('lifts');
  console.log('lifts', await loadLifts(areas, keep));
  console.timeEnd('lifts');
  console.time('runs');
  console.log('runs', await loadRuns(areas, keep));
  console.timeEnd('runs');

  // Short ids: shortest openskimap-id prefix (>= 8 hex) that is unique among kept areas.
  const built = [];
  const dropped = { noName: 0, notDownhill: 0 };
  for (const id of keep) {
    const a = areas.get(id);
    const pass = passMap.get(id);
    if (!pass && !a.name) {
      dropped.noName++;
      continue;
    }
    if (!pass && !isRealDownhill(a)) {
      dropped.notDownhill++;
      continue;
    }
    if (!a.runs.length && !a.lifts.length) {
      console.warn('pass area with no runs or lifts, skipped:', a.name, id);
      continue;
    }
    built.push(a);
  }
  const prefixLen = (() => {
    for (let L = 8; L <= 40; L++) {
      const s = new Set(built.map((a) => a.id.slice(0, L)));
      if (s.size === built.length) return L;
    }
    return 40;
  })();

  console.time('build');
  const entries = [];
  for (const a of built) {
    const pass = passMap.get(a.id);
    const { polys, source } = buildBoundary(a);
    const boundary = asGeom(polys);
    const bb = bboxOf(boundary);
    const runsS = runStats(a.runs);
    const stats = {
      ...elevation(a),
      runs: runsS,
      lifts: liftStats(a.lifts),
      skiableKm2: polys.length ? r2(turfArea(boundary) / 1e6) : null,
      steepest: steepest(a.runs),
    };
    const clean = cleanName(a.name);
    const name = pass?.rename || clean.name || [...(pass?.alias || [])][0];
    const alias = [...(pass?.alias || []), ...clean.alt];
    if (pass?.rename && clean.name) alias.push(clean.name);
    const aliasSet = new Map();
    for (const s of alias) if (norm(s) !== norm(name) && !aliasSet.has(norm(s))) aliasSet.set(norm(s), s);
    const meta = {
      id: a.id.slice(0, prefixLen),
      n: name,
      r: a.region,
      cc: a.cc,
      p: pass ? [...pass.passes].sort() : undefined,
      c: [r4((bb[0] + bb[2]) / 2), r4((bb[1] + bb[3]) / 2)],
      b: bb.map(r4),
      a: aliasSet.size ? [...aliasSet.values()] : undefined,
      boundary,
      stats,
    };
    let tol = RUN_TOL;
    let json = serializeResort(a, meta, tol);
    while (json.length > MAX_RESORT_BYTES && tol < 30) {
      tol += 2;
      json = serializeResort(a, meta, tol);
    }
    entries.push({ meta, json, tol, source, km: runsS.km });
  }
  console.timeEnd('build');

  // Budget: drop non-pass, non-US resorts with the smallest run networks first.
  let total = entries.reduce((s, e) => s + e.json.length, 0);
  const cut = [];
  if (!ONLY.length && total > BUDGET) {
    const droppable = entries
      .filter((e) => !e.meta.p && e.meta.cc !== 'us')
      .sort((x, y) => x.km - y.km);
    for (const e of droppable) {
      if (total <= BUDGET) break;
      total -= e.json.length;
      cut.push(e);
    }
  }
  const cutSet = new Set(cut);
  const final = entries.filter((e) => !cutSet.has(e));

  fs.mkdirSync(path.join(OUT, 'r'), { recursive: true });
  if (!ONLY.length)
    for (const f of fs.readdirSync(path.join(OUT, 'r'))) if (f.endsWith('.json')) fs.rmSync(path.join(OUT, 'r', f));
  for (const e of final) fs.writeFileSync(path.join(OUT, 'r', `${e.meta.id}.json`), e.json);

  final.sort((x, y) => y.km - x.km);
  const index = {
    version: 1,
    resorts: final.map(({ meta }) => {
      const o = { id: meta.id, n: meta.n, r: meta.r, cc: meta.cc };
      if (meta.p) o.p = meta.p;
      o.c = meta.c;
      // No "b" here: bboxes were 133 KB of a 503 KB index. Each resort file carries "bbox".
      if (meta.a) o.a = meta.a;
      return o;
    }),
  };
  const indexJson = JSON.stringify(index);
  if (!ONLY.length) fs.writeFileSync(path.join(OUT, 'index.json'), indexJson);

  // ---- summary
  const sizes = final.map((e) => e.json.length).sort((x, y) => x - y);
  const q = (p) => sizes[Math.min(sizes.length - 1, Math.floor(p * sizes.length))];
  const srcCount = {};
  for (const e of final) srcCount[e.source] = (srcCount[e.source] || 0) + 1;
  const diffKeys = new Set();
  for (const e of final) for (const k of Object.keys(e.meta.stats.runs.byDifficulty)) diffKeys.add(k);
  const liftKeys = new Set();
  for (const e of final) for (const k of Object.keys(e.meta.stats.lifts.byType)) liftKeys.add(k);
  const summary = {
    resorts: final.length,
    us: final.filter((e) => e.meta.cc === 'us').length,
    countries: new Set(final.map((e) => e.meta.cc)).size,
    ikonAreas: final.filter((e) => e.meta.p?.includes('ikon')).length,
    epicAreas: final.filter((e) => e.meta.p?.includes('epic')).length,
    dropped: { ...dropped, budget: cut.length },
    idLength: prefixLen,
    indexBytes: indexJson.length,
    resortBytes: { total: sizes.reduce((s, v) => s + v, 0), median: q(0.5), p95: q(0.95), max: sizes[sizes.length - 1] },
    resimplified: final.filter((e) => e.tol > RUN_TOL).map((e) => `${e.meta.n} @${e.tol}m`),
    boundarySource: srcCount,
    difficultyKeys: [...diffKeys].sort(),
    liftTypes: [...liftKeys].sort(),
  };
  const passSummary = {};
  for (const r of report) {
    passSummary[r.pass] ??= { total: 0, matched: 0, unmatched: [] };
    passSummary[r.pass].total++;
    if (r.matched.length) passSummary[r.pass].matched++;
    else passSummary[r.pass].unmatched.push(r.name);
  }
  summary.passes = passSummary;
  console.log(JSON.stringify(summary, null, 2));
  if (!ONLY.length) {
    fs.mkdirSync(path.join(ROOT, '.context'), { recursive: true });
    const boundaryById = Object.fromEntries(final.map((e) => [e.meta.id, e.source]));
    const cutList = cut.map((e) => `${e.meta.id} ${e.meta.n}`);
    fs.writeFileSync(
      path.join(ROOT, '.context/ski-build-report.json'),
      JSON.stringify({ summary, passReport: report, cut: cutList, boundaryById }, null, 2),
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
