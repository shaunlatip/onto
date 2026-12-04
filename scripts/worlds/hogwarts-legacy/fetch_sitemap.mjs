import { writeFileSync } from "node:fs";
const urls = [];
for (let i = 0; i < 18; i++) {
  const r = await fetch(`https://hogwarts.th.gl/sitemap/${i}.xml`, { headers: { "user-agent": "Mozilla/5.0" } });
  const t = await r.text();
  for (const m of t.matchAll(/<loc>([^<]*)<\/loc>/g)) urls.push(decodeURIComponent(m[1]));
}
const en = urls.filter((u) => u.startsWith("https://hogwarts.th.gl/maps/Overland/"));
writeFileSync("/tmp/onto-worlds/hogwarts-legacy/raw/thgl-overland-urls.txt", en.join("\n"));
const types = {};
for (const u of en) {
  const t = u.split("/")[5];
  types[t] = (types[t] || 0) + 1;
}
console.log(urls.length, en.length, types);
