// Original locations QA: the map-settings kebab turns on a mode where both
// places sit where they really are, the camera fits both, X can't be dragged,
// the sentence says "with", the share link carries it, and turning it off puts
// X back where it was. Also checks the mobile menu row, the unavailable case
// (a fictional place beside a real one) and Olympic Valley's double blacks.
// node scripts/qa-original-locations.mjs [url] [outDir]
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";

const url = process.argv[2] ?? "http://localhost:4748";
const out = process.argv[3] ?? ".context/qa/original";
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
  await page
    .waitForFunction(() => {
      const d0 = window.__ontoMap.getSource("reference")?._data;
      return ((d0?.geojson ?? d0)?.features?.length ?? 0) > 0;
    }, { timeout: 60_000 })
    .catch(() => {});
  await page.waitForTimeout(1500);
  await idle(page);
  return page;
}
async function idle(page) {
  await page.waitForFunction(() => window.__ontoMapIdle === false, { timeout: 2000 }).catch(() => {});
  await page.waitForFunction(() => window.__ontoMapIdle === true, { timeout: 60_000 }).catch(() => {});
}

/** The sentence, each side's bounding box, and the camera's bounds. */
const state = (page) =>
  page.evaluate(() => {
    const m = window.__ontoMap;
    const box = (id) => {
      const d0 = m.getSource(id)?._data;
      const d = d0?.geojson ?? d0;
      let w = 180, s = 90, e = -180, n = -90;
      const walk = (c) => {
        if (typeof c[0] === "number") {
          w = Math.min(w, c[0]); e = Math.max(e, c[0]);
          s = Math.min(s, c[1]); n = Math.max(n, c[1]);
        } else c.forEach(walk);
      };
      for (const f of d?.features ?? []) if (f.properties.role === "fill") walk(f.geometry.coordinates);
      return [w, s, e, n].map((v) => Math.round(v * 1000) / 1000);
    };
    const b = m.getBounds();
    return {
      sentence: document.querySelector("[data-composer]")?.textContent?.replace(/\s+/g, " ").trim(),
      reference: box("reference"),
      target: box("target"),
      view: [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()].map((v) => Math.round(v * 1000) / 1000),
      handle: !!document.querySelector('[role="slider"]'),
    };
  });
const inside = (box, view) =>
  box[0] >= view[0] && box[1] >= view[1] && box[2] <= view[2] && box[3] <= view[3];

const settings = (page) => page.getByRole("button", { name: "Map settings" });
const toggle = (page) => page.getByRole("switch", { name: "Original locations" });

/* Desktop: Olympic Valley with Alpine Meadows */
let link;
{
  const page = await open(`${url}/?x=ski-fa7bea0b&y=ski-01fc9176`);
  const off = await state(page);
  check(/ on /.test(off.sentence), `overlay sentence says "on" (${off.sentence})`);

  // The kebab sits at the foot of the right column.
  const kb = await settings(page).boundingBox();
  const fb = await page.getByRole("button", { name: /fullscreen/i }).boundingBox();
  check(kb && fb && kb.y > fb.y && Math.abs(kb.x - fb.x) < 1, `kebab below fullscreen (${kb?.y} vs ${fb?.y})`);
  check((await settings(page).getAttribute("aria-expanded")) === "false", "kebab starts closed");

  // Keyboard open: focus lands on the switch; Escape closes and returns focus.
  await settings(page).focus();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(250);
  check((await settings(page).getAttribute("aria-expanded")) === "true", "kebab opens");
  check(await toggle(page).evaluate((el) => el === document.activeElement), "focus moves to the switch");
  check((await toggle(page).getAttribute("aria-checked")) === "false", "switch starts off");
  await page.screenshot({ path: `${out}/desktop-menu-off.png` });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(250);
  check((await toggle(page).count()) === 0, "Escape closes the menu");
  check(await settings(page).evaluate((el) => el === document.activeElement), "focus returns to the kebab");

  // Turn it on.
  await settings(page).click();
  await toggle(page).click();
  await page.waitForTimeout(1500);
  await idle(page);
  const on = await state(page);
  check((await toggle(page).getAttribute("aria-checked")) === "true", "switch reads on");
  check(/ with /.test(on.sentence) && !/ on /.test(on.sentence), `sentence says "with" (${on.sentence})`);
  check(on.reference[0] < -120.2 && on.reference[2] > -120.3 && on.reference[1] > 39.17, `Olympic Valley at home ${JSON.stringify(on.reference)}`);
  check(JSON.stringify(on.target) === JSON.stringify(off.target), "Alpine Meadows unmoved");
  check(JSON.stringify(on.reference) !== JSON.stringify(off.reference), "X moved off Y to its own place");
  check(inside(on.reference, on.view) && inside(on.target, on.view), `camera fits both ${JSON.stringify(on.view)}`);
  check(!on.handle, "no rotate handle while pinned");
  await page.screenshot({ path: `${out}/desktop-on-menu.png` });

  // Outside click closes; the map shows both side by side.
  await page.mouse.click(720, 450);
  await page.waitForTimeout(300);
  check((await toggle(page).count()) === 0, "outside click closes the menu");
  await page.screenshot({ path: `${out}/desktop-on.png` });

  // X can't be dragged: press on it and move; it stays put.
  const hit = await page.evaluate(() => {
    const m = window.__ontoMap;
    const c = m.getCanvas();
    for (let y = 120; y < c.clientHeight - 120; y += 10)
      for (let x = 200; x < c.clientWidth - 200; x += 10)
        if (m.queryRenderedFeatures([x, y], { layers: ["reference-fill"] }).length) return { x, y };
    return null;
  });
  check(!!hit, "found Olympic Valley on screen");
  if (hit) {
    const cursor = await page.evaluate(() => window.__ontoMap.getCanvas().style.cursor);
    await page.mouse.move(hit.x, hit.y);
    await page.mouse.down();
    await page.mouse.move(hit.x + 80, hit.y + 40, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(800);
    await idle(page);
    const dragged = await state(page);
    check(JSON.stringify(dragged.reference) === JSON.stringify(on.reference), `X stays put when dragged (cursor was "${cursor}")`);
  }

  // Share keeps it.
  await page.getByRole("button", { name: "Share link to this comparison" }).click();
  await page.waitForTimeout(300);
  link = await page.evaluate(() => navigator.clipboard.readText());
  check(/[?&]original=1\b/.test(link), `link carries original=1 (${link})`);

  // Turning it off puts X back over Y.
  await settings(page).click();
  await toggle(page).click();
  await page.waitForTimeout(1500);
  await idle(page);
  const back = await state(page);
  check(/ on /.test(back.sentence), `sentence back to "on" (${back.sentence})`);
  check(JSON.stringify(back.reference) === JSON.stringify(off.reference), "X back where it was");
  await page.keyboard.press("Escape");

  // Off again: the link has no original flag.
  await page.getByRole("button", { name: "Share link to this comparison" }).click();
  await page.waitForTimeout(300);
  const plain = await page.evaluate(() => navigator.clipboard.readText());
  check(!/original=/.test(plain), `link without the setting has no flag (${plain})`);

  // Ski panel: Olympic Valley now has double blacks.
  const panel = page.locator('aside[aria-label="Ski resort facts"]');
  await panel.getByRole("tab", { name: /Olympic Valley/ }).click().catch(() => {});
  await page.waitForTimeout(300);
  const panelText = (await panel.textContent()) ?? "";
  check(/Double black/.test(panelText), "ski panel lists double blacks for Olympic Valley");
  await panel.screenshot({ path: `${out}/ski-panel-olympic-valley.png` });
  const expert = await page.evaluate(() => {
    const d0 = window.__ontoMap.getSource("ski-reference")?._data;
    const d = d0?.geojson ?? d0;
    return (d?.features ?? []).filter((f) => f.properties.kind === "run" && ["Funnel", "Dead Tree", "The Slot"].includes(f.properties.n)).length;
  });
  check(expert >= 3, `re-rated runs are on the map (${expert} features)`);
}

/* The shared link opens with the setting on */
{
  const page = await open(link);
  const s = await state(page);
  check(/ with /.test(s.sentence), `opened link says "with" (${s.sentence})`);
  check(inside(s.reference, s.view) && inside(s.target, s.view), "opened link fits both");
  check(new URL(page.url()).search === "", "address bar cleaned");
  await settings(page).click();
  check((await toggle(page).getAttribute("aria-checked")) === "true", "opened link shows the switch on");
  await page.screenshot({ path: `${out}/shared-open.png` });
}

/* Mobile: the row in the bottom-bar menu */
{
  const page = await open(`${url}/?x=ski-fa7bea0b&y=ski-01fc9176`, { width: 390, height: 844 }, true);
  await page.waitForTimeout(1000);
  await page.getByRole("button", { name: "Menu", exact: true }).tap();
  await page.waitForTimeout(300);
  const row = toggle(page);
  check(await row.isVisible(), "mobile menu has the switch");
  await page.screenshot({ path: `${out}/mobile-menu.png` });
  await row.tap();
  await page.waitForTimeout(1500);
  await idle(page);
  const s = await state(page);
  check(/ with /.test(s.sentence), `mobile sentence says "with" (${s.sentence})`);
  check(inside(s.reference, s.view) && inside(s.target, s.view), "mobile camera fits both");
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
  check(overflow, "no sideways scroll at 390");
  check((await toggle(page).count()) === 0, "mobile menu closes after the toggle");
  await page.screenshot({ path: `${out}/mobile-on.png` });
  await page.getByRole("button", { name: "Menu", exact: true }).tap();
  await page.waitForTimeout(300);
  check((await toggle(page).getAttribute("aria-checked")) === "true", "mobile switch reads on");
  await page.screenshot({ path: `${out}/mobile-menu-on.png` });
}

/* Unavailable: a fictional place beside a real one */
{
  const page = await open(`${url}/?x=got-known-world/westeros&y=region-New%20England&original=1`);
  const s = await state(page);
  check(/ on /.test(s.sentence), `different maps stay as an overlay (${s.sentence})`);
  await settings(page).click();
  const hint = await toggle(page).evaluate((el) => document.getElementById(el.getAttribute("aria-describedby"))?.textContent);
  check(hint === "Needs both places on the same map", `switch explains why (${hint})`);
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${out}/unavailable.png` });
}

await browser.close();
console.log(failures ? `\n${failures} failed` : "\nall passed");
process.exit(failures ? 1 : 0);
