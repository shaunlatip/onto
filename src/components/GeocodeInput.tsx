"use client";

import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { Glass } from "@/components/Glass";
import MorphText from "@/components/MorphText";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ShimmerGroup } from "@/components/ui/shimmer";
import { splitThe, takesThe } from "@/lib/article";
import type { SpanColor } from "@/lib/colors";
import {
  DETAIL_TIMEOUT_MS,
  fetchBoundary,
  PREVIEW_GRACE_MS,
  timeout,
  WAIT_FOR_DETAIL_BELOW,
} from "@/lib/boundary";
import { clipSelectedGeometry, prefetchLandMask } from "@/lib/landmask";
import { loadResort, prefetchSkiIndex, resortGeometry } from "@/lib/ski";
import { detailThreshold, PREVIEW_THRESHOLD } from "@/lib/osm";
import { geocode, type GeocodeResult } from "@/lib/nominatim";
import type { PlaceGeometry, PlacePart } from "@/lib/types";
import { cn } from "@/lib/utils";
import {
  loadedWorld,
  loadWorld,
  placesIn,
  prefetchWorldIndex,
  worldOpenZones,
  worldPlaceGeometry,
  worldSuggestions,
} from "@/lib/worlds";

/** OSM addresstypes arrive as raw keys ("state_district", "ISO3166-2-lvl4");
 *  show them as sentence-case words. */
function kindLabel(kind: string): string {
  if (/^iso3166/i.test(kind)) return "Region";
  const words = kind.replace(/[_-]+/g, " ").trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The world a slot's other parts live in; picks from any other world can't
 *  join them (two maps can't share one outline). */
export interface WorldLock {
  /** world id, or "earth" */
  key: string;
  /** "Leonida", or "real places" */
  name: string;
}

const worldKey = (r: { world?: { id: string } }) => r.world?.id ?? "earth";

function landClipped(r: GeocodeResult, g: PlaceGeometry): Promise<PlaceGeometry> {
  return r.needsLandClip ? clipSelectedGeometry(g) : Promise.resolve(g);
}

/** Whether a live OSM result has a finer boundary worth a second request. A
 *  place big enough (a large state, a country) already gets a preview as fine
 *  as the detailed fetch would be. */
function wantsDetail(r: GeocodeResult): r is GeocodeResult & { osm: string; diag: number } {
  return !!r.osm && !!r.diag && detailThreshold(r.diag) < PREVIEW_THRESHOLD;
}

/** A result's outline to show now, and, when that's only the search preview,
 *  the detailed one still on its way. A fictional place's comes with its
 *  world's download. A live OSM place shows its detailed boundary (sized to
 *  the place, see /api/boundary) when it arrives quickly or the place is small;
 *  a big place shows the preview at once and resolves to detail after. Every
 *  OSM boundary is clipped to land first. */
async function resultGeometry(r: GeocodeResult): Promise<{
  geometry: PlaceGeometry | null;
  detail?: Promise<PlaceGeometry | null>;
}> {
  if (r.world) return { geometry: await worldPlaceGeometry(r.world.id, r.id) };
  if (r.ski) return { geometry: await resortGeometry(r.ski.id) };
  if (!r.geometry) return { geometry: null };
  if (!wantsDetail(r)) return { geometry: await landClipped(r, r.geometry) };

  const detail = fetchBoundary(r.osm, r.diag).then((g) =>
    g ? landClipped(r, g) : null,
  );
  const small = r.diag < WAIT_FOR_DETAIL_BELOW;
  const early = await Promise.race([
    detail,
    timeout(small ? DETAIL_TIMEOUT_MS : PREVIEW_GRACE_MS),
  ]);
  if (early) return { geometry: early };
  return { geometry: await landClipped(r, r.geometry), detail };
}

/** The menu's second line for a result. */
function resultDetail(r: GeocodeResult): string {
  if (!r.geometry && !r.world && !r.ski) return "No boundary available";
  // `?? label`: responses cached before `detail` existed
  return r.detail ?? r.label;
}

function scaleNote(worldId: string): string | undefined {
  const w = loadedWorld(worldId);
  if (!w) return undefined;
  return `${w.name} (${w.franchise}). Scale, ${w.confidence} confidence: ${w.basis}`;
}

interface GeocodeInputProps {
  value: PlacePart | null;
  /** Session color once selected; null while empty (neutral typing). */
  color: SpanColor | null;
  onSelect: (part: PlacePart) => void;
  /** A picked place's detailed outline arrived after its preview was shown. */
  onRefine?: (id: string, geometry: PlaceGeometry) => void;
  placeholder: string;
  autoFocus?: boolean;
  /** Offered when this pick can leave its slot (the slot has others). */
  onRemove?: () => void;
  /** Set on the "add another" field: it closes when left empty. */
  onCancel?: () => void;
  worldLock?: WorldLock;
}

type Row =
  | { type: "result"; r: GeocodeResult; blocked?: string }
  | { type: "remove" };

export default function GeocodeInput({
  value,
  color,
  onSelect,
  onRefine,
  placeholder,
  autoFocus,
  onRemove,
  onCancel,
  worldLock,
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
  const [failed, setFailed] = useState(false);
  const [active, setActive] = useState(0);
  // Suggestions for an empty field the user deliberately clicked into (or
  // arrowed down in), never on the page's autofocus. An "add another" field
  // opens with them, since pressing "+" was the deliberate act.
  const [suggestOpen, setSuggestOpen] = useState(!!onCancel);
  const [suggestions, setSuggestions] = useState<GeocodeResult[]>([]);

  const q = query.trim();
  const searching = editing && touched && q.length >= 2;
  const removing = editing && touched && !q && !!value && !!onRemove;
  const suggesting =
    editing && !q && !removing && suggestOpen && suggestions.length > 0;
  const open = searching || removing || suggesting;

  const block = (r: GeocodeResult) =>
    worldLock && worldKey(r) !== worldLock.key
      ? `Can't combine with ${worldLock.name}`
      : undefined;
  let listed: GeocodeResult[] = [];
  if (searching) listed = results;
  else if (suggesting) listed = suggestions;
  const rows: Row[] = removing
    ? [{ type: "remove" }]
    : listed.map((r) => ({ type: "result", r, blocked: block(r) }));
  const pickable = (row: Row) =>
    row.type === "remove" ||
    (!row.blocked && (!!row.r.geometry || !!row.r.world || !!row.r.ski));
  const selectable = rows.filter(pickable);
  // The listbox exists only once there are rows; loading and "no places" are
  // status text, not an (empty) listbox.
  const listOpen = open && rows.length > 0;
  const activeRow = selecting
    ? rows.find((row) => row.type === "result" && row.r.id === selecting)
    : selectable[active];
  const activeIndex = activeRow ? rows.indexOf(activeRow) : -1;
  const optionId = (i: number) => `${listId}-option-${i}`;

  function onChange(next: string) {
    setQuery(next);
    setTouched(true);
    setFailed(false);
    setActive(0);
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
    if (!searching) return;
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
  }, [q, searching]);

  // What an empty field suggests depends on the side: a free side offers the
  // fictional worlds; a side holding a fictional place offers more of that
  // world's places; a side of real places offers nothing (typing is faster).
  const lockKey = worldLock?.key;
  const suggestHeading = worldLock ? `Places in ${worldLock.name}` : "Fictional worlds";
  useEffect(() => {
    if (!suggestOpen || suggestions.length || lockKey === "earth") return;
    let live = true;
    const load = lockKey ? placesIn(lockKey) : worldSuggestions();
    void load.then((s) => live && setSuggestions(s));
    return () => {
      live = false;
    };
  }, [suggestOpen, suggestions.length, lockKey]);

  // Close on outside click — but not when clicking inside the portalled menu.
  useEffect(() => {
    if (!editing) return;
    const onDoc = (e: MouseEvent) => {
      const t = e.target as Node;
      if (rootRef.current?.contains(t) || dropRef.current?.contains(t)) return;
      setSuggestOpen(false);
      if (onCancel && !value) {
        onCancel();
        return;
      }
      setEditing(!value);
      setQuery("");
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [editing, value, onCancel]);

  // Position the portalled menu under the field (fixed; survives parent
  // stacking/overflow). Imperative style writes only — no re-render churn.
  // Re-placed whenever the field or the composer around it changes size (the
  // pill grows as you type under `field-sizing: content`, which moves the
  // field without any resize or scroll event), plus on window resize. A layout
  // effect, so the menu is placed before its first paint, never at 0,0.
  useLayoutEffect(() => {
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
    // The composer is centered, so a size change anywhere in it moves this
    // field: watch the whole sentence, not just the field.
    const host = rootRef.current?.closest("[data-composer]") ?? rootRef.current;
    const ro = new ResizeObserver(place);
    if (host) ro.observe(host);
    if (rootRef.current) ro.observe(rootRef.current);
    // The pill also eases its width (span-elastic), which a ResizeObserver
    // only reports at the end; follow the transition frame by frame.
    let raf = 0;
    const follow = () => {
      cancelAnimationFrame(raf);
      const until = performance.now() + 500;
      const step = () => {
        place();
        if (performance.now() < until) raf = requestAnimationFrame(step);
      };
      raf = requestAnimationFrame(step);
    };
    host?.addEventListener("transitionrun", follow);
    window.addEventListener("resize", place);
    return () => {
      ro.disconnect();
      cancelAnimationFrame(raf);
      host?.removeEventListener("transitionrun", follow);
      window.removeEventListener("resize", place);
    };
  }, [open]);

  function reset() {
    setEditing(false);
    setQuery("");
    setTouched(false);
    setResults([]);
    setSelecting(null);
    setSuggestOpen(false);
  }

  /** `fromKeyboard`: an Enter pick hands focus to the chosen place. A pointer
   *  pick doesn't — the field held focus-visible, so the name would light up
   *  with a keyboard ring right after a click. */
  async function choose(row: Row, fromKeyboard: boolean) {
    if (selecting || !pickable(row)) return;
    if (row.type === "remove") {
      onRemove?.();
      return;
    }
    const r = row.r;
    setSelecting(r.id);
    const { geometry, detail } = await resultGeometry(r).catch(() => ({
      geometry: null,
      detail: undefined,
    }));
    if (!geometry) {
      setSelecting(null);
      setFailed(true);
      return;
    }
    // Where the world's map stops on land, its outline is drawn dashed.
    const open = r.world ? worldOpenZones(r.world.id) : undefined;
    onSelect({
      id: r.id,
      label: r.label,
      shortLabel: r.shortLabel,
      geometry,
      ...(r.world ? { world: r.world } : {}),
      ...(open ? { open } : {}),
      ...(r.ski ? { ski: r.ski.id } : {}),
    });
    // The preview is on screen; swap in the detailed outline when it lands.
    // This field may have unmounted by then (the slot re-renders as a list),
    // so the update goes by id to whichever side still holds the place.
    void detail?.then((g) => g && onRefine?.(r.id, g)).catch(() => {});
    refocusValue.current =
      fromKeyboard && document.activeElement === inputRef.current;
    reset();
  }

  // A world's map (26–185 KB) starts loading once the user points or arrows
  // at it, not on click: the fetch overlaps the decision. Not for the row
  // that's active by default, or every open would download a world.
  function highlight(i: number) {
    setActive(i);
    const row = selectable[i];
    if (row?.type !== "result") return;
    if (row.r.world) loadWorld(row.r.world.id).catch(() => {});
    else if (row.r.ski) void loadResort(row.r.ski.id);
    // Same for a real place's detailed boundary (small, and CDN-cached).
    else if (wantsDetail(row.r)) void fetchBoundary(row.r.osm, row.r.diag);
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!open && !q) setSuggestOpen(true);
      highlight(Math.max(0, Math.min(active + 1, selectable.length - 1)));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      highlight(Math.max(active - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (selectable[active]) void choose(selectable[active], true);
    } else if (e.key === "Escape") {
      // Close the menu. An empty field keeps focus (combobox convention); a
      // field editing a chosen place swaps back to it, focus following.
      e.preventDefault();
      setSuggestOpen(false);
      if (onCancel && !value) {
        onCancel();
        return;
      }
      if (value) {
        refocusValue.current = true;
        setEditing(false);
      }
      setQuery("");
    } else if (e.key === "Backspace" && !query) {
      // Token-field convention: backspace on an empty field drops the pick.
      if (onCancel && !value) {
        e.preventDefault();
        onCancel();
      } else if (onRemove && value) {
        e.preventDefault();
        onRemove();
      }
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

  const menu = (
    <Glass
      refract={false}
      className="rounded-2xl text-left text-base font-normal tracking-normal text-foreground"
    >
      {searching && loading && results.length === 0 ? (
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
      ) : searching && results.length === 0 ? (
        <div role="status" className="px-4 py-3 text-sm text-muted-foreground">
          No places found
        </div>
      ) : (
        // The scrolling viewport is the listbox itself. Options never take
        // focus: it stays in the field, which points at the highlighted
        // one via aria-activedescendant.
        <ScrollArea
          viewportClassName="max-h-72"
          viewportProps={{
            id: listId,
            role: "listbox",
            "aria-label": suggesting ? suggestHeading : "Places",
          }}
        >
          {suggesting && (
            <div
              role="presentation"
              className="px-4 pt-3 pb-1 text-xs font-medium text-muted-foreground"
            >
              {suggestHeading}
            </div>
          )}
          {/* While a pick's boundary loads, one shimmer sweeps every
              string in the list; the picked row keeps its highlight. */}
          <ShimmerGroup active={!!selecting} className="py-1.5">
            {rows.map((row, i) => {
              const isActive = i === activeIndex;
              const can = pickable(row);
              const unavailable = !can || !!selecting;
              if (row.type === "remove") {
                return (
                  // oxlint-disable-next-line jsx-a11y/click-events-have-key-events -- options never hold focus (aria-activedescendant); keys go to the field
                  <div
                    key="remove"
                    id={optionId(i)}
                    role="option"
                    aria-label={`Remove ${value?.shortLabel ?? "this place"}`}
                    tabIndex={-1}
                    aria-selected={isActive}
                    onMouseEnter={() => setActive(0)}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => void choose(row, false)}
                    className={cn(
                      "flex w-full cursor-pointer items-center gap-3 px-4 py-2 text-left transition-colors",
                      isActive && "bg-foreground/[0.06]",
                    )}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-foreground">
                        Remove {value?.shortLabel}
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">
                        Take it out of this side of the comparison
                      </span>
                    </span>
                  </div>
                );
              }
              const r = row.r;
              const selectableIndex = selectable.indexOf(row);
              const detail = row.blocked ?? resultDetail(r);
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
                    can && !selecting && highlight(selectableIndex)
                  }
                  // Pressing an option must not blur the field: focus stays
                  // put through a pointer pick, then follows to the place.
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => !unavailable && void choose(row, false)}
                  className={cn(
                    "flex w-full items-center gap-3 px-4 py-2 text-left transition-colors",
                    can ? "cursor-pointer" : "cursor-default opacity-45",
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
                    <span data-shimmer>
                      {r.world ? r.world.franchiseShort : kindLabel(r.kind)}
                    </span>
                  </span>
                </div>
              );
            })}
          </ShimmerGroup>
          {failed && (
            <div role="status" className="px-4 pb-3 text-xs text-muted-foreground">
              Couldn&apos;t load that map. Try again.
            </div>
          )}
        </ScrollArea>
      )}
    </Glass>
  );

  return (
    <span ref={rootRef} className="relative inline-flex items-baseline">
      {/* "the" joins the sentence once a place that needs it is chosen ("on
          the United States"); it's sentence text, so it keeps the neutral ink. */}
      {!editing && value && (takesThe(value.shortLabel) || splitThe(value.shortLabel).the) && (
        <span className="span-morph whitespace-pre">the </span>
      )}
      {!editing && value ? (
        <button
          ref={valueRef}
          type="button"
          data-part
          onClick={beginEdit}
          // Fictional places say where their scale comes from, on hover.
          title={value.world ? scaleNote(value.world.id) : undefined}
          style={{ color: color?.ink }}
          className="cursor-pointer rounded-sm outline-none transition-opacity hover:opacity-75 focus-visible:ring-2 focus-visible:ring-current/40 focus-visible:ring-offset-2"
        >
          <MorphText text={splitThe(value.shortLabel).rest} />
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
          onMouseDown={() => setSuggestOpen(true)}
          onFocus={() => {
            setEditing(true);
            // Warm the land mask and the fictional-world index in the
            // background while the user types, so a pick is instant rather
            // than waiting on a multi-MB download at click time.
            prefetchLandMask();
            prefetchWorldIndex();
            prefetchSkiIndex();
          }}
          onBlur={() => {
            // Tabbing away from an empty "add another" field closes it.
            if (onCancel && !value && !query.trim() && !selecting) onCancel();
          }}
          role="combobox"
          aria-expanded={listOpen}
          aria-controls={listId}
          aria-activedescendant={
            listOpen && activeIndex >= 0 ? optionId(activeIndex) : undefined
          }
          aria-autocomplete="list"
          aria-label={onCancel ? "Add another place" : undefined}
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
            {menu}
          </div>,
          document.body,
        )}
    </span>
  );
}
