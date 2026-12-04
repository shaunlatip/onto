"use client";

import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { Glass } from "@/components/Glass";
import { ScrollArea } from "@/components/ui/scroll-area";
import type { SpanColor } from "@/lib/colors";
import {
  difficultyMix,
  liftGroups,
  loadedResort,
  passLabel,
  type Grade,
  type MixRow,
  type Resort,
} from "@/lib/ski";
import type { Place } from "@/lib/types";
import { cn } from "@/lib/utils";

/* ------------------------------------------------------------------------ */
/* Units                                                                     */

type Units = "metric" | "imperial";
const FT_PER_M = 3.28084;
const MI_PER_KM = 0.621371;
const ACRES_PER_KM2 = 247.105;

const int = (n: number) => Math.round(n).toLocaleString("en-US");
const height = (m: number | null, u: Units) =>
  m == null ? "–" : u === "imperial" ? `${int(m * FT_PER_M)} ft` : `${int(m)} m`;
const length = (km: number | null | undefined, u: Units) => {
  if (km == null) return "–";
  const v = u === "imperial" ? km * MI_PER_KM : km;
  return `${v < 10 ? v.toFixed(1) : int(v)} ${u === "imperial" ? "mi" : "km"}`;
};
const surface = (km2: number | null, u: Units) =>
  km2 == null ? "–" : u === "imperial" ? `${int(km2 * ACRES_PER_KM2)} acres` : `${km2 < 10 ? km2.toFixed(1) : int(km2)} km²`;
const count = (n: number | null) => (n == null ? "–" : int(n));
const pct = (n: number | null) => (n == null ? "–" : `${Math.round(n * 100)}%`);
/** A grade's share of trail length; a sliver reads "<1%", never "0%". */
const sharePct = (n: number) => (n > 0 && n < 0.005 ? "<1%" : `${Math.round(n * 100)}%`);

/** "Park City Mountain Resort" → "Park City": drops the generic suffix so
 *  names fit side by side. Falls back to the full name if nothing is left. */
const shortName = (name: string) =>
  name.replace(/\s+(mountain\s+resort|ski\s+(resort|area)|resort|ski\s+area|mountain)$/i, "").trim() || name;

/** Share of trail length graded advanced or harder. */
function hardShare(r: Resort): number {
  const by = r.stats.runs.byDifficulty;
  const total = Object.values(by).reduce((s, v) => s + (v?.km ?? 0), 0) || 1;
  return ((by.advanced?.km ?? 0) + (by.expert?.km ?? 0) + (by.extreme?.km ?? 0) + (by.freeride?.km ?? 0)) / total;
}

/** Below this share a difficulty block is too narrow for its label; the
 *  share is printed beside the grade's name instead. */
const LABEL_MIN_SHARE = 0.1;

type Item = { r: Resort; color: string };

/* ------------------------------------------------------------------------ */
/* Trail signs                                                               */

/** The grade's own sign: circle, square, diamond, double diamond. Shape is
 *  the second channel, so a grade never rests on color alone (Europe's red
 *  and green, or anyone reading in grayscale). */
function Sign({ grade, size = 10 }: { grade: Pick<Grade, "sign" | "color">; size?: number }) {
  const s = size;
  const fill = grade.color;
  switch (grade.sign) {
    case "circle":
      return <svg width={s} height={s} viewBox="0 0 10 10" aria-hidden><circle cx="5" cy="5" r="4.5" fill={fill} /></svg>;
    case "square":
      return <svg width={s} height={s} viewBox="0 0 10 10" aria-hidden><rect x="1" y="1" width="8" height="8" rx="0.8" fill={fill} /></svg>;
    case "diamond":
      return <svg width={s} height={s} viewBox="0 0 10 10" aria-hidden><path d="M5 0 10 5 5 10 0 5Z" fill={fill} /></svg>;
    case "double-diamond":
      return (
        <svg width={s * 1.8} height={s} viewBox="0 0 18 10" aria-hidden>
          <path d="M5 0 10 5 5 10 0 5Z M13 0 18 5 13 10 8 5Z" fill={fill} />
        </svg>
      );
    case "triangle":
      return <svg width={s} height={s} viewBox="0 0 10 10" aria-hidden><path d="M5 0.5 9.8 9.5H0.2Z" fill={fill} /></svg>;
    default:
      return <svg width={s} height={s} viewBox="0 0 10 10" aria-hidden><circle cx="5" cy="5" r="3.5" fill="none" stroke={fill} strokeWidth="1.5" /></svg>;
  }
}

/* ------------------------------------------------------------------------ */
/* Parts                                                                     */

/** A titled block. Sections after the first sit under a hairline, and their
 *  titles are set heavier than the rows inside, so "Notable" reads as a
 *  heading and "Longest run" as a row. */
function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-4 border-t border-foreground/[0.07] pt-3.5 first:mt-0 first:border-t-0 first:pt-0">
      <h3 className="mb-2.5 text-[12.5px] font-semibold tracking-tight text-foreground/85">{title}</h3>
      {children}
    </section>
  );
}

function Tile({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="min-w-0 rounded-xl bg-foreground/[0.04] px-3 py-2.5">
      <div className="truncate text-[11px] text-foreground/55">{label}</div>
      <div className="mt-0.5 truncate text-[17px] font-semibold leading-tight tracking-tight text-foreground/90">{value}</div>
      {sub && <div className="mt-0.5 truncate text-[11px] text-foreground/50">{sub}</div>}
    </div>
  );
}

/** One whole split into its grades: a tall segmented bar (28 px, 2 px
 *  surface gaps, 4 px corners). Each block prints its share inside, in
 *  white, when it's wide enough; a narrower block's share goes beside its
 *  name in the legend. */
function MixBar({ rows, label, short }: { rows: MixRow[]; label: string; short?: boolean }) {
  const desc = rows.map((r) => `${r.label} ${sharePct(r.share)}`).join(", ");
  return (
    <div role="img" aria-label={`${label}: ${desc}`} className={cn("flex w-full gap-[2px]", short ? "h-5" : "h-7")}>
      {rows.map((r) => (
        <div
          key={`${r.label}-${r.sign}`}
          title={`${r.label}: ${sharePct(r.share)} of trail length, ${r.count} runs`}
          className="flex min-w-[3px] items-center overflow-hidden rounded-[4px] pl-1.5 text-[11px] font-semibold text-white tabular"
          style={{ flex: `${r.share} 1 0`, background: r.color }}
        >
          {r.share >= LABEL_MIN_SHARE && sharePct(r.share)}
        </div>
      ))}
    </div>
  );
}

function MixLegend({ rows, units }: { rows: MixRow[]; units: Units }) {
  return (
    <ul className="mt-2.5 grid grid-cols-[auto_1fr_auto_auto] items-center gap-x-2.5 gap-y-1.5 text-[12px]">
      {rows.map((r) => (
        <li key={`${r.label}-${r.sign}`} className="contents">
          <span className="flex w-[18px] justify-center"><Sign grade={r} /></span>
          <span className="min-w-0 truncate text-foreground/80">
            {r.label}
            {r.share < LABEL_MIN_SHARE && (
              <span className="ml-1.5 font-medium text-foreground/55 tabular">{sharePct(r.share)}</span>
            )}
          </span>
          <span className="text-right text-foreground/55 tabular">{r.count} runs</span>
          <span className="w-[52px] text-right font-medium text-foreground/80 tabular">{length(r.km, units)}</span>
        </li>
      ))}
    </ul>
  );
}

/** Mountains drawn base to summit against one real elevation scale, so the
 *  figure shows both vertical (each peak's height) and altitude (where it
 *  sits). Base labels sit below the axis, clear of it. */
function Profile({ items, units }: { items: Item[]; units: Units }) {
  const W = 288;
  const H = 132;
  const pad = { t: 16, b: 24 };
  const axis = H - pad.b;
  const tops = items.map((i) => i.r.stats.top_m ?? 0);
  const bases = items.map((i) => i.r.stats.base_m ?? 0);
  const hi = Math.max(...tops);
  const lo = Math.min(...bases);
  const span = Math.max(1, hi - lo);
  const floor = lo - span * 0.12;
  const y = (m: number) => pad.t + (1 - (m - floor) / (hi - floor)) * (axis - pad.t);
  const slot = W / items.length;
  const many = items.length > 2;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img"
      aria-label={items.map((i) => `${i.r.name}: base ${height(i.r.stats.base_m, units)}, top ${height(i.r.stats.top_m, units)}`).join("; ")}>
      <line x1="0" x2={W} y1={axis} y2={axis} stroke="currentColor" strokeOpacity="0.12" />
      {items.map(({ r, color }, k) => {
        const top = r.stats.top_m;
        const base = r.stats.base_m;
        if (top == null || base == null) return null;
        const cx = slot * k + slot / 2;
        const w = Math.min(slot * 0.86, 150);
        const yt = y(top);
        const yb = y(base);
        // A slightly asymmetric peak with a shoulder, so it reads as a mountain.
        const d = `M${cx - w / 2} ${yb} L${cx - w * 0.18} ${yt + (yb - yt) * 0.22} L${cx - w * 0.06} ${yt} L${cx + w * 0.08} ${yt + (yb - yt) * 0.12} L${cx + w * 0.2} ${yt + (yb - yt) * 0.3} L${cx + w / 2} ${yb} Z`;
        return (
          <g key={r.id}>
            <rect x={cx - w / 2} y={yb} width={w} height={axis - yb} fill={color} opacity="0.08" />
            <path d={d} fill={color} fillOpacity="0.22" stroke={color} strokeWidth="1.5" strokeLinejoin="round" />
            <line x1={cx - w / 2 - 4} x2={cx + w / 2 + 4} y1={yb} y2={yb} stroke={color} strokeOpacity="0.6" strokeDasharray="2 2" />
            <text x={cx - w * 0.06} y={yt - 5} textAnchor="middle" className="fill-foreground/80 text-[10px] font-medium tabular">{height(top, units)}</text>
            <text x={cx} y={axis + 15} textAnchor="middle" className="fill-foreground/50 text-[10px] tabular">
              {many ? height(base, units) : `${height(base, units)} base`}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

function Facts({ r, units }: { r: Resort; units: Units }) {
  const s = r.stats;
  const longest = s.runs.longest;
  const grade = longest ? difficultyMix(r).find((m) => m.key === longest.difficulty) : undefined;
  const lifts = liftGroups(r);
  const rows: { k: string; name?: ReactNode; value: string }[] = [];
  if (longest)
    rows.push({
      k: "Longest run",
      name: (
        <span className="inline-flex min-w-0 items-center gap-1.5">
          {grade && <Sign grade={grade} size={9} />}
          <span className="truncate">{longest.name ?? "Unnamed"}</span>
        </span>
      ),
      value: length(longest.km, units),
    });
  if (s.steepest)
    rows.push({ k: "Steepest", name: <span className="truncate">{s.steepest.name ?? "Unnamed"}</span>, value: `${Math.round(s.steepest.gradientPct)}%` });
  if (s.lifts.longest)
    rows.push({ k: "Longest lift", name: <span className="truncate">{s.lifts.longest.name ?? "Unnamed"}</span>, value: length(s.lifts.longest.km, units) });
  if (s.skiableKm2 != null) rows.push({ k: "Skiable area", value: surface(s.skiableKm2, units) });
  return (
    <>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-baseline gap-x-2.5 gap-y-2 text-[12px]">
        {rows.map((row) => (
          <div key={row.k} className="contents">
            <dt className="text-foreground/55">{row.k}</dt>
            <dd className="flex min-w-0 justify-end text-foreground/85">{row.name}</dd>
            <dd className="text-right text-foreground/60 tabular">{row.value}</dd>
          </div>
        ))}
      </dl>
      {lifts.length > 0 && (
        <ul className="mt-3 flex flex-wrap gap-1.5">
          {lifts.map((g) => (
            <li key={g.label} className="rounded-full bg-foreground/[0.05] px-2 py-0.5 text-[11px] text-foreground/70">
              <span className="font-semibold text-foreground/85 tabular">{g.count}</span>{" "}
              {g.count === 1 ? g.label.replace(/s$/, "").toLowerCase() : g.label.toLowerCase()}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function Passes({ r }: { r: Resort }) {
  if (!r.passes.length) return null;
  return (
    <span className="flex gap-1">
      {r.passes.map((p) => (
        <span key={p} className="rounded-full bg-foreground/[0.07] px-2 py-0.5 text-[10.5px] font-medium text-foreground/70">{passLabel(p)}</span>
      ))}
    </span>
  );
}

const Dot = ({ color, size = "size-2" }: { color: string; size?: string }) => (
  <span className={cn("shrink-0 rounded-full", size)} style={{ background: color }} aria-hidden />
);

/* ------------------------------------------------------------------------ */
/* Comparisons                                                               */

interface Metric {
  label: string;
  value: (r: Resort) => number | null;
  fmt: (n: number | null, u: Units) => string;
}
const METRICS: Metric[] = [
  { label: "Vertical", value: (r) => r.stats.vertical_m, fmt: height },
  { label: "Summit", value: (r) => r.stats.top_m, fmt: height },
  { label: "Trail length", value: (r) => r.stats.runs.km, fmt: length },
  { label: "Runs", value: (r) => r.stats.runs.count, fmt: count },
  { label: "Lifts", value: (r) => r.stats.lifts.count, fmt: count },
  { label: "Longest run", value: (r) => r.stats.runs.longest?.km ?? null, fmt: length },
  { label: "Skiable area", value: (r) => r.stats.skiableKm2, fmt: surface },
  { label: "Advanced+", value: hardShare, fmt: pct },
];

/** Two resorts, one metric: each side's bar grows out from the middle in
 *  proportion to its value against the larger. */
function Duel({ m, items, units }: { m: Metric; items: [Item, Item]; units: Units }) {
  const [a, b] = items.map((i) => m.value(i.r));
  const max = Math.max(a ?? 0, b ?? 0) || 1;
  const win = a != null && b != null && a !== b ? (a > b ? 0 : 1) : -1;
  return (
    <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-x-2 py-1">
      <div className={cn("truncate text-right text-[12px] tabular", win === 0 ? "font-semibold text-foreground/90" : "text-foreground/60")}>{m.fmt(a, units)}</div>
      <div className="w-[88px] text-center text-[11px] text-foreground/55">{m.label}</div>
      <div className={cn("truncate text-[12px] tabular", win === 1 ? "font-semibold text-foreground/90" : "text-foreground/60")}>{m.fmt(b, units)}</div>
      <div className="col-span-3 mt-1 grid grid-cols-2 gap-[2px]" aria-hidden>
        <div className="flex h-1.5 justify-end rounded-l-full bg-foreground/[0.06]">
          <div className="h-full rounded-l-full" style={{ width: `${((a ?? 0) / max) * 100}%`, background: items[0].color }} />
        </div>
        <div className="flex h-1.5 rounded-r-full bg-foreground/[0.06]">
          <div className="h-full rounded-r-full" style={{ width: `${((b ?? 0) / max) * 100}%`, background: items[1].color }} />
        </div>
      </div>
    </div>
  );
}

/** Three or more resorts, one metric: a short bar each against the largest,
 *  the leader's value set heavier. Names ride along, so no bar is known by
 *  color alone. */
function Ranked({ m, items, units }: { m: Metric; items: Item[]; units: Units }) {
  const values = items.map((i) => m.value(i.r));
  const max = Math.max(...values.map((v) => v ?? 0)) || 1;
  return (
    <div className="py-1.5">
      <div className="mb-1 text-[11px] text-foreground/55">{m.label}</div>
      <div className="grid grid-cols-[minmax(0,6.75rem)_1fr_auto] items-center gap-x-2 gap-y-1">
        {items.map((it, k) => {
          const v = values[k];
          return (
            <div key={it.r.id} className="contents">
              <span className="truncate text-[11px] text-foreground/65">{shortName(it.r.name)}</span>
              <span className="h-1.5 rounded-full bg-foreground/[0.06]" aria-hidden>
                <span className="block h-full rounded-full" style={{ width: `${((v ?? 0) / max) * 100}%`, background: it.color }} />
              </span>
              <span className={cn("text-right text-[11.5px] tabular", v === max ? "font-semibold text-foreground/90" : "text-foreground/60")}>
                {m.fmt(v, units)}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** The grades shown above, once, with their signs. */
function SignKey({ resorts }: { resorts: Resort[] }) {
  const seen = new Map<string, MixRow>();
  for (const r of resorts) for (const m of difficultyMix(r)) seen.set(`${m.label}|${m.color}|${m.sign}`, m);
  return (
    <ul className="mt-2.5 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-foreground/65">
      {[...seen.values()].map((m) => (
        <li key={`${m.label}${m.sign}${m.color}`} className="flex items-center gap-1.5">
          <Sign grade={m} size={9} />
          {m.label}
        </li>
      ))}
    </ul>
  );
}

/* ------------------------------------------------------------------------ */
/* Views                                                                     */

function ResortView({ r, color, units }: { r: Resort; color: string; units: Units }) {
  const s = r.stats;
  const mix = difficultyMix(r);
  return (
    <>
      <div className="mb-3">
        <div className="flex items-center gap-2">
          <Dot color={color} />
          <h2 className="truncate text-[15px] font-semibold tracking-tight text-foreground/90">{r.name}</h2>
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 pl-4 text-[12px] text-foreground/55">
          <span className="truncate">{r.region}</span>
          <Passes r={r} />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-1.5">
        <Tile label="Vertical" value={height(s.vertical_m, units)} sub={s.top_m != null ? `Top ${height(s.top_m, units)}` : undefined} />
        <Tile label="Trail length" value={length(s.runs.km, units)} sub={`${int(s.runs.count)} runs`} />
        <Tile label="Lifts" value={int(s.lifts.count)} sub={`${length(s.lifts.km, units)} of cable`} />
        <Tile label="Advanced or harder" value={pct(hardShare(r))} sub="of trail length" />
      </div>
      {mix.length > 0 && (
        <Section title="Difficulty, by trail length">
          <MixBar rows={mix} label={`${r.name} difficulty`} />
          <MixLegend rows={mix} units={units} />
        </Section>
      )}
      {s.top_m != null && s.base_m != null && (
        <Section title="Mountain">
          <Profile items={[{ r, color }]} units={units} />
        </Section>
      )}
      <Section title="Notable">
        <Facts r={r} units={units} />
      </Section>
    </>
  );
}

function CompareView({ items, units }: { items: Item[]; units: Units }) {
  const two = items.length === 2;
  return (
    <>
      {two ? (
        <div className="mb-3 grid grid-cols-2 gap-3">
          {items.map(({ r, color }, k) => (
            <div key={r.id} className={cn("min-w-0", k === 1 && "text-right")}>
              <div className={cn("flex items-center gap-1.5", k === 1 && "flex-row-reverse")}>
                <Dot color={color} />
                <span title={r.name} className="truncate text-[14px] font-semibold tracking-tight text-foreground/90">{shortName(r.name)}</span>
              </div>
              <div className="mt-0.5 truncate text-[11px] text-foreground/50">{r.passes.map(passLabel).join(" · ") || r.region}</div>
            </div>
          ))}
        </div>
      ) : (
        <ul className="mb-3 flex flex-wrap gap-x-3 gap-y-1.5">
          {items.map(({ r, color }) => (
            <li key={r.id} title={r.name} className="flex min-w-0 max-w-full items-center gap-1.5 text-[12.5px] font-semibold tracking-tight text-foreground/90">
              <Dot color={color} />
              <span className="truncate">{shortName(r.name)}</span>
            </li>
          ))}
        </ul>
      )}
      <Section title="Mountain, on one elevation scale">
        <Profile items={items} units={units} />
      </Section>
      <Section title={two ? "Head to head" : "Side by side"}>
        {METRICS.map((m) =>
          two ? (
            <Duel key={m.label} m={m} items={[items[0], items[1]]} units={units} />
          ) : (
            <Ranked key={m.label} m={m} items={items} units={units} />
          ),
        )}
      </Section>
      <Section title="Difficulty, by trail length">
        {items.map(({ r, color }) => {
          const mix = difficultyMix(r);
          const narrow = mix.filter((x) => x.share < LABEL_MIN_SHARE && x.share > 0);
          return (
            <div key={r.id} className="mb-3 last:mb-0">
              <div className="mb-1 flex items-center gap-1.5 text-[11px] text-foreground/65">
                <Dot color={color} size="size-1.5" />
                <span className="truncate">{shortName(r.name)}</span>
              </div>
              <MixBar rows={mix} label={`${r.name} difficulty`} short={!two} />
              {narrow.length > 0 && (
                <div className="mt-1 flex flex-wrap justify-end gap-x-2.5 text-[10.5px] text-foreground/55">
                  {narrow.map((x) => (
                    <span key={`${x.label}${x.sign}`} className="flex items-center gap-1">
                      <Sign grade={x} size={8} />
                      {x.label} <span className="font-medium tabular">{sharePct(x.share)}</span>
                    </span>
                  ))}
                </div>
              )}
            </div>
          );
        })}
        <SignKey resorts={items.map((i) => i.r)} />
      </Section>
    </>
  );
}

/* ------------------------------------------------------------------------ */
/* Tabs                                                                      */

/** Two bars of different heights: "compare". */
function CompareIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden>
      <rect x="2" y="6" width="4.5" height="8" rx="1.2" />
      <rect x="9.5" y="2" width="4.5" height="12" rx="1.2" />
    </svg>
  );
}

/** Whether a horizontal scroller has more to show at either end, for the
 *  edge fades. */
function useEdges(ref: React.RefObject<HTMLElement | null>, deps: unknown[]) {
  const [edges, setEdges] = useState({ start: false, end: false });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => {
      const start = el.scrollLeft > 1;
      const end = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
      setEdges((e) => (e.start === start && e.end === end ? e : { start, end }));
    };
    read();
    el.addEventListener("scroll", read, { passive: true });
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => {
      el.removeEventListener("scroll", read);
      ro.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return edges;
}

/** Keeps the panel clear of the composer and the phone's bottom bar, which
 *  both grow as names wrap. On a wide screen the panel sits under the top
 *  bar, and a composer that wraps can reach over its corner: then the panel
 *  starts below it. On a phone the panel sits above the bottom bar, which
 *  grows upward with a long sentence. Undefined when the defaults hold. */
function useClearOfBars(aside: HTMLElement | null): React.CSSProperties | undefined {
  const [edge, setEdge] = useState<{ top?: number; bottom?: number } | null>(null);
  useLayoutEffect(() => {
    const card = document.querySelector<HTMLElement>("[data-composer-card]");
    const bar = document.querySelector<HTMLElement>("[data-bottom-bar]");
    if (!aside) return;
    const wide = window.matchMedia("(min-width: 640px)");
    const read = () => {
      let next: { top?: number; bottom?: number } | null = null;
      if (wide.matches && card) {
        const c = card.getBoundingClientRect();
        if (c.left < aside.getBoundingClientRect().right + 12) next = { top: Math.max(80, Math.ceil(c.bottom + 12)) };
      } else if (!wide.matches && bar) {
        const b = bar.getBoundingClientRect();
        const bottom = Math.ceil(window.innerHeight - b.top + 12);
        if (b.height > 0 && bottom > 96) next = { bottom };
      }
      setEdge((e) => (e?.top === next?.top && e?.bottom === next?.bottom ? e : next));
    };
    read();
    const ro = new ResizeObserver(read);
    if (card) ro.observe(card);
    if (bar) ro.observe(bar);
    window.addEventListener("resize", read);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", read);
    };
  }, [aside]);
  if (!edge) return undefined;
  return edge.top != null
    ? ({ top: edge.top, "--panel-top": `${edge.top}px` } as React.CSSProperties)
    : { bottom: edge.bottom };
}

/* ------------------------------------------------------------------------ */
/* Panel                                                                     */

interface SkiPanelProps {
  reference: Place | null;
  target: Place | null;
  colors: { reference: SpanColor[]; target: SpanColor[] };
}

/** Facts for the ski resorts on screen, in a glass panel on the left. Shows
 *  only while a resort is picked. Two or more resorts open on a comparison;
 *  each resort also has its own tab. The tab row scrolls sideways when the
 *  resorts outgrow it. */
export default function SkiPanel({ reference, target, colors }: SkiPanelProps) {
  const items: Item[] = [];
  for (const [place, cs] of [
    [reference, colors.reference],
    [target, colors.target],
  ] as const) {
    place?.parts.forEach((p, i) => {
      const r = p.ski ? loadedResort(p.ski) : undefined;
      if (r && !items.some((x) => x.r.id === r.id)) items.push({ r, color: cs[i]?.line ?? "#888" });
    });
  }
  const tabs = [...(items.length >= 2 ? ["compare"] : []), ...items.map((i) => i.r.id)];
  const [chosen, setChosen] = useState<string>("compare");
  const [unitPick, setUnitPick] = useState<Units | null>(null);
  // On a phone the open panel would cover the map, so it starts as a header.
  const [open, setOpen] = useState(() => typeof window === "undefined" || !window.matchMedia("(max-width: 639px)").matches);
  const tabId = useId();
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const listRef = useRef<HTMLDivElement>(null);
  const edges = useEdges(listRef, [tabs.join()]);
  const [asideEl, setAsideEl] = useState<HTMLElement | null>(null);
  const clear = useClearOfBars(asideEl);

  const active = tabs.includes(chosen) ? chosen : tabs[0];
  const activeIndex = tabs.indexOf(active);
  // Keep the selected tab in view as the row scrolls.
  useEffect(() => {
    tabRefs.current[activeIndex]?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeIndex]);

  if (!items.length) return null;

  const units: Units = unitPick ?? (items.some((i) => i.r.cc === "us") ? "imperial" : "metric");
  const select = (i: number) => {
    setChosen(tabs[i]);
    setOpen(true);
  };
  const onTabKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    let next = -1;
    if (e.key === "ArrowRight") next = (i + 1) % tabs.length;
    else if (e.key === "ArrowLeft") next = (i - 1 + tabs.length) % tabs.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = tabs.length - 1;
    if (next < 0) return;
    e.preventDefault();
    select(next);
    tabRefs.current[next]?.focus();
  };

  const shown = active === "compare" ? null : items.find((i) => i.r.id === active);
  const fade = (on: boolean, side: "left" | "right") =>
    on ? `linear-gradient(to ${side}, transparent, #000 1.5rem)` : "linear-gradient(#000, #000)";

  return (
    <aside
      ref={setAsideEl}
      aria-label="Ski resort facts"
      style={clear}
      className="pointer-events-none absolute bottom-24 left-4 z-20 flex w-[min(21rem,calc(100vw-2rem))] flex-col sm:bottom-auto sm:left-6 sm:top-20 sm:w-[clamp(19rem,25vw,23rem)] motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-left-2 motion-safe:duration-200"
    >
      <Glass className="pointer-events-auto flex min-h-0 flex-col rounded-2xl" refract={false}>
        <div className="flex items-center gap-1.5 px-3 pb-2 pt-3">
          {tabs.length > 1 ? (
            <div
              ref={listRef}
              role="tablist"
              aria-label="Resort view"
              className="flex min-w-0 flex-1 gap-0.5 overflow-x-auto overscroll-x-contain rounded-lg bg-foreground/[0.05] p-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
              style={{
                maskImage: `${fade(edges.start, "right")}, ${fade(edges.end, "left")}`,
                maskComposite: "intersect",
                WebkitMaskComposite: "source-in",
              }}
            >
              {tabs.map((t, i) => {
                const it = items.find((x) => x.r.id === t);
                const selected = t === active;
                return (
                  <button
                    key={t}
                    ref={(el) => {
                      tabRefs.current[i] = el;
                    }}
                    type="button"
                    role="tab"
                    id={`${tabId}-tab-${i}`}
                    aria-selected={selected}
                    aria-controls={open ? `${tabId}-panel` : undefined}
                    aria-label={t === "compare" ? `Compare ${items.length} resorts` : it?.r.name}
                    title={t === "compare" ? "Compare" : it?.r.name}
                    tabIndex={selected ? 0 : -1}
                    onClick={() => select(i)}
                    onKeyDown={(e) => onTabKey(e, i)}
                    className={cn(
                      "flex shrink-0 items-center gap-1.5 rounded-md py-1 text-[12px] font-medium outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-foreground/40",
                      t === "compare" ? "px-2" : "max-w-[10rem] px-2.5",
                      selected ? "bg-background/90 text-foreground shadow-[0_1px_2px_rgba(0,0,0,0.08)]" : "text-foreground/60 hover:text-foreground/85",
                    )}
                  >
                    {t === "compare" ? (
                      <CompareIcon />
                    ) : (
                      <>
                        {it && <Dot color={it.color} size="size-1.5" />}
                        <span className="truncate">{shortName(it?.r.name ?? t)}</span>
                      </>
                    )}
                  </button>
                );
              })}
            </div>
          ) : (
            <h2 className="flex-1 text-[12px] font-medium text-foreground/55">Resort</h2>
          )}
          <button
            type="button"
            onClick={() => setUnitPick(units === "imperial" ? "metric" : "imperial")}
            title="Switch units"
            aria-label={`Units: ${units === "imperial" ? "feet and miles" : "meters and kilometers"}. Switch`}
            className="shrink-0 rounded-md px-1.5 py-1 text-[11px] font-medium text-foreground/60 outline-none transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-2 focus-visible:ring-foreground/40"
          >
            {units === "imperial" ? "ft" : "m"}
          </button>
          <button
            type="button"
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
            aria-controls={open ? `${tabId}-panel` : undefined}
            aria-label={open ? "Collapse resort facts" : "Expand resort facts"}
            className="grid size-6 shrink-0 place-items-center rounded-md text-foreground/60 outline-none transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-2 focus-visible:ring-foreground/40"
          >
            <svg width="12" height="12" viewBox="0 0 256 256" fill="currentColor" aria-hidden className={cn("transition-transform duration-200 ease-out-soft", !open && "-rotate-90")}>
              <path d="M213.66,101.66l-80,80a8,8,0,0,1-11.32,0l-80-80A8,8,0,0,1,53.66,90.34L128,164.69l74.34-74.35a8,8,0,0,1,11.32,11.32Z" />
            </svg>
          </button>
        </div>
        {open && (
          // Scrollbar shows only while scrolling (shadcn ScrollArea).
          <ScrollArea
            type="scroll"
            scrollHideDelay={700}
            className="min-h-0"
            viewportClassName="max-h-[calc(min(50dvh,100dvh-14rem)-3.25rem)] overscroll-contain px-3 pb-6 [mask-image:linear-gradient(to_bottom,#000_calc(100%-1.25rem),transparent)] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-foreground/40 sm:max-h-[calc(100dvh-var(--panel-top,5rem)-10.25rem)]"
            viewportProps={{
              id: `${tabId}-panel`,
              role: tabs.length > 1 ? "tabpanel" : undefined,
              "aria-labelledby": tabs.length > 1 ? `${tabId}-tab-${activeIndex}` : undefined,
              "aria-label": tabs.length > 1 ? undefined : "Resort facts",
              // Scrolls, so it takes focus: keyboard users can scroll it with the arrows.
              tabIndex: 0,
            }}
          >
            {shown ? (
              <ResortView r={shown.r} color={shown.color} units={units} />
            ) : (
              <CompareView items={items} units={units} />
            )}
            <p className="mt-4 text-[10.5px] leading-snug text-foreground/45">
              Measured from OpenStreetMap trail data (OpenSkiMap), so totals can differ from a resort&apos;s own figures.
            </p>
          </ScrollArea>
        )}
      </Glass>
    </aside>
  );
}
