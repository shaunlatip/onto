"use client";

import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { Glass } from "@/components/Glass";
import MorphText from "@/components/MorphText";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ShimmerGroup } from "@/components/ui/shimmer";
import { takesThe } from "@/lib/article";
import type { SpanColor } from "@/lib/colors";
import { buildPlace } from "@/lib/geo";
import { clipSelectedGeometry, prefetchLandMask } from "@/lib/landmask";
import { geocode, type GeocodeResult } from "@/lib/nominatim";
import type { Place } from "@/lib/types";
import { cn } from "@/lib/utils";

/** OSM addresstypes arrive as raw keys ("state_district", "ISO3166-2-lvl4");
 *  show them as sentence-case words. */
function kindLabel(kind: string): string {
  if (/^iso3166/i.test(kind)) return "Region";
  const words = kind.replace(/[_-]+/g, " ").trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

interface GeocodeInputProps {
  value: Place | null;
  /** Session color once selected; null while empty (neutral typing). */
  color: SpanColor | null;
  onSelect: (place: Place) => void;
  placeholder: string;
  autoFocus?: boolean;
}

export default function GeocodeInput({
  value,
  color,
  onSelect,
  placeholder,
  autoFocus,
}: GeocodeInputProps) {
  const listId = useId();
  const rootRef = useRef<HTMLSpanElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const valueRef = useRef<HTMLButtonElement>(null);
  const dropRef = useRef<HTMLDivElement>(null);
  // Set when the field is about to swap back to the value button while it
  // holds focus, so focus follows to the button instead of dropping to <body>.
  const refocusValue = useRef(false);

  const [editing, setEditing] = useState(!value);
  const [query, setQuery] = useState("");
  // Only search/open once the user actually edits — a pre-filled value stays quiet.
  const [touched, setTouched] = useState(false);
  const [results, setResults] = useState<GeocodeResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [selecting, setSelecting] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const open = editing && touched && query.trim().length >= 2;
  // The listbox exists only once there are results; loading and "no places"
  // are status text, not an (empty) listbox.
  const listOpen = open && results.length > 0;
  const activeResult = selecting
    ? results.find((r) => r.id === selecting)
    : results.filter((r) => r.geometry)[active];
  const activeIndex = activeResult ? results.indexOf(activeResult) : -1;
  const optionId = (i: number) => `${listId}-option-${i}`;

  function onChange(next: string) {
    setQuery(next);
    setTouched(true);
    if (next.trim().length >= 2) {
      setLoading(true);
    } else {
      setLoading(false);
      setResults([]);
    }
  }

  // Debounced search with in-flight cancellation. All setState happens inside
  // async callbacks; `loading` is primed in onChange so there's no empty flash.
  useEffect(() => {
    const q = query.trim();
    if (!editing || !touched || q.length < 2) return;
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      geocode(q, ctrl.signal)
        .then((r) => {
          setResults(r);
          setActive(0);
          setLoading(false);
        })
        .catch((err) => {
          if (err?.name !== "AbortError") setLoading(false);
        });
    }, 280);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [query, editing, touched]);

  // Close on outside click — but not when clicking inside the portalled menu.
  useEffect(() => {
    if (!editing) return;
    const onDoc = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!rootRef.current?.contains(t) && !dropRef.current?.contains(t)) {
        setEditing(!value ? true : false);
        setQuery("");
      }
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [editing, value]);

  // Position the portalled menu under the field (fixed; survives parent
  // stacking/overflow). Imperative style writes only — no re-render churn.
  // Tracked every frame (not just on open/resize/scroll) because the field
  // itself drifts horizontally as you type: the composer pill grows/shrinks
  // under `field-sizing: content`, which is neither a resize nor a scroll —
  // a one-shot placement would anchor to the field's position at open time
  // and drift out of sync as the row keeps resizing.
  useEffect(() => {
    if (!open) return;
    const place = () => {
      const r = rootRef.current?.getBoundingClientRect();
      const d = dropRef.current;
      if (!r || !d) return;
      const width = d.offsetWidth;
      // Shift left by the row's inner padding so result text lines up with the
      // field's text (the "P" of Paris over the "P" of Paris below).
      const desired = r.left - 16;
      const left = Math.max(
        12,
        Math.min(desired, window.innerWidth - width - 12),
      );
      d.style.left = `${left}px`;
      d.style.top = `${r.bottom + 12}px`;
    };
    place();
    let raf = requestAnimationFrame(function loop() {
      place();
      raf = requestAnimationFrame(loop);
    });
    return () => cancelAnimationFrame(raf);
  }, [open]);

  /** `fromKeyboard`: an Enter pick hands focus to the chosen place. A pointer
   *  pick doesn't — the field held focus-visible, so the name would light up
   *  with a keyboard ring right after a click. */
  async function choose(r: GeocodeResult, fromKeyboard: boolean) {
    if (!r.geometry) return;
    if (selecting) return;
    setSelecting(r.id);
    const geometry = r.needsLandClip
      ? await clipSelectedGeometry(r.geometry)
      : r.geometry;
    const place = buildPlace(
      { type: "Feature", geometry, properties: {} },
      { id: r.id, label: r.label, shortLabel: r.shortLabel },
    );
    onSelect(place);
    refocusValue.current =
      fromKeyboard && document.activeElement === inputRef.current;
    setEditing(false);
    setQuery("");
    setTouched(false);
    setResults([]);
    setSelecting(null);
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    const selectable = results.filter((r) => r.geometry);
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => Math.min(i + 1, selectable.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (selectable[active]) choose(selectable[active], true);
    } else if (e.key === "Escape") {
      // Close the menu. An empty field keeps focus (combobox convention); a
      // field editing a chosen place swaps back to it, focus following.
      e.preventDefault();
      if (value) {
        refocusValue.current = true;
        setEditing(false);
      }
      setQuery("");
    }
  }

  // Arrowing past the visible rows scrolls the highlighted option into view.
  useEffect(() => {
    if (!listOpen || activeIndex < 0) return;
    document
      .getElementById(`${listId}-option-${activeIndex}`)
      ?.scrollIntoView({ block: "nearest" });
  }, [listOpen, activeIndex, listId]);

  useEffect(() => {
    if (editing || !refocusValue.current) return;
    refocusValue.current = false;
    valueRef.current?.focus();
  }, [editing]);

  function beginEdit() {
    setEditing(true);
    // Pre-fill with the current value so the field keeps its width (no jump on
    // press); select-all so the first keystroke replaces it.
    setQuery(value?.shortLabel ?? "");
    setTouched(false);
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
  }

  return (
    <span ref={rootRef} className="relative inline-flex items-baseline">
      {/* "the" joins the sentence once a place that needs it is chosen ("on
          the United States"); it's sentence text, so it keeps the neutral ink. */}
      {!editing && value && takesThe(value.shortLabel) && (
        <span className="span-morph whitespace-pre">the </span>
      )}
      {!editing && value ? (
        <button
          ref={valueRef}
          type="button"
          onClick={beginEdit}
          style={{ color: color?.ink }}
          className="cursor-pointer rounded-sm outline-none transition-opacity hover:opacity-75 focus-visible:ring-2 focus-visible:ring-current/40 focus-visible:ring-offset-2"
        >
          <MorphText text={value.shortLabel} />
        </button>
      ) : (
        <input
          ref={inputRef}
          value={query}
          autoFocus={autoFocus}
          spellCheck={false}
          autoComplete="off"
          placeholder={value?.shortLabel ?? placeholder}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={onKeyDown}
          onFocus={() => {
            setEditing(true);
            // Warm the land mask in the background while the user types, so the
            // in-browser clip on selection is instant rather than waiting on a
            // multi-MB download at click time.
            prefetchLandMask();
          }}
          role="combobox"
          aria-expanded={listOpen}
          aria-controls={listId}
          aria-activedescendant={
            listOpen && activeIndex >= 0 ? optionId(activeIndex) : undefined
          }
          aria-autocomplete="list"
          style={{ color: color?.ink, caretColor: "#171717" }}
          className="min-w-[2ch] [field-sizing:content] bg-transparent text-left text-foreground outline-none placeholder:text-foreground/35"
        />
      )}

      {open &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={dropRef}
            style={{ position: "fixed", left: 0, top: 0, zIndex: 60 }}
            className="w-[min(23rem,calc(100vw-2rem))]"
          >
            <Glass
              refract={false}
              className="rounded-2xl text-left text-base font-normal tracking-normal text-foreground"
            >
            {loading && results.length === 0 ? (
              <>
              <span role="status" className="sr-only">
                Searching…
              </span>
              <ul aria-hidden className="space-y-1 p-2">
                {[0, 1, 2, 3].map((i) => (
                  <li
                    key={i}
                    className="flex items-center justify-between gap-3 px-2 py-2"
                  >
                    <span className="flex-1 space-y-1.5">
                      <span className="block h-3 w-1/3 rounded-full bg-foreground/10" />
                      <span className="block h-2.5 w-2/3 rounded-full bg-foreground/[0.07]" />
                    </span>
                    <span className="h-3.5 w-10 rounded-full bg-foreground/[0.07]" />
                  </li>
                ))}
              </ul>
              </>
            ) : results.length === 0 ? (
              <div role="status" className="px-4 py-3 text-sm text-muted-foreground">
                No places found
              </div>
            ) : (
              // The scrolling viewport is the listbox itself. Options never take
              // focus: it stays in the field, which points at the highlighted
              // one via aria-activedescendant.
              <ScrollArea
                viewportClassName="max-h-72"
                viewportProps={{ id: listId, role: "listbox", "aria-label": "Places" }}
              >
              {/* While a pick's boundary loads, one shimmer sweeps every
                  string in the list; the picked row keeps its highlight. */}
              <ShimmerGroup active={!!selecting} className="py-1.5">
                {results.map((r, i) => {
                  const selectableIndex = results
                    .slice(0, i)
                    .filter((x) => x.geometry).length;
                  const isActive = i === activeIndex;
                  const unavailable = !r.geometry || !!selecting;
                  const detail = r.geometry
                    ? // `?? label`: responses cached before `detail` existed
                      (r.detail ?? r.label)
                    : "No boundary available";
                  return (
                    // Keyboard selection lives on the combobox field (arrows +
                    // Enter); a click here is the pointer path to the same pick.
                    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events -- options never hold focus (aria-activedescendant); keys go to the field
                    <div
                      key={r.id}
                      id={optionId(i)}
                      role="option"
                      tabIndex={-1}
                      aria-selected={isActive}
                      aria-disabled={unavailable || undefined}
                      aria-busy={selecting === r.id || undefined}
                      title={r.label}
                      onMouseEnter={() =>
                        r.geometry && !selecting && setActive(selectableIndex)
                      }
                      // Pressing an option must not blur the field: focus stays
                      // put through a pointer pick, then follows to the place.
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => !unavailable && choose(r, false)}
                      className={cn(
                        "flex w-full items-center gap-3 px-4 py-2 text-left transition-colors",
                        r.geometry
                          ? "cursor-pointer"
                          : "cursor-default opacity-45",
                        isActive && "bg-foreground/[0.06]",
                      )}
                    >
                        <span className="min-w-0 flex-1">
                          <span
                            data-shimmer
                            className="block truncate text-sm font-medium text-foreground"
                          >
                            {r.shortLabel}
                          </span>
                          {detail && (
                            <span
                              data-shimmer
                              className="block truncate text-xs text-muted-foreground"
                            >
                              {detail}
                            </span>
                          )}
                        </span>
                        <span className="shrink-0 rounded-full bg-foreground/[0.06] px-2 py-0.5 text-[11px] font-medium text-foreground/65">
                          <span data-shimmer>{kindLabel(r.kind)}</span>
                        </span>
                    </div>
                  );
                })}
              </ShimmerGroup>
              </ScrollArea>
            )}
            </Glass>
          </div>,
          document.body,
        )}
    </span>
  );
}
