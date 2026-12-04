// Is a dragged outline physically rigid? Places a big fictional world (the
// Known World by default) on a real place, drags it to several latitudes, and
// compares great-circle distances between the same sampled vertices, plus the
// geodesic area, against the first placement. A rigid move on the sphere keeps
// both exactly; Mercator only changes how they look.
//
// Usage: node scripts/qa-drag-rigid.mjs [url] ["<ref query>" "<match>"] [--out=dir]
import { mkdirSync } from "node:fs";
import { area } from "@turf/turf";
import { chromium } from "playwright";

const args = process.argv.slice(2);
const pos = args.filter((a) => !a.startsWith("--"));
const url = pos[0] ?? "http://localhost:3000";
const [rq, rm] = [pos[1] ?? "Known World", pos[2] ?? "Known World"];
const out = args.find((a) => a.startsWith("--out="))?.slice(6) ?? "/tmp/onto-rigid";
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const idle = () => page.waitForFunction(() => window.__ontoMapIdle === true, { timeout: 30_000 }).catch(() => {});
async function pick(input, q, m) {
  await input.click();
  await input.pressSequentially(q, { delay: 25 });
  const opt = page.locator('[role="listbox"] [role="option"]:not([aria-disabled])', { hasText: m });
  await opt.first().waitFor({ timeout: 30_000 });
  await opt.first().click();
  await page.locator('[role="listbox"]').waitFor({ state: "detached", timeout: 30_000 });
  await page.waitForTimeout(2000);
  await idle();
}
await page.goto(url, { waitUntil: "load" });
await page.waitForFunction(() => !!window.__ontoMap, { timeout: 60_000 });
const fields = () => page.locator('[data-composer] input[role="combobox"]');
await pick(fields().last(), "Brazil", "Brazil");
await pick(fields().first(), rq, rm);
// Zoom out so the whole drag range is on screen.
await page.evaluate(() => window.__ontoMap.jumpTo({ center: [-30, 20], zoom: 1.2 }));
await page.waitForTimeout(800);

const snapshot = () =>
  page.evaluate(() => {
    const m = window.__ontoMap;
    const d0 = m.getSource("reference")?._data;
    const d = d0?.geojson ?? d0;
    const fills = (d?.features ?? []).filter((f) => f.properties.role === "fill");
    let sx = 0, sy = 0, n = 0;
    for (const f of fills) for (const poly of f.geometry.coordinates) for (const p of poly[0]) {
      const s = m.project(p); sx += s.x; sy += s.y; n++;
    }
    return { fills, screen: { x: sx / n, y: sy / n } };
  });

const R = 6371.0088;
const D2R = Math.PI / 180;
function gc([a, b], [c, d]) {
  const p1 = b * D2R, p2 = d * D2R, dl = (c - a) * D2R;
  const h = Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}
function samples(fills) {
  const pts = [];
  for (const f of fills) for (const poly of f.geometry.coordinates) for (const p of poly[0]) pts.push(p);
  const step = Math.max(1, Math.floor(pts.length / 60));
  return pts.filter((_, i) => i % step === 0).slice(0, 60);
}
function compare(a, b) {
  let worst = 0, worstAbs = 0;
  for (let i = 0; i < a.length; i++)
    for (let j = i + 1; j < a.length; j++) {
      const da = gc(a[i], a[j]);
      const db = gc(b[i], b[j]);
      if (da < 50) continue;
      worst = Math.max(worst, Math.abs(db - da) / da);
      worstAbs = Math.max(worstAbs, Math.abs(db - da));
    }
  return { worst, worstAbs };
}
const areaOf = (fills) => fills.reduce((s, f) => s + area(f), 0) / 1e6;

let snap = await snapshot();
const base = samples(snap.fills);
const baseArea = areaOf(snap.fills);
const latOf = (fills) => {
  let s = 0, n = 0;
  for (const f of fills) for (const poly of f.geometry.coordinates) for (const p of poly[0]) { s += p[1]; n++; }
  return s / n;
};
console.log(`start: mean vertex lat ${latOf(snap.fills).toFixed(1)}°, area ${Math.round(baseArea).toLocaleString()} km²`);
await page.screenshot({ path: `${out}/0.png` });

let failures = 0;
for (const [i, [dx, dy]] of [[0, -120], [0, -120], [200, 160], [0, 220], [-260, 0]].entries()) {
  snap = await snapshot();
  await page.mouse.move(snap.screen.x, snap.screen.y);
  await page.mouse.down();
  await page.mouse.move(snap.screen.x + dx, snap.screen.y + dy, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(500);
  const s = await snapshot();
  const now = samples(s.fills);
  if (now.length !== base.length) { console.log(`step ${i + 1}: vertex count changed`); continue; }
  const { worst, worstAbs } = compare(base, now);
  const a = areaOf(s.fills);
  const ok = worst < 0.002 && Math.abs(a - baseArea) / baseArea < 0.002;
  if (!ok) failures++;
  console.log(`${ok ? "✓" : "✗"} drag ${i + 1}: mean lat ${latOf(s.fills).toFixed(1)}°, worst pairwise distance change ${(worst * 100).toFixed(3)}% (${worstAbs.toFixed(1)} km), area ${Math.round(a).toLocaleString()} km² (${(((a - baseArea) / baseArea) * 100).toFixed(3)}%)`);
  await page.screenshot({ path: `${out}/${i + 1}.png` });
}
await browser.close();
console.log(failures ? `\n${failures} placement(s) not rigid` : "\nrigid at every placement");
process.exit(failures ? 1 : 0);
