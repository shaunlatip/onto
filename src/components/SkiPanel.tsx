"use client";

import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Glass } from "@/components/Glass";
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

/** "Park City Mountain Resort" → "Park City": drops the generic suffix so
 *  two names fit side by side. Falls back to the full name if nothing is left. */
const shortName = (name: string) =>
  name.replace(/\s+(mountain\s+resort|ski\s+(resort|area)|resort|ski\s+area|mountain)$/i, "").trim() || name;

/* ------------------------------------------------------------------------ */
/* Trail signs                                                               */

/** The grade's own sign: circle, square, diamond, double diamond. Shape is
 *  the second channel, so a grade never rests on color alone (Europe's red
 *  and green, or anyone reading in grayscale). */
function Sign({ grade, size = 10, className }: { grade: Pick<Grade, "sign" | "color">; size?: number; className?: string }) {
  const s = size;
  const fill = grade.color;
  switch (grade.sign) {
    case "circle":
      return <svg width={s} height={s} viewBox="0 0 10 10" aria-hidden className={className}><circle cx="5" cy="5" r="4.5" fill={fill} /></svg>;
    case "square":
      return <svg width={s} height={s} viewBox="0 0 10 10" aria-hidden className={className}><rect x="1" y="1" width="8" height="8" rx="0.8" fill={fill} /></svg>;
    case "diamond":
      return <svg width={s} height={s} viewBox="0 0 10 10" aria-hidden className={className}><path d="M5 0 10 5 5 10 0 5Z" fill={fill} /></svg>;
    case "double-diamond":
      return (
        <svg width={s * 1.8} height={s} viewBox="0 0 18 10" aria-hidden className={className}>
          <path d="M5 0 10 5 5 10 0 5Z M13 0 18 5 13 10 8 5Z" fill={fill} />
        </svg>
      );
    case "triangle":
      return <svg width={s} height={s} viewBox="0 0 10 10" aria-hidden className={className}><path d="M5 0.5 9.8 9.5H0.2Z" fill={fill} /></svg>;
    default:
      return <svg width={s} height={s} viewBox="0 0 10 10" aria-hidden className={className}><circle cx="5" cy="5" r="3.5" fill="none" stroke={fill} strokeWidth="1.5" /></svg>;
  }
}

/* ------------------------------------------------------------------------ */
/* Parts                                                                     */

function Section({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="mt-4 first:mt-0">
      <div className="mb-2 flex items-baseline justify-between">
        <h3 className="text-[12px] font-medium text-foreground/55">{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

function Tile({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-xl bg-foreground/[0.04] px-3 py-2.5">
      <div className="text-[11px] text-foreground/55">{label}</div>
      <div className="mt-0.5 text-[17px] font-semibold leading-tight tracking-tight text-foreground/90">{value}</div>
      {sub && <div className="mt-0.5 truncate text-[11px] text-foreground/50">{sub}</div>}
    </div>
  );
}

/** White or near-black, whichever reads better on a grade's color (WCAG
 *  relative luminance). Green and orange need the dark ink; blue and black
 *  take white. */
function inkOn(hex: string): string {
  const ch = (i: number) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const l = 0.2126 * ch(1) + 0.7152 * ch(3) + 0.0722 * ch(5);
  const dark = 0.0065; // #111315: 5.1:1 on the green, where #1d2126 falls just short
  return 1.05 / (l + 0.05) >= (l + 0.05) / (dark + 0.05) ? "#fff" : "#111315";
}

/** One whole split into its grades: a tall segmented bar (28 px, 2 px
 *  surface gaps, 4 px corners), each block's share printed inside when it
 *  fits. The legend below names every block. */
function MixBar({ rows, label }: { rows: MixRow[]; label: string }) {
  const desc = rows.map((r) => `${r.label} ${Math.round(r.share * 100)}%`).join(", ");
  return (
    <div role="img" aria-label={`${label}: ${desc}`} className="flex h-7 w-full gap-[2px]">
      {rows.map((r) => {
        const pct = Math.round(r.share * 100);
        return (
          <div
            key={`${r.label}-${r.sign}`}
            title={`${r.label}: ${pct}% of trail length, ${r.count} runs`}
            className="flex min-w-[3px] items-center overflow-hidden rounded-[4px] pl-1.5 text-[11px] font-semibold tabular"
            style={{ flex: `${r.share} 1 0`, background: r.color, color: inkOn(r.color) }}
          >
            {r.share >= 0.11 && `${pct}%`}
          </div>
        );
      })}
    </div>
  );
}

function MixLegend({ rows, units }: { rows: MixRow[]; units: Units }) {
  return (
    <ul className="mt-2.5 grid grid-cols-[auto_1fr_auto_auto] items-center gap-x-2.5 gap-y-1.5 text-[12px]">
      {rows.map((r) => (
        <li key={`${r.label}-${r.sign}`} className="contents">
          <span className="flex w-[18px] justify-center"><Sign grade={r} /></span>
          <span className="text-foreground/80">{r.label}</span>
          <span className="tabular text-right text-foreground/55">{r.count} runs</span>
          <span className="tabular w-[52px] text-right font-medium text-foreground/80">{length(r.km, units)}</span>
        </li>
      ))}
    </ul>
  );
}

/** Mountains drawn base to summit against one real elevation scale, so the
 *  figure shows both vertical (each peak's height) and altitude (where it
 *  sits). Peaks share the frame; a ridge line keeps them reading as terrain,
 *  not bars. */
function Profile({ items, units }: { items: { r: Resort; color: string }[]; units: Units }) {
  const W = 288;
  const H = 120;
  const pad = { t: 16, b: 18 };
  const tops = items.map((i) => i.r.stats.top_m ?? 0);
  const bases = items.map((i) => i.r.stats.base_m ?? 0);
  const hi = Math.max(...tops);
  const lo = Math.min(...bases);
  const span = Math.max(1, hi - lo);
  const floor = lo - span * 0.12;
  const y = (m: number) => pad.t + (1 - (m - floor) / (hi - floor)) * (H - pad.t - pad.b);
  const slot = W / items.length;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img"
      aria-label={items.map((i) => `${i.r.name}: base ${height(i.r.stats.base_m, units)}, top ${height(i.r.stats.top_m, units)}`).join("; ")}>
      <line x1="0" x2={W} y1={H - pad.b} y2={H - pad.b} stroke="currentColor" strokeOpacity="0.12" />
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
            <rect x={cx - w / 2} y={yb} width={w} height={H - pad.b - yb} fill={color} opacity="0.08" />
            <path d={d} fill={color} fillOpacity="0.22" stroke={color} strokeWidth="1.5" strokeLinejoin="round" />
            <line x1={cx - w / 2 - 4} x2={cx + w / 2 + 4} y1={yb} y2={yb} stroke={color} strokeOpacity="0.6" strokeDasharray="2 2" />
            <text x={cx - w * 0.06} y={yt - 5} textAnchor="middle" className="fill-foreground/80 text-[10px] font-medium tabular">{height(top, units)}</text>
            <text x={cx} y={yb + 12} textAnchor="middle" className="fill-foreground/50 text-[10px] tabular">{height(base, units)} base</text>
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
  const rows: [string, ReactNode][] = [];
  if (longest)
    rows.push([
      "Longest run",
      <span key="l" className="inline-flex items-center gap-1.5">
        {grade && <Sign grade={grade} size={9} />}
        <span className="truncate">{longest.name ?? "Unnamed"}</span>
        <span className="tabular text-foreground/55">{length(longest.km, units)}</span>
      </span>,
    ]);
  if (s.steepest)
    rows.push(["Steepest", <span key="s">{s.steepest.name ?? "Unnamed"} <span className="tabular text-foreground/55">{Math.round(s.steepest.gradientPct)}%</span></span>]);
  if (s.lifts.longest)
    rows.push(["Longest lift", <span key="ll">{s.lifts.longest.name ?? "Unnamed"} <span className="tabular text-foreground/55">{length(s.lifts.longest.km, units)}</span></span>]);
  if (lifts.length) rows.push(["Lifts", <span key="lt">{lifts.map((g) => `${g.count} ${g.count === 1 ? g.label.replace(/s$/, "").toLowerCase() : g.label.toLowerCase()}`).join(" · ")}</span>]);
  if (s.skiableKm2 != null) rows.push(["Skiable area", <span key="a" className="tabular">{surface(s.skiableKm2, units)}</span>]);
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-[12px]">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-foreground/55">{k}</dt>
          <dd className="min-w-0 text-right text-foreground/85">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Share of trail length graded advanced or harder. */
const hardShare = (r: Resort) => {
  const by = r.stats.runs.byDifficulty;
  const total = Object.values(by).reduce((s, v) => s + (v?.km ?? 0), 0) || 1;
  return ((by.advanced?.km ?? 0) + (by.expert?.km ?? 0) + (by.extreme?.km ?? 0) + (by.freeride?.km ?? 0)) / total;
};

/** One metric, head to head: each side's bar grows out from the middle in
 *  proportion to its value against the larger. */
function Duel({ label, a, b, fmt, colors }: { label: string; a: number | null; b: number | null; fmt: (n: number | null) => string; colors: [string, string] }) {
  const max = Math.max(a ?? 0, b ?? 0) || 1;
  const win = a != null && b != null && a !== b ? (a > b ? 0 : 1) : -1;
  return (
    <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-x-2 py-1">
      <div className={cn("tabular text-right text-[12px]", win === 0 ? "font-semibold text-foreground/90" : "text-foreground/60")}>{fmt(a)}</div>
      <div className="w-[96px] text-center text-[11px] text-foreground/55">{label}</div>
      <div className={cn("tabular text-[12px]", win === 1 ? "font-semibold text-foreground/90" : "text-foreground/60")}>{fmt(b)}</div>
      <div className="col-span-3 mt-1 grid grid-cols-2 gap-[2px]" aria-hidden>
        <div className="flex h-1.5 justify-end rounded-l-full bg-foreground/[0.06]">
          <div className="h-full rounded-l-full" style={{ width: `${((a ?? 0) / max) * 100}%`, background: colors[0] }} />
        </div>
        <div className="flex h-1.5 rounded-r-full bg-foreground/[0.06]">
          <div className="h-full rounded-r-full" style={{ width: `${((b ?? 0) / max) * 100}%`, background: colors[1] }} />
        </div>
      </div>
    </div>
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

/* ------------------------------------------------------------------------ */
/* Views                                                                     */

function ResortView({ r, color, units }: { r: Resort; color: string; units: Units }) {
  const s = r.stats;
  const mix = difficultyMix(r);
  return (
    <>
      <div className="mb-3">
        <div className="flex items-center gap-2">
          <span className="size-2 shrink-0 rounded-full" style={{ background: color }} aria-hidden />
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
        <Tile label="Advanced or harder" value={`${Math.round(hardShare(r) * 100)}%`} sub="of trail length" />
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

function CompareView({ a, b, units }: { a: { r: Resort; color: string }; b: { r: Resort; color: string }; units: Units }) {
  const colors: [string, string] = [a.color, b.color];
  const sa = a.r.stats;
  const sb = b.r.stats;
  return (
    <>
      <div className="mb-3 grid grid-cols-2 gap-3">
        {[a, b].map(({ r, color }, k) => (
          <div key={r.id} className={cn("min-w-0", k === 1 && "text-right")}>
            <div className={cn("flex items-center gap-1.5", k === 1 && "flex-row-reverse")}>
              <span className="size-2 shrink-0 rounded-full" style={{ background: color }} aria-hidden />
              <span title={r.name} className="truncate text-[14px] font-semibold tracking-tight text-foreground/90">{shortName(r.name)}</span>
            </div>
            <div className="mt-0.5 truncate text-[11px] text-foreground/50">{r.passes.map(passLabel).join(" · ") || r.region}</div>
          </div>
        ))}
      </div>
      <Section title="Mountain, on one elevation scale">
        <Profile items={[a, b]} units={units} />
      </Section>
      <Section title="Head to head">
        <Duel label="Vertical" a={sa.vertical_m} b={sb.vertical_m} fmt={(n) => height(n, units)} colors={colors} />
        <Duel label="Summit" a={sa.top_m} b={sb.top_m} fmt={(n) => height(n, units)} colors={colors} />
        <Duel label="Trail length" a={sa.runs.km} b={sb.runs.km} fmt={(n) => length(n, units)} colors={colors} />
        <Duel label="Runs" a={sa.runs.count} b={sb.runs.count} fmt={(n) => (n == null ? "–" : int(n))} colors={colors} />
        <Duel label="Lifts" a={sa.lifts.count} b={sb.lifts.count} fmt={(n) => (n == null ? "–" : int(n))} colors={colors} />
        <Duel label="Longest run" a={sa.runs.longest?.km ?? null} b={sb.runs.longest?.km ?? null} fmt={(n) => length(n, units)} colors={colors} />
        <Duel label="Skiable area" a={sa.skiableKm2} b={sb.skiableKm2} fmt={(n) => surface(n, units)} colors={colors} />
        <Duel label="Advanced+" a={hardShare(a.r)} b={hardShare(b.r)} fmt={(n) => (n == null ? "–" : `${Math.round(n * 100)}%`)} colors={colors} />
      </Section>
      <Section title="Difficulty, by trail length">
        {[a, b].map(({ r, color }) => (
          <div key={r.id} className="mb-2.5 last:mb-0">
            <div className="mb-1 flex items-center gap-1.5 text-[11px] text-foreground/60">
              <span className="size-1.5 rounded-full" style={{ background: color }} aria-hidden />
              {shortName(r.name)}
            </div>
            <MixBar rows={difficultyMix(r)} label={`${r.name} difficulty`} />
          </div>
        ))}
        <SignKey resorts={[a.r, b.r]} />
      </Section>
    </>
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
/* Panel                                                                     */

interface SkiPanelProps {
  reference: Place | null;
  target: Place | null;
  colors: { reference: SpanColor[]; target: SpanColor[] };
}

/** Facts for the ski resorts on screen, in a glass panel on the left. Shows
 *  only while a resort is picked. Two or more resorts open on a head-to-head
 *  view; each resort also has its own tab. */
export default function SkiPanel({ reference, target, colors }: SkiPanelProps) {
  const items: { r: Resort; color: string }[] = [];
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
  if (!items.length) return null;

  const active = tabs.includes(chosen) ? chosen : tabs[0];
  const units: Units = unitPick ?? (items.some((i) => i.r.cc === "us") ? "imperial" : "metric");
  const tabLabel = (t: string) => (t === "compare" ? "Compare" : shortName(items.find((i) => i.r.id === t)?.r.name ?? t));

  const onTabKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    let next = -1;
    if (e.key === "ArrowRight") next = (i + 1) % tabs.length;
    else if (e.key === "ArrowLeft") next = (i - 1 + tabs.length) % tabs.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = tabs.length - 1;
    if (next < 0) return;
    e.preventDefault();
    setChosen(tabs[next]);
    tabRefs.current[next]?.focus();
  };

  const shown = active === "compare" ? null : items.find((i) => i.r.id === active);

  return (
    <aside
      aria-label="Ski resort facts"
      className="pointer-events-none absolute bottom-24 left-4 z-20 flex max-h-[min(50dvh,calc(100dvh-14rem))] w-[min(20rem,calc(100vw-2rem))] flex-col sm:bottom-auto sm:left-6 sm:top-20 sm:max-h-[calc(100dvh-12rem)] motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-left-2 motion-safe:duration-200"
    >
      <Glass className="pointer-events-auto flex min-h-0 flex-col rounded-2xl" refract={false}>
        <div className="flex items-center gap-2 px-3 pb-2 pt-3">
          {tabs.length > 1 ? (
            <div role="tablist" aria-label="Resort view" className="flex min-w-0 flex-1 gap-0.5 overflow-x-auto rounded-lg bg-foreground/[0.05] p-0.5 [scrollbar-width:none]">
              {tabs.map((t, i) => (
                <button
                  key={t}
                  ref={(el) => {
                    tabRefs.current[i] = el;
                  }}
                  type="button"
                  role="tab"
                  id={`${tabId}-tab-${i}`}
                  aria-selected={t === active}
                  aria-controls={open ? `${tabId}-panel` : undefined}
                  tabIndex={t === active ? 0 : -1}
                  onClick={() => {
                    setChosen(t);
                    setOpen(true);
                  }}
                  onKeyDown={(e) => onTabKey(e, i)}
                  className={cn(
                    "min-w-0 flex-1 basis-auto truncate rounded-md px-2.5 py-1 text-[12px] font-medium outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-foreground/40",
                    t === active ? "bg-background/90 text-foreground shadow-[0_1px_2px_rgba(0,0,0,0.08)]" : "text-foreground/60 hover:text-foreground/85",
                  )}
                >
                  {tabLabel(t)}
                </button>
              ))}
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
          <div
            id={`${tabId}-panel`}
            role={tabs.length > 1 ? "tabpanel" : undefined}
            aria-labelledby={tabs.length > 1 ? `${tabId}-tab-${tabs.indexOf(active)}` : undefined}
            aria-label={tabs.length > 1 ? undefined : "Resort facts"}
            // Scrolls, so it takes focus: keyboard users can scroll it with the arrows.
            tabIndex={0}
            className="min-h-0 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-foreground/40 overflow-y-auto overscroll-contain px-3 pb-6 [mask-image:linear-gradient(to_bottom,#000_calc(100%-1.25rem),transparent)] [scrollbar-width:thin]"
          >
            {shown ? (
              <ResortView r={shown.r} color={shown.color} units={units} />
            ) : (
              <CompareView a={items[0]} b={items[1]} units={units} />
            )}
            <p className="mt-4 text-[10.5px] leading-snug text-foreground/45">
              Measured from OpenStreetMap trail data (OpenSkiMap), so totals can differ from a resort&apos;s own figures.
            </p>
          </div>
        )}
      </Glass>
    </aside>
  );
}
