// QA for fictional worlds. For every world in public/data/worlds/index.json:
// pick it from the empty field's "Fictional worlds" suggestions, check the map
// switched to the world's own flat style (no globe toggle, world layers, the
// camera framing the world), lay a real place on it, and check the readout's
// area matches the index (the app's geodesic area vs the build's).
// Then: a fictional place on a real one, and the cross-world lock.
//
// Usage: node scripts/qa-worlds.mjs [url] [--out=dir] [--only=id,id] [--real=Manhattan]
import { mkdirSync, readFileSync } from "node:fs";
import { chromium } from "playwright";

const args = process.argv.slice(2);
const url = args.find((a) => !a.startsWith("--")) ?? "http://localhost:3000";
const out = args.find((a) => a.startsWith("--out="))?.slice(6) ?? "/tmp/onto-worlds-qa";
const only = args.find((a) => a.startsWith("--only="))?.slice(7).split(",");
const real = args.find((a) => a.startsWith("--real="))?.slice(7) ?? "Manhattan";
mkdirSync(out, { recursive: true });

const index = JSON.parse(readFileSync("public/data/worlds/index.json", "utf8"));
const worlds = index.worlds.filter((w) => !only || only.includes(w.id));

const browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));

let failures = 0;
const check = (ok, label, detail = "") => {
  console.log(`${ok ? "✓" : "✗"} ${label}${detail ? `  (${detail})` : ""}`);
  if (!ok) failures++;
};
const norm = (s) => s.replace(/\s+/g, " ").trim();
// Whole-word franchise match: "GTA V" must not pick "GTA VI".
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const worldOption = (w) => new RegExp(`${esc(w.name)}.*${esc(w.franchiseShort)}(?!\\w)`);
const settle = () =>
  page
    .waitForFunction(() => window.__ontoMapIdle === true, { timeout: 30_000 })
    .catch(() => {})
    .then(() => page.waitForTimeout(500));

async function pickFrom(input, query, match) {
  await input.click();
  if (query) await input.pressSequentially(query, { delay: 25 });
  const opt = page.locator('[role="listbox"] [role="option"]:not([aria-disabled])', { hasText: match });
  await opt.first().waitFor({ timeout: 25_000 });
  await opt.first().click();
  await page.locator('[role="listbox"]').waitFor({ state: "detached", timeout: 30_000 });
}

const readoutText = async () =>
  norm(await page.locator("main p:visible").filter({ hasText: " the " }).first().innerText());
const mapState = () =>
  page.evaluate(() => {
    const m = window.__ontoMap;
    const s = m.getStyle();
    const b = m.getBounds();
    return {
      layers: s.layers.map((l) => l.id),
      projection: m.getProjection?.()?.type ?? "mercator",
      bounds: [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()],
      globeToggle: !!document.querySelector('button[aria-label="Globe"], button[aria-label="Flat map"]'),
    };
  });

console.log(`→ ${url}  (${worlds.length} worlds)\n`);

for (const w of worlds) {
  console.log(`\n${w.name} — ${w.franchise}`);
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => !!window.__ontoMap, { timeout: 30_000 });
  const fields = page.locator('[data-composer] input[role="combobox"]');

  // Target: the world, from the suggestions an empty field offers.
  const target = fields.last();
  await target.click();
  const header = page.locator('[role="listbox"]', { hasText: "Fictional worlds" });
  check(await header.isVisible().catch(() => false) || (await header.waitFor({ timeout: 5000 }).then(() => true).catch(() => false)), "empty field suggests fictional worlds");
  await pickFrom(target, "", worldOption(w));
  await settle();

  const st = await mapState();
  check(st.layers.includes("land") && st.layers.includes("sea"), "map shows the world's own style");
  check(!st.layers.some((l) => /^water$|road_/.test(l)), "real basemap layers are gone");
  check(!st.globeToggle, "globe toggle hidden");
  check(st.projection === "mercator", "flat map", st.projection);
  const [bw, bs, be, bn] = w.bbox;
  const inView = st.bounds[0] <= bw + 1e-6 && st.bounds[2] >= be - 1e-6 && st.bounds[1] <= bs + 1e-6 && st.bounds[3] >= bn - 1e-6;
  check(inView, "camera frames the whole world");
  const labels = await page.evaluate(() =>
    window.__ontoMap.queryRenderedFeatures().filter((f) => f.layer.id.startsWith("label-")).length,
  );
  check(labels >= 5, "labels render", `${labels} on screen`);
  await page.screenshot({ path: `${out}/${w.id}-world.png` });

  // Reference: a real place laid onto the world.
  await pickFrom(fields.first(), real, real);
  await settle();
  const rd = await readoutText();
  const m = rd.match(/([\d,.]+)\s*km² to ([\d,.]+)\s*km²/);
  const shown = m ? Number(m[2].replace(/,/g, "")) : NaN;
  const rel = Math.abs(shown - w.landKm2) / w.landKm2;
  check(rel < 0.03, "readout area matches the build", `${shown} vs ${w.landKm2} km²`);
  check((await mapState()).layers.includes("land"), "still on the world map with a real overlay");
  console.log(`  ${rd}`);
  await page.screenshot({ path: `${out}/${w.id}-with-${real.toLowerCase().replace(/\W+/g, "-")}.png` });
}

// A fictional place on a real one: real basemap, flat by default, globe allowed.
if (worlds.length) {
  const w = worlds[0];
  console.log(`\nfictional on real: ${w.name} on Florida`);
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => !!window.__ontoMap, { timeout: 30_000 });
  const fields = page.locator('[data-composer] input[role="combobox"]');
  await pickFrom(fields.last(), "Florida", "Florida");
  await settle();
  await pickFrom(fields.first(), "", worldOption(w));
  await settle();
  const st = await mapState();
  check(!st.layers.includes("land") || st.layers.includes("water"), "real basemap under a fictional outline");
  // A continent-sized world (over 2,500 km) opens on the globe over a real
  // place, so Mercator doesn't stretch its north; a small one stays flat.
  const big = Math.max(...(w.extentKm ?? [0])) > 2500;
  check(
    st.projection === (big ? "globe" : "mercator"),
    `fictional pick defaults to ${big ? "the globe (continent-sized)" : "flat"}`,
    st.projection,
  );
  check(st.globeToggle, "globe toggle available over a real place");
  console.log(`  ${await readoutText()}`);
  await page.screenshot({ path: `${out}/fictional-on-real.png` });

  // Cross-world lock: the target side holds Florida; a fictional add is blocked.
  await page.locator("[data-composer] button[data-part]").last().hover();
  await page.locator("button[data-add]").last().click();
  const add = page.locator('input[aria-label="Add another place"]');
  await add.click();
  await add.pressSequentially(w.name, { delay: 25 });
  const blocked = page.locator('[role="option"][aria-disabled="true"]', { hasText: "Can't combine with real places" });
  check(await blocked.first().waitFor({ timeout: 8000 }).then(() => true).catch(() => false), "cross-world add is blocked with a reason");
  await page.screenshot({ path: `${out}/cross-world-lock.png`, clip: { x: 300, y: 0, width: 840, height: 520 } });
}

if (errors.length) console.log(`\npage errors:\n  ${errors.slice(0, 10).join("\n  ")}`);
await browser.close();
console.log(failures ? `\n${failures} check(s) failed` : "\nall checks passed");
process.exit(failures ? 1 : 0);
