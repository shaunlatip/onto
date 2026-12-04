"use client";

import { useState } from "react";
import { Glass } from "@/components/Glass";
import MorphText from "@/components/MorphText";
import { splitThe, takesThe } from "@/lib/article";
import type { SpanColor } from "@/lib/colors";
import {
  formatMultiple,
  type AreaUnit,
  type Readout as ReadoutData,
} from "@/lib/geo";
import { cn } from "@/lib/utils";

const KM2_PER_MI2 = 2.589988;
const KM_PER_MI = 1.609344;
const METRICS = ["size", "length", "width", "height"] as const;
type Metric = (typeof METRICS)[number];

/** Past this many names a side reads "A, B and 3 others" — the composer above
 *  already lists every one. */
const MAX_LISTED = 3;

/** Each side's part colors, in the same order as its readout names. */
export interface ReadoutColors {
  reference: SpanColor[];
  target: SpanColor[];
}

/** One side's names, each in its part's color, as running English: "the Bay
 *  Area", "Miami-Dade County and Monroe County", "A, B and 3 others". */
function NameList({
  names,
  colors,
  capitalize,
}: {
  names: string[];
  colors: SpanColor[];
  capitalize?: boolean;
}) {
  const shown = names.length > MAX_LISTED ? names.slice(0, MAX_LISTED - 1) : names;
  const others = names.length - shown.length;
  const items = shown.map((full, i) => {
    // A name with its own "The" ("The North") reads "the North" mid-sentence.
    const { the, rest: n } = splitThe(full);
    const article =
      the || takesThe(n) ? (capitalize && i === 0 ? "The " : "the ") : "";
    let sep = ", ";
    if (i === 0) sep = "";
    else if (i === shown.length - 1 && !others) sep = " and ";
    return (
      <span key={`${i}-${n}`}>
        {sep}
        {article}
        <MorphText
          text={n}
          className="font-semibold transition-colors duration-300"
          style={{ color: colors[i]?.ink }}
        />
      </span>
    );
  });
  return (
    <>
      {items}
      {others > 0 && ` and ${others} others`}
    </>
  );
}

function fmtNum(km: number, isArea: boolean, unit: AreaUnit): string {
  const v = unit === "km" ? km : km / (isArea ? KM2_PER_MI2 : KM_PER_MI);
  return v < 10 ? v.toFixed(1) : Math.round(v).toLocaleString("en-US");
}

interface ReadoutProps {
  data: ReadoutData;
  colors: ReadoutColors;
}

/** The comparison — ratio and both figures — without any surrounding chrome.
 *  Two layouts: `card` (desktop centered readout, one sentence) and `bar` (the
 *  compact mobile bottom bar beside the kebab, claim over figures). Alignment
 *  comes from the wrapper. */
export function ReadoutContent({
  data,
  colors,
  variant,
}: ReadoutProps & { variant: "card" | "bar" }) {
  const [metric, setMetric] = useState<Metric>("size");
  const [unit, setUnit] = useState<AreaUnit>("km");

  const pair = data[metric];
  const ratio = pair.familiar / pair.new;
  const sameSize = ratio >= 0.92 && ratio <= 1.08;
  const ratioLabel = formatMultiple(ratio);
  const isArea = metric === "size";
  const unitLabel = isArea
    ? unit === "km"
      ? "km²"
      : "mi²"
    : unit === "km"
      ? "km"
      : "mi";

  const cycleMetric = () =>
    setMetric((m) => METRICS[(METRICS.indexOf(m) + 1) % METRICS.length]);
  const toggleUnit = () => setUnit((u) => (u === "km" ? "mi" : "km"));

  // The switchable words carry a dotted underline at rest, so they read as
  // controls without hover (touch has none). The negative margin cancels the
  // padding, so each word sits exactly where plain text would.
  const word = cn(
    "pointer-events-auto -mx-0.5 cursor-pointer rounded-[4px] px-0.5 underline decoration-foreground/35 decoration-dotted decoration-[1.5px] outline-none transition-colors hover:bg-foreground/[0.08] hover:text-foreground focus-visible:ring-2 focus-visible:ring-foreground/40",
    variant === "bar" ? "underline-offset-[4px]" : "underline-offset-[5px]",
  );

  const metricBtn = (
    <button type="button" onClick={cycleMetric} className={word} title="Switch metric">
      <MorphText text={metric} />
    </button>
  );
  const unitBtn = (
    <button type="button" onClick={toggleUnit} className={word} title="Switch units">
      <MorphText text={unitLabel} />
    </button>
  );

  const claim = (
    <>
      <NameList names={data.familiarNames} colors={colors.reference} capitalize />{" "}
      {data.familiarNames.length > 1 ? "are" : "is"}{" "}
      {sameSize ? (
        <>about the same {metricBtn} as</>
      ) : (
        <>
          <MorphText text={ratioLabel} className="tabular font-semibold text-foreground" />{" "}
          the {metricBtn} of
        </>
      )}{" "}
      <NameList names={data.newNames} colors={colors.target} />
    </>
  );
  const figures = (
    <>
      <MorphText text={fmtNum(pair.familiar, isArea, unit)} className="tabular" />{" "}
      {unitBtn} to{" "}
      <MorphText text={fmtNum(pair.new, isArea, unit)} className="tabular" />{" "}
      {unitBtn}
    </>
  );

  // Phone width can't hold the sentence on one line, so the bar splits it in
  // two tiers: the claim, then the figures as a smaller row. Inks run darker
  // than the card's: on a phone the bar mostly sits over the space background,
  // where the glass goes mid-grey (~0.35 luminance) and 75%/60% ink fall
  // below 4.5:1.
  if (variant === "bar") {
    return (
      <p className="text-pretty text-sm font-medium leading-snug tracking-tight text-foreground/90">
        <span className="block">{claim}</span>
        <span className="mt-1 block text-xs font-normal tracking-normal text-foreground/80">
          {figures}
        </span>
      </p>
    );
  }

  // "The United States is 1,830× the size of Jakarta, 9,406,030 km² to 5,140 km²."
  return (
    <p className="text-balance text-lg font-medium leading-relaxed tracking-tight text-foreground/75">
      {claim}
      {", "}
      <span className="text-foreground/60">{figures}</span>.
    </p>
  );
}

/** Desktop readout — a centered glass card, bottom-center. Mobile renders the
 *  same content fused into the bottom-bar pill (see BottomBar). */
export default function Readout({
  data,
  colors,
}: ReadoutProps) {
  return (
    <Glass
      // One line by default: the card is as wide as the sentence and only
      // wraps once it would reach the bottom-right map controls (the 10rem).
      // `!`: .span-elastic's unlayered `max-width: 100%` would otherwise win.
      className="span-elastic group pointer-events-auto relative max-w-[calc(100vw-10rem)]! rounded-2xl px-5 py-4 text-center"
      refract={false}
    >
      <div className="pointer-events-none absolute inset-0 rounded-[inherit] bg-foreground/[0.03] opacity-0 transition-opacity duration-300 group-hover:opacity-100" />
      <ReadoutContent
        data={data}
        colors={colors}
        variant="card"
      />
    </Glass>
  );
}
