"use client";

import { useState } from "react";
import { Glass } from "@/components/Glass";
import MorphText from "@/components/MorphText";
import { takesThe } from "@/lib/article";
import type { SpanColor } from "@/lib/colors";
import {
  formatMultiple,
  type AreaUnit,
  type Readout as ReadoutData,
} from "@/lib/geo";
import { cn } from "@/lib/utils";

const KM2_PER_MI2 = 2.589988;
const KM_PER_MI = 1.609344;
const METRICS = ["size", "width", "height"] as const;
type Metric = (typeof METRICS)[number];

function fmtNum(km: number, isArea: boolean, unit: AreaUnit): string {
  const v = unit === "km" ? km : km / (isArea ? KM2_PER_MI2 : KM_PER_MI);
  return v < 10 ? v.toFixed(1) : Math.round(v).toLocaleString("en-US");
}

interface ReadoutProps {
  data: ReadoutData;
  referenceColor: SpanColor;
  targetColor: SpanColor;
}

/** The comparison as one sentence — ratio and both figures included — without
 *  any surrounding chrome. Two size variants: `card` (desktop centered
 *  readout) and `bar` (the compact mobile bottom bar, tucked beside the
 *  kebab). Alignment comes from the wrapper. */
export function ReadoutContent({
  data,
  referenceColor,
  targetColor,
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
  const word =
    "pointer-events-auto -mx-0.5 cursor-pointer rounded-[4px] px-0.5 underline decoration-foreground/35 decoration-dotted decoration-[1.5px] underline-offset-[5px] outline-none transition-colors hover:bg-foreground/[0.08] hover:text-foreground focus-visible:ring-2 focus-visible:ring-foreground/40";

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

  // "The United States is 1,830× the size of Jakarta, 9,406,030 km² to 5,140 km²."
  return (
    <p
      className={cn(
        "text-balance font-medium tracking-tight text-foreground/75",
        variant === "bar"
          ? "text-sm leading-normal sm:text-base"
          : "text-lg leading-relaxed",
      )}
    >
      {takesThe(data.familiarName) && "The "}
      <MorphText
        text={data.familiarName}
        className="font-semibold transition-colors duration-300"
        style={{ color: referenceColor.ink }}
      />{" "}
      is{" "}
      {sameSize ? (
        <>about the same {metricBtn} as</>
      ) : (
        <>
          <MorphText text={ratioLabel} className="tabular font-semibold text-foreground" />{" "}
          the {metricBtn} of
        </>
      )}{" "}
      {takesThe(data.newName) && "the "}
      <MorphText
        text={data.newName}
        className="font-semibold transition-colors duration-300"
        style={{ color: targetColor.ink }}
      />
      {", "}
      <span className="text-foreground/60">
        <MorphText text={fmtNum(pair.familiar, isArea, unit)} className="tabular" />{" "}
        {unitBtn} to{" "}
        <MorphText text={fmtNum(pair.new, isArea, unit)} className="tabular" />{" "}
        {unitBtn}
      </span>
      .
    </p>
  );
}

/** Desktop readout — a centered glass card, bottom-center. Mobile renders the
 *  same content fused into the bottom-bar pill (see BottomBar). */
export default function Readout({
  data,
  referenceColor,
  targetColor,
}: ReadoutProps) {
  return (
    <Glass
      // `!`: .span-elastic's unlayered `max-width: 100%` would otherwise win.
      // The 10rem keeps the card clear of the bottom-right map controls.
      className="span-elastic group pointer-events-auto relative max-w-[min(calc(100vw-10rem),32rem)]! rounded-2xl px-5 py-4 text-center"
      refract={false}
    >
      <div className="pointer-events-none absolute inset-0 rounded-[inherit] bg-foreground/[0.03] opacity-0 transition-opacity duration-300 group-hover:opacity-100" />
      <ReadoutContent
        data={data}
        referenceColor={referenceColor}
        targetColor={targetColor}
        variant="card"
      />
    </Glass>
  );
}
