// Ski resort QA: search ranking, the facts panel (single, compare, tabs,
// units, collapse), runs and lifts on the map, runs carried by a drag and by a
// rotation, no panel for ordinary places, and the mobile layout.
// node scripts/qa-ski.mjs [url] [outDir]
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";

const url = process.argv[2] ?? "http://localhost:4748";
const out = process.argv[3] ?? ".context/qa/ski";
mkdirSync(out, { recursive: true });

let failures = 0;
const check = (ok, msg) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${msg}`);
  if (!ok) failures++;
};

const browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader"] });

async function open(viewport) {
  const page = await browser.newPage({ viewport });
  page.on("pageerror", (e) => {
    console.log("pageerror", String(e));
    failures++;
  });
  await page.goto(url, { waitUntil: "load" });
  await page.waitForFunction(() => !!window.__ontoMap, { timeout: 60_000 });
  return page;
}
const idle = async (page) => {
  await page.waitForFunction(() => window.__ontoMapIdle === false, { timeout: 2000 }).catch(() => {});
  await page.waitForFunction(() => window.__ontoMapIdle === true, { timeout: 60_000 }).catch(() => {});
};
const fields = (page) => page.locator('[data-composer] input[role="combobox"]');
async function pick(page, input, q, m) {
  await input.click();
  await input.pressSequentially(q, { delay: 20 });
  const opt = page.locator('[role="listbox"] [role="option"]:not([aria-disabled])', { hasText: m });
  await opt.first().waitFor({ timeout: 30_000 });
  await opt.first().click();
  await page.locator('[role="listbox"]').waitFor({ state: "detached", timeout: 30_000 });
  await page.waitForTimeout(1200);
  await idle(page);
}
const featureCount = (page, id) =>
  page.evaluate((id) => {
    const d0 = window.__ontoMap.getSource(id)?._data;
    const d = d0?.geojson ?? d0;
    return d?.features?.length ?? 0;
  }, id);
const firstRunPoint = (page) =>
  page.evaluate(() => {
    const d0 = window.__ontoMap.getSource("ski-reference")?._data;
    const d = d0?.geojson ?? d0;
    const f = d?.features?.find((x) => x.geometry.type.includes("LineString"));
    if (!f) return null;
    const c = f.geometry.type === "LineString" ? f.geometry.coordinates[0] : f.geometry.coordinates[0][0];
    return c;
  });
const panel = (page) => page.locator('aside[aria-label="Ski resort facts"]');
const noOverflow = (loc) => loc.evaluate((el) => [...el.querySelectorAll("*"), el].every((n) => n.scrollWidth <= n.clientWidth + 1 || getComputedStyle(n).overflowX !== "visible" || n.tagName === "svg"));

/* Search ranking */
{
  const page = await open({ width: 1440, height: 900 });
  const input = fields(page).last();
  await input.click();
  await input.pressSequentially("Vail", { delay: 20 });
  const first = page.locator('[role="listbox"] [role="option"]').first();
  await first.waitFor({ timeout: 30_000 });
  await page.waitForTimeout(1500);
  const text = (await first.innerText()).replace(/\s+/g, " ");
  check(/vail/i.test(text) && /ski resort/i.test(text), `"Vail" ranks the resort first: ${text}`);
  await page.keyboard.press("Escape");

  /* Single resort */
  await page.close();
}
{
  const page = await open({ width: 1440, height: 900 });
  await pick(page, fields(page).last(), "Vail", "Epic Pass");
  await page.waitForTimeout(1500);
  check(await panel(page).isVisible(), "panel shows with one resort");
  check((await page.locator('[role="tablist"][aria-label="Resort view"]').count()) === 0, "no tabs with one resort");
  check((await panel(page).getByText("Difficulty, by trail length").count()) === 1, "single view has the difficulty mix");
  check((await featureCount(page, "ski-target")) > 50, `target runs and lifts on the map: ${await featureCount(page, "ski-target")}`);
  check(await noOverflow(panel(page)), "single view has no horizontal overflow");
  await page.screenshot({ path: `${out}/single.png` });
  // Up close, runs and lifts carry their names.
  await page.evaluate(() => window.__ontoMap.jumpTo({ center: [-106.375, 39.615], zoom: 13.5 }));
  await page.waitForTimeout(600);
  await idle(page);
  const names = await page.evaluate(() => {
    const m = window.__ontoMap;
    const q = (id) => m.queryRenderedFeatures({ layers: [id] }).map((f) => f.properties.n);
    return { runs: q("ski-target-run-names"), lifts: q("ski-target-lift-names") };
  });
  check(names.runs.length > 20 && names.lifts.length > 5, `run and lift names up close: ${names.runs.length} runs, ${names.lifts.length} lifts (e.g. ${names.lifts[0]})`);
  await page.screenshot({ path: `${out}/names.png` });

  /* Compare */
  await pick(page, fields(page).first(), "Park City", "Epic Pass");
  await page.waitForTimeout(1500);
  const tabs = page.locator('[role="tablist"][aria-label="Resort view"] [role="tab"]');
  check((await tabs.count()) === 3, `three tabs: ${(await tabs.allInnerTexts()).join(" | ")}`);
  check((await tabs.first().getAttribute("aria-selected")) === "true", "compare tab selected by default");
  const truncated = await tabs.evaluateAll((els) => els.filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent));
  check(truncated.length === 0, `no tab label truncated ${truncated.join(", ")}`);
  check((await panel(page).getByText("Head to head").count()) === 1, "compare view shows head to head");
  check((await featureCount(page, "ski-reference")) > 50, "reference runs on the map");
  check(await noOverflow(panel(page)), "compare view has no horizontal overflow");
  await page.screenshot({ path: `${out}/compare.png` });

  // Arrow keys move between tabs and focus follows.
  await tabs.first().focus();
  await page.keyboard.press("ArrowRight");
  check((await tabs.nth(1).getAttribute("aria-selected")) === "true", "ArrowRight selects the next tab");
  check(await tabs.nth(1).evaluate((e) => e === document.activeElement), "focus follows the selected tab");
  check((await panel(page).getByText("Notable").count()) === 1, "resort tab shows its own view");
  await page.screenshot({ path: `${out}/resort-tab.png` });
  await page.keyboard.press("End");
  check((await tabs.nth(2).getAttribute("aria-selected")) === "true", "End selects the last tab");

  // Units.
  const unitBtn = panel(page).getByRole("button", { name: /^Units:/ });
  const before = await panel(page).innerText();
  await unitBtn.click();
  const after = await panel(page).innerText();
  check(/ ft\b/.test(before) && / m\b/.test(after) && !/ ft\b/.test(after), "units switch from feet to meters");

  // Collapse.
  await panel(page).getByRole("button", { name: /Collapse/ }).click();
  check((await panel(page).getByText("Notable").count()) === 0, "collapse hides the body");
  await panel(page).getByRole("button", { name: /Expand/ }).click();
  check((await panel(page).getByText("Notable").count()) === 1, "expand shows it again");

  // Dragging the reference carries its runs.
  const before0 = await firstRunPoint(page);
  // A resort outline is concave, so search for a pixel that really hits it.
  const center = await page.evaluate(() => {
    const m = window.__ontoMap;
    const c = m.getCanvas();
    const w = c.clientWidth, h = c.clientHeight;
    for (let r = 0; r < Math.max(w, h) / 2; r += 12)
      for (let a = 0; a < 360; a += 20) {
        const x = w / 2 + r * Math.cos((a * Math.PI) / 180);
        const y = h / 2 + r * Math.sin((a * Math.PI) / 180);
        if (m.queryRenderedFeatures([x, y], { layers: ["reference-fill"] }).length) return { x, y };
      }
    return { x: w / 2, y: h / 2 };
  });
  await page.mouse.move(center.x, center.y);
  await page.mouse.down();
  await page.mouse.move(center.x + 140, center.y + 60, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(600);
  const after0 = await firstRunPoint(page);
  check(before0 && after0 && (before0[0] !== after0[0] || before0[1] !== after0[1]), `runs move with the drag ${JSON.stringify(before0)} → ${JSON.stringify(after0)}`);
  await page.screenshot({ path: `${out}/dragged.png` });

  // Focus + rotate carries the runs too.
  await page.mouse.click(center.x + 140, center.y + 60);
  await page.waitForTimeout(400);
  const knob = page.getByRole("slider");
  if (await knob.count()) {
    await knob.focus();
    const r0 = await firstRunPoint(page);
    await page.keyboard.press("Shift+ArrowRight");
    await page.waitForTimeout(400);
    const r1 = await firstRunPoint(page);
    check(r0 && r1 && (r0[0] !== r1[0] || r0[1] !== r1[1]), "runs turn with the rotation");
    await page.screenshot({ path: `${out}/rotated.png` });
  } else check(false, "click on the resort focuses it for rotation");

  // Ordinary places: panel goes away.
  await page.getByRole("button", { name: /reset|start over/i }).first().click().catch(() => {});
  await page.waitForTimeout(800);
  await pick(page, fields(page).last(), "Paris", "France");
  check((await panel(page).count()) === 0, "no panel without a resort");
  await page.close();
}

/* Mobile */
{
  const page = await open({ width: 390, height: 844 });
  await pick(page, fields(page).last(), "Vail", "Epic Pass");
  await pick(page, fields(page).first(), "Park City", "Epic Pass");
  await page.waitForTimeout(1500);
  check((await panel(page).getByText("Head to head").count()) === 0, "mobile panel starts collapsed");
  await page.screenshot({ path: `${out}/mobile-collapsed.png` });
  await panel(page).getByRole("tab", { name: "Compare" }).click();
  check((await panel(page).getByText("Head to head").count()) === 1, "tapping a tab opens it");
  const box = await panel(page).boundingBox();
  check(box && box.height <= 844 * 0.5 + 60, `open mobile panel leaves the map visible (${Math.round(box?.height ?? 0)} px tall)`);
  check(box && box.x >= 0 && box.x + box.width <= 390 && box.y >= 0 && box.y + box.height <= 844, `mobile panel inside the viewport ${JSON.stringify(box)}`);
  check(await noOverflow(panel(page)), "mobile panel has no horizontal overflow");
  check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "page has no horizontal overflow");
  await page.screenshot({ path: `${out}/mobile.png` });
  await page.close();
}

await browser.close();
console.log(failures ? `\n${failures} failure(s)` : "\nall ski checks passed");
process.exit(failures ? 1 : 0);
