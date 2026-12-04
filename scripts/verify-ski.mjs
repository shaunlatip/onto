#!/usr/bin/env node
/**
 * Verify the ski dataset written by scripts/build-ski.mjs.
 *
 * Usage
 *   node scripts/verify-ski.mjs [--dir public/data/ski]
 *
 * Checks every file parses and matches the schema, ids are unique and every index entry has a
 * file, each boundary contains at least 95 % of its run vertices, and the stats add up
 * (byDifficulty counts sum to runs.count, byType counts sum to lifts.count, vertical = top - base).
 * Then prints spot checks for well-known resorts next to their published marketing numbers.
 * Exits 1 if any hard check fails.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const i = process.argv.indexOf('--dir');
const DIR = path.resolve(ROOT, i >= 0 ? process.argv[i + 1] : 'public/data/ski');
const DIFFS = new Set(['novice', 'easy', 'intermediate', 'advanced', 'expert', 'freeride', 'extreme', 'unknown']);
const CONVENTIONS = new Set(['north_america', 'europe', 'japan']);

// Approximate published resort marketing numbers, for comparison only. Entered from general
// knowledge of the resorts' fact sheets, not re-checked against their sites (acres converted to km2).
// Marketing numbers count trails and acreage differently from OpenStreetMap, so gaps are expected.
const PUBLISHED = {
  Vail: { runs: 195, verticalM: 1052, topM: 3527, acresKm2: 21.5, lifts: 31 },
  'Whistler Blackcomb': { runs: 200, verticalM: 1609, topM: 2284, acresKm2: 33.1, lifts: 37 },
  'Park City': { runs: 341, verticalM: 983, topM: 3049, acresKm2: 29.5, lifts: 41 },
  Mammoth: { runs: 175, verticalM: 945, topM: 3369, acresKm2: 14.2, lifts: 25 },
  'Jackson Hole': { runs: 131, verticalM: 1262, topM: 3185, acresKm2: 10.4, lifts: 15 },
  'Big Sky': { runs: 300, verticalM: 1326, topM: 3403, acresKm2: 23.7, lifts: 39 },
  Zermatt: { km: 360, topM: 3883, lifts: 52 },
  Niseko: { verticalM: 940, topM: 1200 },
};
const SPOTS = [
  ['Vail', /^vail$/i],
  ['Whistler Blackcomb', /whistler/i],
  ['Park City', /park city/i],
  ['Mammoth', /^mammoth/i],
  ['Jackson Hole', /jackson hole/i],
  ['Zermatt', /zermatt/i],
  ['Niseko', /niseko|hirafu|hanazono|annupuri/i],
  ['Big Sky', /big sky/i],
];

const errors = [];
const warn = [];
const fail = (msg) => errors.push(msg);

function inRing(pt, ring) {
  let inside = false;
  const [x, y] = pt;
  for (let a = 0, b = ring.length - 1; a < ring.length; b = a++) {
    const [xi, yi] = ring[a];
    const [xj, yj] = ring[b];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
const polysOf = (g) => (g.type === 'Polygon' ? [g.coordinates] : g.coordinates);
function contains(g, pt) {
  for (const rings of polysOf(g)) {
    if (!inRing(pt, rings[0])) continue;
    if (rings.slice(1).some((h) => inRing(pt, h))) continue;
    return true;
  }
  return false;
}
const okCoord = (c) => Array.isArray(c) && c.length === 2 && Math.abs(c[0]) <= 180 && Math.abs(c[1]) <= 90;
const decimals = (v) => {
  const s = String(v);
  const k = s.indexOf('.');
  return k < 0 ? 0 : s.length - k - 1;
};

// ---- index
const index = JSON.parse(fs.readFileSync(path.join(DIR, 'index.json'), 'utf8'));
if (index.version !== 1) fail('index.version !== 1');
const ids = new Set();
for (const r of index.resorts) {
  if (!r.id || !r.n || typeof r.r !== 'string' || typeof r.cc !== 'string') fail(`index entry missing fields: ${JSON.stringify(r)}`);
  if (ids.has(r.id)) fail(`duplicate id ${r.id}`);
  ids.add(r.id);
  if (!okCoord(r.c) || r.c.some((v) => decimals(v) > 4)) fail(`bad c for ${r.id}`);
  if (r.b && (r.b.length !== 4 || r.b[0] > r.b[2] || r.b[1] > r.b[3])) fail(`bad b for ${r.id}`);
  if (r.p && r.p.some((p) => p !== 'ikon' && p !== 'epic')) fail(`bad pass on ${r.id}`);
  if (!fs.existsSync(path.join(DIR, 'r', `${r.id}.json`))) fail(`missing file for ${r.id}`);
}
const files = fs.readdirSync(path.join(DIR, 'r')).filter((f) => f.endsWith('.json'));
for (const f of files) if (!ids.has(f.slice(0, -5))) fail(`orphan file r/${f}`);

// ---- resort files
const sizes = [];
const byId = new Map();
let containFails = 0;
let worstContain = { share: 1 };
const shares = [];
for (const r of index.resorts) {
  const file = path.join(DIR, 'r', `${r.id}.json`);
  if (!fs.existsSync(file)) continue;
  const raw = fs.readFileSync(file, 'utf8');
  sizes.push(raw.length);
  let j;
  try {
    j = JSON.parse(raw);
  } catch (e) {
    fail(`${r.id}: does not parse (${e.message})`);
    continue;
  }
  byId.set(r.id, j);
  const where = `${r.id} ${j.name}`;
  for (const k of ['id', 'name', 'region', 'cc', 'passes', 'convention', 'boundary', 'stats', 'runs', 'lifts'])
    if (!(k in j)) fail(`${where}: missing ${k}`);
  if (j.id !== r.id) fail(`${where}: id mismatch`);
  if (!CONVENTIONS.has(j.convention)) fail(`${where}: convention ${j.convention}`);
  if (!['Polygon', 'MultiPolygon'].includes(j.boundary?.type)) fail(`${where}: boundary type ${j.boundary?.type}`);
  for (const rings of polysOf(j.boundary))
    for (const ring of rings) {
      const a = ring[0];
      const b = ring[ring.length - 1];
      if (ring.length < 4 || a[0] !== b[0] || a[1] !== b[1]) fail(`${where}: unclosed ring`);
      if (!ring.every(okCoord)) fail(`${where}: bad boundary coordinate`);
    }
  // run/lift features
  let n = 0;
  let inside = 0;
  for (const f of j.runs.features) {
    if (f.geometry.type !== 'LineString' && f.geometry.type !== 'MultiLineString') fail(`${where}: run geometry ${f.geometry.type}`);
    if (!DIFFS.has(f.properties.d)) fail(`${where}: run difficulty ${f.properties.d}`);
    const lines = f.geometry.type === 'LineString' ? [f.geometry.coordinates] : f.geometry.coordinates;
    for (const line of lines)
      for (const c of line) {
        if (!okCoord(c) || decimals(c[0]) > 5 || decimals(c[1]) > 5) fail(`${where}: bad run coordinate ${c}`);
        n++;
        if (contains(j.boundary, c)) inside++;
      }
  }
  for (const f of j.lifts.features) {
    if (f.geometry.type !== 'LineString') fail(`${where}: lift geometry ${f.geometry.type}`);
    if (!f.properties.t) fail(`${where}: lift without type`);
  }
  const share = n ? inside / n : 1;
  shares.push(share);
  if (share < 0.95) {
    containFails++;
    fail(`${where}: boundary holds ${(share * 100).toFixed(1)}% of run vertices`);
  }
  if (share < worstContain.share) worstContain = { share, where };
  // stats
  const s = j.stats;
  const bd = Object.entries(s.runs.byDifficulty);
  for (const [k] of bd) if (!DIFFS.has(k)) fail(`${where}: byDifficulty key ${k}`);
  const cnt = bd.reduce((t, [, v]) => t + v.count, 0);
  if (cnt !== s.runs.count) fail(`${where}: byDifficulty counts ${cnt} != runs.count ${s.runs.count}`);
  const km = bd.reduce((t, [, v]) => t + v.km, 0);
  if (Math.abs(km - s.runs.km) > 0.05 + bd.length * 0.01) fail(`${where}: byDifficulty km ${km.toFixed(2)} != runs.km ${s.runs.km}`);
  const lc = Object.values(s.lifts.byType).reduce((t, v) => t + v, 0);
  if (lc !== s.lifts.count) fail(`${where}: lift byType ${lc} != lifts.count ${s.lifts.count}`);
  if (s.lifts.count !== j.lifts.features.length) warn.push(`${where}: lifts.count ${s.lifts.count} vs ${j.lifts.features.length} features`);
  if (s.top_m != null && s.vertical_m !== s.top_m - s.base_m) fail(`${where}: vertical != top - base`);
  if (s.runs.count && !j.runs.features.length) fail(`${where}: runs.count > 0 but no run features`);
}

// ---- report
const sorted = sizes.slice().sort((a, b) => a - b);
const q = (p) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
const total = sorted.reduce((a, b) => a + b, 0);
const indexBytes = fs.statSync(path.join(DIR, 'index.json')).size;
const kb = (v) => `${(v / 1024).toFixed(1)} KB`;
console.log(`resorts ${index.resorts.length}  files ${files.length}`);
console.log(`index.json ${kb(indexBytes)}`);
console.log(`resort files: total ${(total / 1e6).toFixed(1)} MB, median ${kb(q(0.5))}, p95 ${kb(q(0.95))}, max ${kb(sorted[sorted.length - 1])}`);
const sh = shares.slice().sort((a, b) => a - b);
console.log(`boundary contains run vertices: median ${(sh[Math.floor(sh.length / 2)] * 100).toFixed(1)}%, min ${(sh[0] * 100).toFixed(1)}% (${worstContain.where}), below 95%: ${containFails}`);
const passCount = (p) => index.resorts.filter((r) => r.p?.includes(p)).length;
console.log(`pass areas: ikon ${passCount('ikon')}, epic ${passCount('epic')}; us ${index.resorts.filter((r) => r.cc === 'us').length}; countries ${new Set(index.resorts.map((r) => r.cc)).size}`);

console.log('\nspot checks (OpenSkiMap-derived vs published)');
for (const [label, re] of SPOTS) {
  const hits = index.resorts.filter((r) => re.test(r.n) || (r.a || []).some((a) => re.test(a)));
  if (!hits.length) {
    console.log(`  ${label}: NOT FOUND`);
    continue;
  }
  for (const h of hits.slice(0, 1)) {
    const j = byId.get(h.id);
    const s = j.stats;
    const mix = Object.entries(s.runs.byDifficulty)
      .sort((a, b) => b[1].count - a[1].count)
      .map(([k, v]) => `${k} ${Math.round((100 * v.count) / s.runs.count)}%`)
      .join(', ');
    console.log(`  ${label} -> ${j.name} [${j.id}] ${j.passes.join('+') || 'no pass'}`);
    console.log(`     runs ${s.runs.count}, ${s.runs.km} km, lifts ${s.lifts.count}, top ${s.top_m} m, vertical ${s.vertical_m} m, boundary ${s.skiableKm2} km2`);
    console.log(`     mix: ${mix}`);
    console.log(`     longest run ${JSON.stringify(s.runs.longest)}; steepest ${JSON.stringify(s.steepest)}`);
  }
  const pub = PUBLISHED[label];
  if (pub) console.log(`     published: ${Object.entries(pub).map(([k, v]) => `${k} ${v}`).join(', ')}`);
}

if (warn.length) {
  console.log(`\n${warn.length} warnings (first 10):`);
  for (const w of warn.slice(0, 10)) console.log('  ' + w);
}
if (errors.length) {
  console.log(`\n${errors.length} FAILURES (first 30):`);
  for (const e of errors.slice(0, 30)) console.log('  ' + e);
  process.exit(1);
}
console.log('\nall checks passed');
