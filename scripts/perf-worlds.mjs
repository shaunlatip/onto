// Performance probe for fictional worlds and compound places, run against a
// production server (`pnpm build`, `pnpm start`). Per world: bytes over the
// wire and parsed, time from pick to the map going idle, and main-thread long
// tasks (>50 ms) in that window. Plus the cold load (does anything world-
// related ship before the user asks?) and a 5-part compound side.
//
// SwiftShader renders on the CPU, so idle times are pessimistic; long tasks are
// main-thread JS and comparable across runs.
//
// Usage: node scripts/perf-worlds.mjs [url] [--only=id,id]
import { readFileSync } from "node:fs";
import { chromium } from "playwright";

const args = process.argv.slice(2);
const url = args.find((a) => !a.startsWith("--")) ?? "http://localhost:3100";
const only = args.find((a) => a.startsWith("--only="))?.slice(7).split(",");
const index = JSON.parse(readFileSync("public/data/worlds/index.json", "utf8"));
const worlds = index.worlds.filter((w) => !only || only.includes(w.id));
const skipWorlds = args.includes("--skip-worlds");
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const worldOption = (w) => new RegExp(`${esc(w.name)}.*${esc(w.franchiseShort)}(?!\\w)`);
const kb = (n) => `${Math.round(n / 1024)} KB`;

const browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.addInitScript(() => {
  window.__longTasks = [];
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) window.__longTasks.push({ start: e.startTime, dur: e.duration });
  }).observe({ type: "longtask", buffered: true });
});

// The flag is still true from before a change: wait for the map to start
// working (it may never, if nothing moved), then for it to settle.
const idle = async () => {
  await page.waitForFunction(() => window.__ontoMapIdle === false, { timeout: 1500 }).catch(() => {});
  await page.waitForFunction(() => window.__ontoMapIdle === true, { timeout: 60_000 }).catch(() => {});
};
const now = () => page.evaluate(() => performance.now());
const tasksSince = (t) =>
  page.evaluate((t0) => window.__longTasks.filter((e) => e.start >= t0).map((e) => Math.round(e.dur)), t);
const resources = (re) =>
  page.evaluate(
    (src) =>
      performance
        .getEntriesByType("resource")
        .filter((r) => new RegExp(src).test(r.name))
        .map((r) => ({ name: r.name.split("/").pop(), transfer: r.transferSize, decoded: r.decodedBodySize, ms: Math.round(r.duration) })),
    re.source,
  );

async function pick(input, query, match) {
  await input.click();
  if (query) await input.pressSequentially(query, { delay: 20 });
  const opt = page.locator('[role="listbox"] [role="option"]:not([aria-disabled])', { hasText: match });
  await opt.first().waitFor({ timeout: 25_000 });
  const t0 = await now();
  await opt.first().click();
  await page.locator('[role="listbox"]').waitFor({ state: "detached", timeout: 30_000 });
  await idle();
  return t0;
}

// Cold load.
await page.goto(url, { waitUntil: "load" });
await page.waitForFunction(() => !!window.__ontoMap, { timeout: 30_000 });
await idle();
const js = await resources(/\.js(\?|$)/);
const cold = await resources(/worlds\//);
console.log(`cold load: ${js.length} JS files, ${kb(js.reduce((n, r) => n + r.transfer, 0))} transferred, ${kb(js.reduce((n, r) => n + r.decoded, 0))} decoded`);
console.log(`cold load world data: ${cold.length ? cold.map((r) => r.name).join(", ") : "none"}`);

const fields = () => page.locator('[data-composer] input[role="combobox"]');
await fields().last().click();
await page.waitForTimeout(800);
const idx = await resources(/worlds\/index\.json/);
console.log(`on focus: ${idx.map((r) => `${r.name} ${kb(r.transfer)} over the wire, ${kb(r.decoded)} parsed`).join("; ")}\n`);

console.log("world                 wire     parsed   pick→idle  long tasks (ms)   + Manhattan  long tasks");
for (const w of skipWorlds ? [] : worlds) {
  await page.goto(url, { waitUntil: "load" });
  await page.waitForFunction(() => !!window.__ontoMap, { timeout: 30_000 });
  await idle();
  const t0 = await pick(fields().last(), "", worldOption(w));
  const t1 = await now();
  const [res] = await resources(new RegExp(`worlds/${w.id}\\.json`));
  const lt = await tasksSince(t0);
  const t2 = await pick(fields().first(), "Manhattan", "Manhattan");
  const t3 = await now();
  const lt2 = await tasksSince(t2);
  // Long tasks: count, and the largest. SwiftShader's CPU-rendered frames
  // show up as a run of ~50 ms tasks.
  const lts = (a) => (a.length ? `${a.length}× max ${Math.max(...a)}` : "-");
  console.log(
    `${w.id.padEnd(22)}${kb(res?.transfer ?? 0).padEnd(9)}${kb(res?.decoded ?? 0).padEnd(9)}${`${Math.round(t1 - t0)} ms`.padEnd(11)}${lts(lt).padEnd(18)}${`${Math.round(t3 - t2)} ms`.padEnd(13)}${lts(lt2)}`,
  );
}

// Back to a real basemap after a world.
{
  const w = worlds[0];
  await page.goto(url, { waitUntil: "load" });
  await page.waitForFunction(() => !!window.__ontoMap, { timeout: 30_000 });
  await idle();
  await pick(fields().last(), "", worldOption(w));
  // Clicking the world's name swaps it for a focused search field.
  await page.locator("[data-composer] button[data-part]").last().click();
  await page.waitForTimeout(300);
  await page.keyboard.type("Florida", { delay: 20 });
  const opt = page.locator('[role="listbox"] [role="option"]', { hasText: "United States" });
  await opt.first().waitFor({ timeout: 25_000 });
  const t0 = await now();
  await opt.first().click();
  await idle();
  const t1 = await now();
  console.log(`\nworld → real basemap: ${Math.round(t1 - t0)} ms to idle, long tasks ${(await tasksSince(t0)).join(",") || "-"}`);
}

// Compound: five counties on one side; long tasks per add.
{
  await page.goto(url, { waitUntil: "load" });
  await page.waitForFunction(() => !!window.__ontoMap, { timeout: 30_000 });
  await idle();
  await pick(fields().last(), "New York City", "New York");
  const counties = ["Miami-Dade County", "Monroe County, Florida", "Broward County", "Palm Beach County", "Collier County"];
  await pick(fields().first(), counties[0], "Miami-Dade");
  const per = [];
  for (const c of counties.slice(1)) {
    await page.locator("[data-composer] button[data-part]").first().hover();
    await page.locator("button[data-add]").first().click();
    const add = page.locator('input[aria-label="Add another place"]');
    const t0 = await pick(add, c, c.split(",")[0]);
    per.push(`${Math.round((await now()) - t0)} ms [${(await tasksSince(t0)).join(",") || "-"}]`);
  }
  console.log(`compound adds (parts 2-5), pick→idle [long tasks]: ${per.join("  ")}`);
}

await browser.close();
