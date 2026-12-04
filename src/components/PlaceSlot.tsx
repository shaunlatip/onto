"use client";

import { Fragment, useRef, useState } from "react";
import GeocodeInput, { type WorldLock } from "@/components/GeocodeInput";
import type { SpanColor } from "@/lib/colors";
import { MAX_PARTS, type PlaceGeometry, type PlacePart } from "@/lib/types";
import { cn } from "@/lib/utils";

/** Phosphor plus (bold weight reads at text size). */
function PlusIcon() {
  return (
    <svg width="0.62em" height="0.62em" viewBox="0 0 256 256" fill="currentColor" aria-hidden>
      <path d="M228,128a12,12,0,0,1-12,12H140v76a12,12,0,0,1-24,0V140H40a12,12,0,0,1,0-24h76V40a12,12,0,0,1,24,0v76h76A12,12,0,0,1,228,128Z" />
    </svg>
  );
}

const lockOf = (parts: PlacePart[]): WorldLock | undefined => {
  const w = parts[0];
  if (!w) return undefined;
  return w.world
    ? { key: w.world.id, name: w.world.name }
    : { key: "earth", name: "real places" };
};

interface PlaceSlotProps {
  parts: PlacePart[];
  /** One per part, in order. */
  colors: SpanColor[];
  onChange: (parts: PlacePart[]) => void;
  onRefine: (id: string, geometry: PlaceGeometry) => void;
  placeholder: string;
  autoFocus?: boolean;
}

/** One side of the sentence: a single place, or up to MAX_PARTS combined and
 *  read as English ("Miami-Dade County and Monroe County"). Once the side has
 *  a place, hovering it reveals a small "+" after the last name, the only
 *  nudge toward combining; on touch, where there's no hover, it sits there
 *  faintly. Picking from it opens one more field at the end of the list. */
export default function PlaceSlot({
  parts,
  colors,
  onChange,
  onRefine,
  placeholder,
  autoFocus,
}: PlaceSlotProps) {
  const [adding, setAdding] = useState(false);
  const rootRef = useRef<HTMLSpanElement>(null);

  // After a part or the add field unmounts, keep keyboard focus in the slot
  // (on the named button) instead of letting it fall to <body>.
  const refocus = (selector: string, index: number | "last") =>
    requestAnimationFrame(() => {
      if (document.activeElement && document.activeElement !== document.body) return;
      const els = rootRef.current?.querySelectorAll<HTMLElement>(selector);
      if (!els?.length) return;
      (index === "last" ? els[els.length - 1] : els[Math.min(index, els.length - 1)]).focus();
    });

  if (!parts.length) {
    return (
      <GeocodeInput
        value={null}
        color={null}
        onRefine={onRefine}
        onSelect={(p) => onChange([p])}
        placeholder={placeholder}
        autoFocus={autoFocus}
      />
    );
  }

  const count = parts.length + (adding ? 1 : 0);
  // "A, B and C": the comma rides on the name before it and "and" on the name
  // after it, so a wrapped line never starts with a stray comma.
  const lead = (i: number) => (i > 0 && i === count - 1 ? "and " : null);
  const trail = (i: number) => (i < count - 2 ? "," : null);
  const canAdd = parts.length < MAX_PARTS && !adding;
  const others = (i: number) => parts.filter((_, j) => j !== i);

  return (
    <span ref={rootRef} className="group/slot">
      {parts.map((part, i) => (
        <Fragment key={part.id}>
          {i > 0 && " "}
          <span
            className="relative whitespace-nowrap"
            data-nudge-host={i === parts.length - 1 && canAdd ? "" : undefined}
          >
          {lead(i)}
          <GeocodeInput
            value={part}
            color={colors[i] ?? null}
            placeholder={placeholder}
            onRefine={onRefine}
            onSelect={(p) => {
              // Re-picking a place already in the list just drops the copy.
              const next = parts.map((x, j) => (j === i ? p : x));
              onChange(next.filter((x, j) => next.findIndex((y) => y.id === x.id) === j));
            }}
            onRemove={
              parts.length > 1
                ? () => {
                    onChange(others(i));
                    refocus("button[data-part]", Math.max(0, i - 1));
                  }
                : undefined
            }
            worldLock={parts.length > 1 ? lockOf(others(i)) : undefined}
          />
          {trail(i)}
          {i === parts.length - 1 && canAdd && (
            <AddNudge onAdd={() => setAdding(true)} />
          )}
          </span>
        </Fragment>
      ))}
      {adding && (
        <>
          {" "}
          {lead(parts.length)}
          <GeocodeInput
            value={null}
            color={null}
            placeholder="another place"
            // oxlint-disable-next-line jsx-a11y/no-autofocus -- the user just pressed "+"; the new field is where they type next
            autoFocus
            worldLock={lockOf(parts)}
            onRefine={onRefine}
            onSelect={(p) => {
              setAdding(false);
              if (!parts.some((x) => x.id === p.id)) onChange([...parts, p]);
              refocus("button[data-part]", "last");
            }}
            onCancel={() => {
              setAdding(false);
              refocus("button[data-add]", 0);
            }}
          />
        </>
      )}
    </span>
  );
}

/** The "+" for a side's last name. It sits over the end of the name, which
 *  fades out beneath it (see [data-nudge-host] in globals.css), so showing it
 *  never changes the sentence's width. Shown on hover of the side after a short
 *  hover-intent delay, at once on keyboard focus, and faintly on touch, where
 *  it gets its own space instead since nothing moves there. */
function AddNudge({ onAdd }: { onAdd: () => void }) {
  return (
    <button
      type="button"
      data-add
      onClick={onAdd}
      aria-label="Add another place to this side"
      title="Add another place"
      className={cn(
        "absolute right-0 top-1/2 inline-grid h-[1.05em] w-[1.05em] -translate-y-[42%] cursor-pointer place-items-center rounded-full outline-none",
        "bg-foreground/[0.07] text-foreground/60 transition-[opacity,background-color,color,scale] duration-150 ease-out-soft",
        "opacity-0 group-hover/slot:opacity-100 group-hover/slot:delay-[120ms] focus-visible:opacity-100 focus-visible:delay-0 focus-visible:ring-2 focus-visible:ring-foreground/40 [@media(hover:none)]:opacity-60",
        "hover:bg-foreground/[0.12] hover:text-foreground active:scale-90",
        // a comfortable hit area beyond the small glyph
        "before:absolute before:-inset-1.5",
      )}
    >
      <PlusIcon />
    </button>
  );
}
