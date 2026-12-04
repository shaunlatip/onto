"use client";

import { Fragment, useRef, useState } from "react";
import GeocodeInput, { type WorldLock } from "@/components/GeocodeInput";
import type { SpanColor } from "@/lib/colors";
import { MAX_PARTS, type PlacePart } from "@/lib/types";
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
  color: SpanColor | null;
  onChange: (parts: PlacePart[]) => void;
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
  color,
  onChange,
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
          <span className="whitespace-nowrap">
          {lead(i)}
          <GeocodeInput
            value={part}
            color={color}
            placeholder={placeholder}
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
            color={color}
            placeholder="another place"
            // oxlint-disable-next-line jsx-a11y/no-autofocus -- the user just pressed "+"; the new field is where they type next
            autoFocus
            worldLock={lockOf(parts)}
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

/** The "+" after a side's last name. Revealed by width (not just opacity) so
 *  the resting sentence has no gap where the button waits; the pill eases to
 *  fit. Shown on hover of the side, on keyboard focus, and faintly on touch. */
function AddNudge({ onAdd }: { onAdd: () => void }) {
  return (
    <span
      className={cn(
        "inline-grid grid-cols-[0fr] align-baseline transition-[grid-template-columns] duration-200 ease-out-soft",
        "group-hover/slot:grid-cols-[1fr] has-[:focus-visible]:grid-cols-[1fr] [@media(hover:none)]:grid-cols-[1fr]",
      )}
    >
      <span className="min-w-0 overflow-hidden">
        <button
          type="button"
          data-add
          onClick={onAdd}
          aria-label="Add another place to this side"
          title="Add another place"
          className={cn(
            "relative ml-[0.22em] inline-grid h-[1.05em] w-[1.05em] translate-y-[0.08em] cursor-pointer place-items-center rounded-full outline-none",
            "bg-foreground/[0.07] text-foreground/55 transition-[opacity,background-color,color,scale] duration-150 ease-out-soft",
            "opacity-0 group-hover/slot:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-foreground/40 [@media(hover:none)]:opacity-60",
            "hover:bg-foreground/[0.12] hover:text-foreground active:scale-90",
            // a comfortable hit area beyond the small glyph
            "before:absolute before:-inset-1.5",
          )}
        >
          <PlusIcon />
        </button>
      </span>
    </span>
  );
}
