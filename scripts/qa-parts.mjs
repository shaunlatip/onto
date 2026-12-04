// QA for a compound X: each part moves and turns on its own, Backspace removes
// the focused part (but not while typing), and the add nudge's fade covers a
// field being typed in.
//
// Usage: node scripts/qa-parts.mjs [url] [--out=dir]
import { mkdirSync } from "node:fs";
import { area } from "@turf/turf";
import { chromium } from "playwright";

const args = process.argv.slice(2);
const url = args.find((a) => !a.startsWith("--")) ?? "http://localhost:3000";
const out = args.find((a) => a.startsWith("--out="))?.slice(6) ?? "/tmp/onto-parts";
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
  await page.waitForTimeout(1200);
  await idle();
}

/** Each reference part's fill: its outline and a pixel inside it. */
const parts = () =>
  page.evaluate(() => {
    const m = window.__ontoMap;
    const d0 = m.getSource("reference")?._data;
    const d = d0?.geojson ?? d0;
    const fills = (d?.features ?? []).filter((f) => f.properties.role === "fill");
    return fills.map((f) => {
      const polys = f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.coordinates;
      const pts = polys.flatMap((poly) => poly[0]);
      // a pixel that hits this part's fill, scanning its screen bounding box
      const s = pts.map((p) => m.project(p));
      const xs = s.map((p) => p.x), ys = s.map((p) => p.y);
      const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
      let hit = null;
      for (let k = 1; k < 20 && !hit; k++)
        for (let j = 1; j < 20 && !hit; j++) {
          const x = x0 + ((x1 - x0) * j) / 20, y = y0 + ((y1 - y0) * k) / 20;
          if (x < 40 || y < 120 || x > 1400 || y > 780) continue;
          // inside with room to spare: the point and four neighbors 6 px out
          const ok = [[0, 0], [6, 0], [-6, 0], [0, 6], [0, -6]].every(([dx, dy]) => {
            const q = m.queryRenderedFeatures([x + dx, y + dy], { layers: ["reference-fill"] });
            return q[0]?.properties.part === f.properties.part;
          });
          if (ok) hit = { x: Math.round(x), y: Math.round(y) };
        }
      return { part: f.properties.part, first: pts[0], geometry: f.geometry, hit };
    });
  });
const same = (a, b) => Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(a[1] - b[1]) < 1e-9;
const km2 = (g) => area({ type: "Feature", geometry: g, properties: {} }) / 1e6;

await page.goto(url, { waitUntil: "load" });
await page.waitForFunction(() => !!window.__ontoMap, { timeout: 60_000 });
const fields = () => page.locator('[data-composer] input[role="combobox"]');
await pick(fields().last(), "France", "France");
await pick(fields().first(), "Belgium", "Belgium");
await page.locator("[data-composer] button[data-part]").first().hover();
await page.waitForTimeout(400);
await page.locator("button[data-add]").first().click();
await pick(page.locator('input[aria-label="Add another place"]'), "Netherlands", "Netherlands");
await page.waitForTimeout(800);

let ps = await parts();
check(ps.length === 2 && ps.every((p) => p.hit), "two parts on the map, each clickable", ps.map((p) => p.part).join(", "));
const [A, B] = ps;

// Drag A; B must not move.
await page.mouse.move(A.hit.x, A.hit.y);
await page.mouse.down();
await page.mouse.move(A.hit.x - 160, A.hit.y + 60, { steps: 10 });
await page.mouse.up();
await page.waitForTimeout(500);
ps = await parts();
const A1 = ps.find((p) => p.part === A.part), B1 = ps.find((p) => p.part === B.part);
check(!same(A.first, A1.first) && same(B.first, B1.first), "dragging one part leaves the other in place");
await page.screenshot({ path: `${out}/1-dragged-one.png` });

// Turn B; A must not move or turn.
await page.mouse.click(B1.hit.x, B1.hit.y);
await page.waitForTimeout(300);
const knob = page.locator('[role="slider"][aria-label^="Rotate"]');
if (!(await knob.count())) {
  const why = await page.evaluate(({ x, y }) => {
    const el = document.elementFromPoint(x, y);
    const q = window.__ontoMap.queryRenderedFeatures([x, y], { layers: ["reference-fill"] });
    return {
      el: el?.outerHTML.slice(0, 60),
      parts: q.map((f) => f.properties.part),
      width: JSON.stringify(window.__ontoMap.getPaintProperty("reference-line", "line-width")),
    };
  }, B1.hit);
  console.log("  no knob after click:", JSON.stringify(why), B1.hit);
}
check((await knob.count()) === 1, "click focuses one part", await knob.getAttribute("aria-label"));
const bArea = km2(B1.geometry);
await knob.focus();
for (let i = 0; i < 3; i++) await page.keyboard.press("Shift+ArrowRight");
await page.waitForTimeout(400);
ps = await parts();
const A2 = ps.find((p) => p.part === A.part), B2 = ps.find((p) => p.part === B.part);
check(same(A1.first, A2.first) && !same(B1.first, B2.first), "turning one part leaves the other untouched");
check(Math.abs(km2(B2.geometry) - bArea) / bArea < 0.002, "the turned part keeps its area");
await page.screenshot({ path: `${out}/2-turned-one.png` });

// Focus A: its own turn is still 0.
await page.mouse.click(A2.hit.x, A2.hit.y);
await page.waitForTimeout(300);
check(
  (await knob.count()) === 1 && (await knob.getAttribute("aria-valuenow")) === "0",
  "the other part has its own turn",
  `${await knob.getAttribute("aria-label")} at ${await knob.getAttribute("aria-valuenow")}°`,
);

// Backspace while typing edits text, not the map.
// (Clicking a name opens it for editing; the part stays focused.)
await page.locator("[data-composer] button[data-part]").last().click();
const field = fields().first();
await field.waitFor();
await page.waitForTimeout(150);
await field.pressSequentially("ab", { delay: 20 });
await page.keyboard.press("Backspace");
const typed = await field.inputValue();
const left = (await parts()).length;
check(typed === "a" && left === 2, "Backspace in a field deletes text, not a place", `"${typed}", ${left} parts`);
await page.keyboard.press("Escape");
await page.keyboard.press("Escape");
await page.waitForTimeout(300);

// Backspace with a part focused removes it.
ps = await parts();
const target = ps.find((p) => p.part === A.part);
await page.mouse.click(target.hit.x, target.hit.y);
await page.waitForTimeout(300);
const label = await knob.getAttribute("aria-label");
await page.keyboard.press("Backspace");
await page.waitForTimeout(800);
ps = await parts();
const sentence = (await page.locator("[data-composer]").innerText()).replace(/\s+/g, " ");
check(ps.length === 1 && ps[0].part === B.part, "Backspace removes the focused part", `${label}; now "${sentence}"`);
check((await knob.count()) === 0, "no knob once its part is gone");
await page.screenshot({ path: `${out}/3-removed.png` });

// The add nudge's fade covers a field being typed in.
await page.locator("[data-composer] button[data-part]").first().click();
const edit = fields().first();
await edit.waitFor();
await page.waitForTimeout(150);
await edit.pressSequentially("Hyrule", { delay: 20 });
await page.waitForTimeout(300);
const eb = await edit.boundingBox();
await page.mouse.move(eb.x + 8, eb.y + eb.height / 2);
await page.waitForTimeout(500);
const mask = await edit.evaluate((el) => getComputedStyle(el).maskImage);
const nudge = await page.locator("button[data-add]").first().evaluate((b) => getComputedStyle(b).visibility).catch(() => "none");
check(mask === "none" && nudge === "hidden", "typing: no + over the field, nothing faded", `mask ${mask}, + ${nudge}`);
{
  const b = await page.locator("[data-composer]").boundingBox();
  await page.screenshot({ path: `${out}/4a-typing.png`, clip: { x: b.x - 20, y: b.y - 10, width: b.width + 40, height: b.height + 20 } });
}
// and it comes back once the edit is done
await page.keyboard.press("Escape");
await page.keyboard.press("Escape");
await page.locator("[data-composer] button[data-part]").first().hover();
await page.waitForTimeout(500);
const back = await page.locator("button[data-add]").first().evaluate((b) => [getComputedStyle(b).visibility, getComputedStyle(b).opacity].join(" "));
check(back === "visible 1", "after the edit, hover shows the + again", back);
const box = await page.locator("[data-composer]").boundingBox();
await page.screenshot({ path: `${out}/4-typing-nudge.png`, clip: { x: box.x - 20, y: box.y - 10, width: box.width + 40, height: box.height + 20 } });

if (errors.length) console.log(`\npage errors:\n  ${errors.slice(0, 10).join("\n  ")}`);
await browser.close();
console.log(failures ? `\n${failures} check(s) failed` : "\nall checks passed");
process.exit(failures ? 1 : 0);
