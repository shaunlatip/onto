// QA for turning the familiar place (X): click X to focus it, drag the knob a
// quarter turn, check the outline turned without changing area, then let go.
//
// Usage: node scripts/qa-rotate.mjs [url] [--out=dir]
import { mkdirSync } from "node:fs";
import { area } from "@turf/turf";
import { chromium } from "playwright";

const args = process.argv.slice(2);
const url = args.find((a) => !a.startsWith("--")) ?? "http://localhost:3000";
const out = args.find((a) => a.startsWith("--out="))?.slice(6) ?? "/tmp/onto-rotate";
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
let failures = 0;
const check = (ok, label, detail = "") => {
  console.log(`${ok ? "✓" : "✗"} ${label}${detail ? `  (${detail})` : ""}`);
  if (!ok) failures++;
};
const idle = () => page.waitForFunction(() => window.__ontoMapIdle === true, { timeout: 30_000 }).catch(() => {});

async function pick(input, q, m) {
  await input.click();
  await input.pressSequentially(q, { delay: 25 });
  const opt = page.locator('[role="listbox"] [role="option"]:not([aria-disabled])', { hasText: m });
  await opt.first().waitFor({ timeout: 30_000 });
  await opt.first().click();
  await page.locator('[role="listbox"]').waitFor({ state: "detached", timeout: 30_000 });
  await page.waitForTimeout(1500);
  await idle();
}

await page.goto(url, { waitUntil: "load" });
await page.waitForFunction(() => !!window.__ontoMap, { timeout: 60_000 });
const fields = () => page.locator('[data-composer] input[role="combobox"]');
await pick(fields().last(), "France", "France");
await pick(fields().first(), "Texas", "United States");
await page.waitForTimeout(1200);

const reference = () =>
  page.evaluate(() => {
    const m = window.__ontoMap;
    const d0 = m.getSource("reference")?._data;
    const d = d0?.geojson ?? d0;
    const fills = (d?.features ?? []).filter((f) => f.properties.role === "fill");
    // screen centroid of the first ring's vertices, plus the topmost vertex
    let sx = 0, sy = 0, n = 0, top = null;
    for (const f of fills)
      for (const poly of f.geometry.coordinates)
        for (const p of poly[0]) {
          const s = m.project(p);
          sx += s.x; sy += s.y; n++;
          if (!top || s.y < top.y) top = { x: s.x, y: s.y };
        }
    return { fills, c: { x: sx / n, y: sy / n }, top };
  });

const before = await reference();
const areaOf = (fills) => fills.reduce((s, f) => s + area(f), 0) / 1e6;
const a0 = areaOf(before.fills);
check(!(await page.locator('[role="slider"][aria-label^="Rotate"]').count()), "no knob before focus");

// Click X (no drag) to focus.
await page.mouse.click(before.c.x, before.c.y);
await page.waitForTimeout(300);
const knob = page.locator('[role="slider"][aria-label^="Rotate"]');
check((await knob.count()) === 1, "click focuses X: knob appears");
const kb = await knob.boundingBox();
check(kb && kb.y > 90 && kb.y + kb.height < 900 - 100 && kb.y + kb.height / 2 < before.c.y, "knob above the center, clear of the composer and readout", kb ? `y ${Math.round(kb.y)}` : "");
await page.screenshot({ path: `${out}/1-focused.png` });

// Drag the knob a quarter turn clockwise around the shape's center.
const cx = before.c.x, cy = before.c.y;
const kx = kb.x + kb.width / 2, ky = kb.y + kb.height / 2;
const r = Math.hypot(kx - cx, ky - cy);
await page.mouse.move(kx, ky);
await page.mouse.down();
for (let i = 1; i <= 18; i++) {
  const a = ((i / 18) * 90 * Math.PI) / 180;
  await page.mouse.move(cx + Math.sin(a) * r, cy - Math.cos(a) * r);
}
await page.waitForTimeout(100);
// Mid-drag the knob stays glued 24 px past the outline, at its stem's end
// (a pressed-state scale once threw it toward the corner).
const gap = await page.evaluate(() => {
  const k = document.querySelector('[role="slider"][aria-label^="Rotate"]').getBoundingClientRect();
  const line = document.querySelector("svg line");
  return Math.hypot(k.x + k.width / 2 - Number(line.getAttribute("x1")), k.y + k.height / 2 - Number(line.getAttribute("y1")));
});
check(Math.abs(gap - 24) < 1.5, "mid-drag the knob holds its distance from the outline", `${gap.toFixed(1)} px`);
await page.screenshot({ path: `${out}/2-turning.png` });
await page.mouse.up();
await page.waitForTimeout(400);
const val = Number(await knob.getAttribute("aria-valuenow"));
check(Math.abs(val - 90) <= 4, "knob drag turns ~90°", `${val}°`);

const after = await reference();
const a1 = areaOf(after.fills);
check(Math.abs(a1 - a0) / a0 < 0.002, "area unchanged by the turn", `${a0.toFixed(0)} → ${a1.toFixed(0)} km²`);
await page.screenshot({ path: `${out}/3-turned.png` });

// Keyboard: arrow adds a degree, shift-arrow snaps to 15°.
await knob.focus();
await page.keyboard.press("ArrowRight");
const v1 = Number(await knob.getAttribute("aria-valuenow"));
await page.keyboard.press("Shift+ArrowRight");
const v2 = Number(await knob.getAttribute("aria-valuenow"));
check(v1 === val + 1 && v2 % 15 === 0, "arrow keys turn; shift snaps to 15°", `${val} → ${v1} → ${v2}`);

// Escape lets go.
await page.keyboard.press("Escape");
await page.waitForTimeout(200);
check((await knob.count()) === 0, "Escape unfocuses");

// Drag X: the turn survives the move.
const mid = await reference();
await page.mouse.move(mid.c.x, mid.c.y);
await page.mouse.down();
await page.mouse.move(mid.c.x + 120, mid.c.y + 40, { steps: 8 });
await page.mouse.up();
await page.waitForTimeout(500);
const moved = await reference();
check(Math.abs(areaOf(moved.fills) - a1) / a1 < 0.01, "turned shape keeps its area when dragged", `${areaOf(moved.fills).toFixed(0)} km²`);

// Click elsewhere on the map: focus, then a click on empty map lets go.
await page.mouse.click(moved.c.x, moved.c.y);
await page.waitForTimeout(200);
check((await knob.count()) === 1, "click focuses again");
await page.mouse.click(80, 600);
await page.waitForTimeout(200);
check((await knob.count()) === 0, "click on empty map unfocuses");
await page.screenshot({ path: `${out}/4-after.png` });

if (errors.length) console.log(`\npage errors:\n  ${errors.slice(0, 10).join("\n  ")}`);
await browser.close();
console.log(failures ? `\n${failures} check(s) failed` : "\nall checks passed");
process.exit(failures ? 1 : 0);
