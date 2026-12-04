// QA for compound places (several places on one side of the sentence).
// Builds "See Miami-Dade County and Monroe County on New York and Washington",
// checks the add nudge's hover reveal, the readout's plural sentence and the
// length metric, removal, and the cross-world lock.
//
// Usage: node scripts/qa-compound.mjs [url] [--out=dir]
// Runs in Chromium with software WebGL (SwiftShader), like webgl-review.mjs.
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";

const args = process.argv.slice(2);
const url = args.find((a) => !a.startsWith("--")) ?? "http://localhost:3000";
const out = args.find((a) => a.startsWith("--out="))?.slice(6) ?? "/tmp/onto-compound";
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));

let failures = 0;
const check = (ok, label, detail = "") => {
  console.log(`${ok ? "✓" : "✗"} ${label}${detail ? `  (${detail})` : ""}`);
  if (!ok) failures++;
};

async function pick(input, query, match) {
  await input.click();
  await input.pressSequentially(query, { delay: 30 });
  const opt = page.locator('[role="listbox"] [role="option"]:not([aria-disabled])', {
    hasText: match ?? query,
  });
  await opt.first().waitFor({ timeout: 25_000 });
  await opt.first().click();
  await page.locator('[role="listbox"]').waitFor({ state: "detached", timeout: 30_000 });
  await page.waitForTimeout(400);
}

// Every place on screen must have its own color: on the map (each part's fill)
// and in the composer (each name's ink).
async function colorsOnScreen() {
  const map = await page.evaluate(() => {
    const m = window.__ontoMap;
    const fills = [];
    for (const id of ["reference", "target"]) {
      const d0 = m.getSource(id)?._data;
      const d = d0?.geojson ?? d0;
      for (const f of d?.features ?? []) if (f.properties?.role === "fill") fills.push(f.properties.fill);
    }
    return fills;
  });
  const names = await page
    .locator("[data-composer] button[data-part]")
    .evaluateAll((els) => els.map((e) => getComputedStyle(e).color));
  return { map, names };
}
const allDistinct = (xs) => new Set(xs).size === xs.length;

const norm = (s) => s.replace(/\s+/g, " ").trim();
const sentence = async () => norm(await page.locator("[data-composer]").innerText());
const readoutText = async () =>
  norm(await page.locator("main p:visible").filter({ hasText: " the " }).first().innerText());

await page.goto(url, { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => !!window.__ontoMap, { timeout: 30_000 });

const fields = () => page.locator('[data-composer] input[role="combobox"]');
await pick(fields().first(), "Miami-Dade", "Miami-Dade");

// Add nudge: hidden at rest, revealed by hovering the side.
const add = page.locator("button[data-add]").first();
const restOpacity = await add.evaluate((b) => getComputedStyle(b).opacity);
const widthOf = () => page.locator("[data-composer]").evaluate((c) => c.getBoundingClientRect().width);
const restWidth = await widthOf();
await page.screenshot({ path: `${out}/0-rest.png`, clip: { x: 320, y: 0, width: 800, height: 120 } });
await page.locator("[data-composer] button[data-part]").first().hover();
// Hover intent: still hidden 60 ms in.
await page.waitForTimeout(60);
const earlyOpacity = Number(await add.evaluate((b) => getComputedStyle(b).opacity));
await page.waitForTimeout(450);
const hoverOpacity = await add.evaluate((b) => getComputedStyle(b).opacity);
const hoverWidth = await widthOf();
check(restOpacity === "0" && hoverOpacity === "1", "add nudge: hidden at rest, shown on hover", `${restOpacity} → ${hoverOpacity}`);
check(earlyOpacity < 0.2, "add nudge: waits for hover intent", `opacity ${earlyOpacity.toFixed(2)} at 60 ms`);
check(Math.abs(hoverWidth - restWidth) < 0.5, "add nudge: no layout shift", `${restWidth.toFixed(1)} → ${hoverWidth.toFixed(1)} px`);
const mask = await page.locator("[data-composer] button[data-part]").first().evaluate((b) => getComputedStyle(b).maskPosition);
console.log(`  name mask-position on hover: ${mask}`);
await page.screenshot({ path: `${out}/1-hover-nudge.png`, clip: { x: 320, y: 0, width: 800, height: 120 } });

await add.click();
const addField = page.locator('input[aria-label="Add another place"]');
check(await addField.isVisible(), "add: opens a field at the end of the list");
await page.screenshot({ path: `${out}/2-add-field.png`, clip: { x: 320, y: 0, width: 800, height: 120 } });
await pick(addField, "Monroe County, Florida", "Florida");
check(/Miami-Dade County and Monroe County/.test(await sentence()), "sentence lists both", await sentence());

// Target side: two places that aren't adjacent.
await pick(fields().first(), "New York City", "New York");
await page.locator("[data-composer] button[data-part]").last().hover();
await page.locator("button[data-add]").last().click();
await pick(page.locator('input[aria-label="Add another place"]'), "Washington, DC", "Washington");
await page.waitForFunction(() => window.__ontoMapIdle === true, { timeout: 30_000 }).catch(() => {});
await page.waitForTimeout(800);
const s = await sentence();
check(/Monroe County on New York.*and.*Washington/.test(s), "both sides compound", s);
let c = await colorsOnScreen();
check(c.map.length === 4 && allDistinct(c.map), "map: four places, four colors", c.map.join(" "));
check(c.names.length === 4 && allDistinct(c.names), "composer: four names, four colors", c.names.join(" "));

let rd = await readoutText();
check(/ are /.test(rd), "readout: plural verb", rd);
await page.screenshot({ path: `${out}/3-compound-size.png` });

// Cycle to length.
await page.locator("main button[title='Switch metric']:visible").first().click();
await page.waitForTimeout(300);
rd = await readoutText();
check(/length/.test(rd), "metric cycles to length", rd);
const nums = [...rd.matchAll(/([\d,.]+)\s*km/g)].map((m) => Number(m[1].replace(/,/g, "")));
console.log(`  lengths: ${nums.join(" km vs ")} km`);
// Miami-Dade + Monroe (Keys) runs ~250-330 km; NYC to DC is ~330-380 km corner to corner.
check(nums[0] > 200 && nums[0] < 400, "Miami-Dade + Monroe length is plausible", `${nums[0]} km`);
check(nums[1] > 300 && nums[1] < 420, "New York + Washington length is plausible", `${nums[1]} km`);
await page.screenshot({ path: `${out}/4-compound-length.png` });

// Remove: edit Monroe County, clear the text, the menu offers removal.
await page.locator("[data-composer] button[data-part]", { hasText: "Monroe County" }).click();
await page.locator("[data-composer] input[role=combobox]").first().waitFor();
await page.waitForTimeout(150);
await page.keyboard.press("Backspace");
const remove = page.locator('[role="option"]', { hasText: "Remove Monroe County" });
check(await remove.isVisible(), "remove: clearing a part offers Remove");
await page.screenshot({ path: `${out}/5-remove.png`, clip: { x: 320, y: 0, width: 800, height: 220 } });
await remove.click();
await page.waitForTimeout(400);
check(!/Monroe/.test(await sentence()), "remove: part leaves the sentence", await sentence());
check(await page.evaluate(() => document.activeElement !== document.body), "remove: focus stays in the composer");

// Five is the cap: the nudge disappears at five.
const side = page.locator("[data-composer] button[data-part]").first();
for (const q of ["Broward County", "Palm Beach County", "Collier County", "Lee County"]) {
  await side.hover();
  await page.locator("button[data-add]").first().click();
  await pick(page.locator('input[aria-label="Add another place"]'), q, q.split(" ")[0]);
}
const parts = await page.locator("[data-composer] > span").first().locator("button[data-part]").count();
check(parts === 5, "five places on one side", String(parts));
c = await colorsOnScreen();
check(c.map.length === 7 && allDistinct(c.map), "map: seven places, seven colors", c.map.join(" "));
check(allDistinct(c.names), "composer: every name its own color", c.names.join(" "));
check((await page.locator("[data-composer] > span").first().locator("button[data-add]").count()) === 0, "no add nudge at five");
const box = await page.locator("[data-composer]").boundingBox();
check(box.x > 200 && box.x + box.width < 1240, "long list wraps inside the side controls", `${Math.round(box.x)}–${Math.round(box.x + box.width)}`);
await page.screenshot({ path: `${out}/6-five-parts.png` });

// Narrow viewport: the long sentence still fits.
await page.setViewportSize({ width: 390, height: 844 });
await page.waitForTimeout(600);
const overflow = await page.evaluate(() => {
  const c = document.querySelector("[data-composer]");
  const r = c.getBoundingClientRect();
  return { left: r.left, right: r.right, vw: innerWidth, scroll: document.documentElement.scrollWidth };
});
check(overflow.left >= 0 && overflow.right <= overflow.vw && overflow.scroll <= overflow.vw, "mobile: composer inside viewport", JSON.stringify(overflow));
await page.screenshot({ path: `${out}/7-mobile.png` });

if (errors.length) console.log(`\npage errors:\n  ${errors.slice(0, 10).join("\n  ")}`);
await browser.close();
console.log(failures ? `\n${failures} check(s) failed` : "\nall checks passed");
process.exit(failures ? 1 : 0);
