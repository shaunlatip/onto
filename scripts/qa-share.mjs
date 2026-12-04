// Share link QA: the button appears only with a comparison, copies a link,
// and that link reopens the same places, placement, turn and view, then
// leaves a clean address bar. Covers live OSM places, ski resorts, curated
// regions, metros and fictional places, plus the mobile kebab.
// node scripts/qa-share.mjs [url] [outDir]
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";

const url = process.argv[2] ?? "http://localhost:4748";
const out = process.argv[3] ?? ".context/qa/share";
mkdirSync(out, { recursive: true });

let failures = 0;
const check = (ok, msg) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${msg}`);
  if (!ok) failures++;
};

const browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader"] });
const origin = new URL(url).origin;

async function open(href, viewport = { width: 1440, height: 900 }, mobile = false) {
  const context = await browser.newContext({
    viewport,
    ...(mobile ? { hasTouch: true, isMobile: true } : {}),
  });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  const page = await context.newPage();
  page.on("pageerror", (e) => {
    console.log("pageerror", String(e));
    failures++;
  });
  await page.goto(href, { waitUntil: "load" });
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
const shareBtn = (page) => page.getByRole("button", { name: "Share link to this comparison" });

/** What the map shows: the sentence, each part's first vertex on both sides,
 *  the projection, the basemap and the page background. */
const snapshot = (page) =>
  page.evaluate(() => {
    const m = window.__ontoMap;
    const firsts = (id) => {
      const d0 = m.getSource(id)?._data;
      const d = d0?.geojson ?? d0;
      return (d?.features ?? [])
        .filter((f) => f.properties.role === "fill")
        .map((f) => {
          const c = f.geometry.type === "Polygon" ? f.geometry.coordinates[0][0] : f.geometry.coordinates[0][0][0];
          return c.map((v) => Math.round(v * 100) / 100).join(",");
        });
    };
    return {
      sentence: document.querySelector("[data-composer]")?.textContent?.replace(/\s+/g, " ").trim(),
      // Each part's fill color on the map, X's then Y's.
      colors: ["reference", "target"].flatMap((id) => {
        const d0 = m.getSource(id)?._data;
        const d = d0?.geojson ?? d0;
        return (d?.features ?? []).filter((f) => f.properties.role === "fill").map((f) => f.properties.color ?? f.properties.fill ?? JSON.stringify(f.properties));
      }),
      reference: firsts("reference"),
      target: firsts("target"),
      projection: m.getProjection?.()?.type ?? "unknown",
      style: m.getStyle()?.name ?? "",
      bg: document.querySelector("main")?.className.match(/bg-\[[^\]]+\]/)?.[0],
    };
  });

/** Copy the link from the desktop button and open it in a fresh page. */
async function shareAndReopen(page, label) {
  await shareBtn(page).click();
  await page.waitForTimeout(300);
  const link = await page.evaluate(() => navigator.clipboard.readText());
  check(link.startsWith(`${origin}/?`), `${label}: link copied ${link}`);
  const before = await snapshot(page);
  const again = await open(link);
  // Restored once the target outline is on the map.
  await again
    .waitForFunction(() => {
      const d0 = window.__ontoMap.getSource("target")?._data;
      return ((d0?.geojson ?? d0)?.features?.length ?? 0) > 0;
    }, { timeout: 60_000 })
    .catch(() => {});
  await again.waitForTimeout(1500);
  await idle(again);
  const after = await snapshot(again);
  check(after.sentence === before.sentence, `${label}: same sentence "${after.sentence}"`);
  check(JSON.stringify(after.reference) === JSON.stringify(before.reference), `${label}: X in the same place ${JSON.stringify(after.reference)} vs ${JSON.stringify(before.reference)}`);
  check(JSON.stringify(after.target) === JSON.stringify(before.target), `${label}: same Y outline`);
  check(JSON.stringify(after.colors) === JSON.stringify(before.colors), `${label}: same colors ${JSON.stringify(after.colors)}`);
  check(after.projection === before.projection, `${label}: same projection (${after.projection})`);
  check(after.style === before.style && after.bg === before.bg, `${label}: same basemap and background (${after.style}, ${after.bg})`);
  check(new URL(again.url()).search === "", `${label}: address bar cleaned (${again.url()})`);
  return { link, page: again };
}

/* Live OSM places, dragged, turned and flat */
{
  const page = await open(url);
  check((await shareBtn(page).count()) === 0, "no share button before a comparison");
  await pick(page, fields(page).last(), "France", "France");
  check((await shareBtn(page).count()) === 0, "no share button with one place");
  await pick(page, fields(page).first(), "Texas", "United States");
  await page.waitForTimeout(800);
  check(await shareBtn(page).isVisible(), "share button with a comparison");
  // It sits above the projection toggle, at the top of the column.
  const sb = await shareBtn(page).boundingBox();
  const pb = await page.getByRole("button", { name: "Flat map" }).boundingBox();
  check(sb && pb && sb.y + sb.height < pb.y && Math.abs(sb.x - pb.x) < 1, `share button just above the projection toggle (${sb?.y} vs ${pb?.y})`);

  // Drag X off its landing spot, then turn it 30°.
  const hit = await page.evaluate(() => {
    const m = window.__ontoMap;
    const c = m.getCanvas();
    for (let y = 160; y < c.clientHeight - 160; y += 12)
      for (let x = 200; x < c.clientWidth - 200; x += 12)
        if (m.queryRenderedFeatures([x, y], { layers: ["reference-fill"] }).length) return { x, y };
    return null;
  });
  await page.mouse.move(hit.x, hit.y);
  await page.mouse.down();
  await page.mouse.move(hit.x + 90, hit.y + 40, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(400);
  await page.mouse.click(hit.x + 90, hit.y + 40);
  await page.waitForTimeout(300);
  const knob = page.getByRole("slider");
  await knob.focus();
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Flat map" }).click();
  await page.waitForTimeout(1200);
  await idle(page);

  await shareBtn(page).click();
  await page.waitForTimeout(150);
  const label = page.getByText("Link copied", { exact: true }).first();
  check(await label.isVisible(), "\"Link copied\" shows after a click");
  await page.screenshot({ path: `${out}/copied.png` });
  const btn = await shareBtn(page).boundingBox();
  await page.screenshot({ path: `${out}/copied-crop.png`, clip: { x: btn.x - 140, y: btn.y - 20, width: 200, height: 140 } });
  await page.waitForTimeout(2200);
  check((await page.getByText("Link copied", { exact: true }).count()) === 0, "the confirmation goes away");

  const { link, page: opened } = await shareAndReopen(page, "OSM");
  check(/x=R\d+_[\d.]+@-?[\d.]+,-?[\d.]+,30\b/.test(link), "link carries X's place and its 30° turn");
  check(link.includes("view=flat"), "link carries the flat view");
  await opened.screenshot({ path: `${out}/opened-osm.png` });
  // The rotation came back too: focus X and read the knob.
  const onX = await opened.evaluate(() => {
    const m = window.__ontoMap;
    const c = m.getCanvas();
    for (let y = 160; y < c.clientHeight - 160; y += 12)
      for (let x = 200; x < c.clientWidth - 200; x += 12)
        if (m.queryRenderedFeatures([x, y], { layers: ["reference-fill"] }).length) return { x, y };
    return null;
  });
  await opened.mouse.click(onX.x, onX.y);
  await opened.waitForTimeout(300);
  const turned = await opened.getByRole("slider").getAttribute("aria-valuenow").catch(() => null);
  check(turned === "30", `restored X is turned 30° (${turned})`);
  await opened.context().close();
  await page.context().close();
}

/* Ski resort over a curated region */
{
  const page = await open(url);
  await pick(page, fields(page).last(), "Bay Area", "region");
  await pick(page, fields(page).first(), "Vail", "Epic Pass");
  const { link, page: opened } = await shareAndReopen(page, "ski + region");
  check(/x=ski-/.test(link) && /y=region-/.test(link), "ski and region parts go by id");
  check(await opened.locator('aside[aria-label="Ski resort facts"]').isVisible(), "ski panel comes back");
  await opened.context().close();
  await page.context().close();
}

/* Fictional place over a metro, with two parts on X */
{
  const page = await open(url);
  await pick(page, fields(page).last(), "Boston", "metro");
  await pick(page, fields(page).first(), "Westeros", "Known World");
  const { link, page: opened } = await shareAndReopen(page, "fiction + metro");
  check(/x=got-known-world\/westeros/.test(link) && /y=metro-/.test(link), "fictional and metro parts go by id");
  await opened.screenshot({ path: `${out}/opened-fiction.png` });
  await opened.context().close();
  await page.context().close();
}

/* View presets from the link, and a bad link */
{
  const page = await open(`${url}/?x=ski-does-not-exist&y=R0_1`);
  const dead = page.getByText("Couldn't open that link");
  await dead.waitFor({ timeout: 15_000 }).catch(() => {});
  check(await dead.isVisible(), "a dead link says so");
  check(new URL(page.url()).search === "", "a dead link still cleans the address bar");
  await page.context().close();

  const styled = await open(`${url}/?x=region-New%20England&y=R2202162_15&map=positron&bg=light`);
  await styled.waitForTimeout(5000);
  await idle(styled);
  const s = await snapshot(styled);
  check(/positron/i.test(s.style), `map style from the link (${s.style})`);
  check(s.bg === "bg-[#eef0f2]", `background from the link (${s.bg})`);
  await styled.screenshot({ path: `${out}/opened-styled.png` });
  await styled.context().close();
}

/* Mobile: the kebab has a share row that uses the share sheet */
{
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await context.addInitScript(() => {
    navigator.share = async (d) => {
      window.__shared = d;
    };
  });
  const page = await context.newPage();
  page.on("pageerror", (e) => {
    console.log("pageerror", String(e));
    failures++;
  });
  await page.goto(url, { waitUntil: "load" });
  await page.waitForFunction(() => !!window.__ontoMap, { timeout: 60_000 });
  await pick(page, fields(page).last(), "France", "France");
  await pick(page, fields(page).first(), "Texas", "United States");
  // The bar grows into the readout pill first; tap once it has settled.
  await page.waitForTimeout(1000);
  await page.getByRole("button", { name: "Menu", exact: true }).click();
  const row = page.getByRole("button", { name: /Share link/ });
  await row.waitFor({ timeout: 5000 }).catch(() => {});
  check(await row.isVisible(), "mobile menu has a share row");
  await page.screenshot({ path: `${out}/mobile-menu.png` });
  await row.click();
  await page.waitForTimeout(300);
  const shared = await page.evaluate(() => window.__shared?.url ?? null);
  check(!!shared && shared.includes("x=R"), `share sheet gets the link (${shared})`);
  check(await page.getByRole("button", { name: "Link shared" }).isVisible(), "row confirms the share");
  check((await page.getByRole("status").filter({ hasText: "Link shared" }).count()) === 1, "and announces it");
  await page.screenshot({ path: `${out}/mobile-shared.png` });
  await context.close();
}

await browser.close();
console.log(failures ? `\n${failures} failure(s)` : "\nall share checks passed");
process.exit(failures ? 1 : 0);
