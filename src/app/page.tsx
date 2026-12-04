"use client";

import dynamic from "next/dynamic";
import { useEffect, useMemo, useState } from "react";
import { BackgroundProvider, useBackground } from "@/components/BackgroundConfig";
import { Glass } from "@/components/Glass";
import { GlassConfigProvider, useGlass } from "@/components/GlassConfig";
import GlassControls from "@/components/GlassControls";
import { MapStyleProvider, useMapStyle } from "@/components/MapStyleConfig";
import PlaceComposer from "@/components/PlaceComposer";
import Readout from "@/components/Readout";
import SkiPanel from "@/components/SkiPanel";
import SettingsSheet from "@/components/SettingsSheet";
import SpaceField from "@/components/SpaceField";
import { ShimmerGroup } from "@/components/ui/shimmer";
import { backgroundClassName } from "@/lib/background";
import { ColorAssigner } from "@/lib/colors";
import { hasSki, skiHome, skiPlaced } from "@/lib/ski";
import type { ReadoutColors } from "@/components/Readout";
import { FIT_MAX_ZOOM, mapStyleUrl } from "@/lib/map";
import {
  buildFromParts,
  featureBounds,
  groupPoses,
  mergeBounds,
  placeFeatures,
  readout,
  unionBounds,
  type Bounds,
} from "@/lib/geo";
import type { Place, PlaceGeometry, PlacePart, Pose } from "@/lib/types";
import { openShareLink, readShareLink, shareUrl } from "@/lib/share";
import { cn } from "@/lib/utils";
import { loadedWorld, worldAttribution, worldStyle } from "@/lib/worlds";
import { WorldCredits } from "@/components/AttributionLine";

const SpanMap = dynamic(() => import("@/components/SpanMap"), { ssr: false });

const NO_COLORS: ReadoutColors = { reference: [], target: [] };

/** A fictional outline longer than this, laid over the real Earth, opens on
 *  the globe (see flatIfFictional). */
const GLOBE_ABOVE_KM = 2500;

/** Phosphor caret-down — reveals to the right of the wordmark on hover / open,
 *  rotates 180° to mean "open" (see the Onto menu toggle below). */
function CaretIcon({ className }: { className?: string }) {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 256 256"
      fill="currentColor"
      aria-hidden
      className={className}
    >
      <path d="M213.66,101.66l-80,80a8,8,0,0,1-11.32,0l-80-80A8,8,0,0,1,53.66,90.34L128,164.69l74.34-74.35a8,8,0,0,1,11.32,11.32Z" />
    </svg>
  );
}

export default function Home() {
  return (
    <GlassConfigProvider>
      <MapStyleProvider>
        <BackgroundProvider>
          <HomeInner />
        </BackgroundProvider>
      </MapStyleProvider>
    </GlassConfigProvider>
  );
}

function HomeInner() {
  const { open, setOpen } = useGlass();
  const { styleKey, setStyleKey } = useMapStyle();
  const { bgKey, setBgKey } = useBackground();
  const [wordmarkHovered, setWordmarkHovered] = useState(false);
  const [assigner] = useState(() => new ColorAssigner());

  const [reference, setReference] = useState<Place | null>(null);
  const [target, setTarget] = useState<Place | null>(null);
  const [colors, setColors] = useState<ReadoutColors>(NO_COLORS);
  // Where each part of X sits and how it's turned, by part id: every part is
  // dragged (and, focused, turned) on its own. A part without an entry is put
  // where the whole place would land on Y's center, unturned.
  const [poses, setPoses] = useState<Record<string, Pose>>({});
  const [projection, setProjection] = useState<"globe" | "mercator">("globe");
  const [resetKey, setResetKey] = useState(0);
  // The camera has left the home globe (panned, or zoomed away from it).
  const [viewMoved, setViewMoved] = useState(false);
  // A shared link being opened, and whether it worked.
  const [opening, setOpening] = useState<"loading" | "failed" | null>(null);
  // Setting: show X where it really is, beside Y, instead of laid over Y.
  const [originalLocations, setOriginalLocations] = useState(false);

  // Opened from a shared link: rebuild the comparison and its view, then drop
  // the query so the address bar is the plain page again. The page never
  // writes its state to the URL otherwise.
  useEffect(() => {
    const link = readShareLink(window.location.search);
    if (!link) return;
    let live = true;
    // Say it's opening only if it takes a moment; a cached link just appears.
    const slow = setTimeout(() => setOpening("loading"), 250);
    void openShareLink(link).then((o) => {
      clearTimeout(slow);
      if (!live) return;
      window.history.replaceState(window.history.state, "", window.location.pathname);
      if (!o.reference.length && !o.target.length) {
        setOpening("failed");
        return;
      }
      const ref = o.reference.length ? buildFromParts(o.reference) : null;
      const tgt = o.target.length ? buildFromParts(o.target) : null;
      setReference(ref);
      setTarget(tgt);
      assigner.seed(o.colorOf);
      recolor(ref, tgt);
      setPoses(o.poses);
      setProjection(link.projection);
      setOriginalLocations(link.originalLocations);
      if (link.styleKey) setStyleKey(link.styleKey);
      if (link.bgKey) setBgKey(link.bgKey);
      setOpening(null);
    });
    return () => {
      live = false;
      clearTimeout(slow);
    };
    // Once, on arrival.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A failed link says so for a moment, then gets out of the way.
  useEffect(() => {
    if (opening !== "failed") return;
    const t = setTimeout(() => setOpening(null), 4000);
    return () => clearTimeout(t);
  }, [opening]);

  function reset() {
    setReference(null);
    setTarget(null);
    setColors(NO_COLORS);
    setPoses({});
    setProjection("globe");
    setResetKey((k) => k + 1);
  }

  // Every place on screen gets its own color, and keeps it as others come and
  // go (or as the sides swap).
  function recolor(ref: Place | null, tgt: Place | null) {
    const ids = (p: Place | null) => p?.parts.map((x) => x.id) ?? [];
    const all = assigner.assign([...ids(ref), ...ids(tgt)]);
    const n = ids(ref).length;
    setColors({ reference: all.slice(0, n), target: all.slice(n) });
  }

  // Fictional places default to the flat map: their worlds are drawn as 2D
  // maps, and a globe of a game map means nothing. (A fictional target forces
  // flat below; a fictional outline over a real place can still be toggled.)
  // Exception: a continent-sized fictional outline over the real Earth. It is
  // moved rigidly over the sphere, so on the globe it keeps its shape, while
  // Mercator stretches its north and south ends by different amounts and
  // bends its long edges, so it seems to warp and turn as it's dragged.
  function flatIfFictional(p: Place, overRealEarth: boolean) {
    if (!p.world) return;
    setProjection(
      overRealEarth && p.lengthKm > GLOBE_ABOVE_KM ? "globe" : "mercator",
    );
  }

  // A new familiar place (X) lands on the new place (Y); parts already placed
  // stay where they were put. A new Y re-centers all of X on it. Each side
  // gets or keeps its session colors.
  function selectReference(parts: PlacePart[]) {
    if (!parts.length) {
      setReference(null);
      recolor(null, target);
      return;
    }
    const p = buildFromParts(parts);
    setReference(p);
    recolor(p, target);
    flatIfFictional(p, !!target && !target.world);
  }
  function selectTarget(parts: PlacePart[]) {
    if (!parts.length) return;
    const p = buildFromParts(parts);
    setTarget(p);
    recolor(reference, p);
    setPoses({});
    flatIfFictional(p, false);
    if (!p.world && reference) flatIfFictional(reference, true);
  }
  // A focused part removed from the map (Backspace): out of the sentence too.
  function removeReferencePart(id: string) {
    if (!reference) return;
    selectReference(reference.parts.filter((x) => x.id !== id));
  }
  // A place's detailed outline replaced its preview. Same place, same color,
  // same placement and framing; only the outline sharpens. Functional updates,
  // since this lands a moment after the pick that started it.
  function refine(id: string, geometry: PlaceGeometry) {
    const sharpen = (p: Place | null) =>
      p?.parts.some((x) => x.id === id)
        ? buildFromParts(
            p.parts.map((x) => (x.id === id ? { ...x, geometry } : x)),
          )
        : p;
    setReference(sharpen);
    setTarget(sharpen);
  }
  function swap() {
    if (!reference || !target) return;
    setReference(target);
    setTarget(reference);
    recolor(target, reference);
    setPoses({});
  }

  // The map on screen: the target's world, or with no target the familiar
  // place's (so a lone fictional pick shows its own map, not open ocean at
  // 0°, 0°). Every pick downloads its world first, so it's in the cache.
  const worldId = target ? target.world?.id : reference?.world?.id;
  const world = worldId ? (loadedWorld(worldId) ?? null) : null;
  const mapStyle = useMemo(
    () => (world ? worldStyle(world, styleKey) : mapStyleUrl(styleKey)),
    [world, styleKey],
  );
  const credits = useMemo(() => (world ? worldAttribution(world) : []), [world]);
  const shownProjection = world ? "mercator" : projection;

  // Original locations only mean something when both places are on the same
  // map: a fictional place has no spot on the real Earth, or in another world.
  const sameMap = !reference || !target || reference.world?.id === target.world?.id;
  const inPlace = originalLocations && sameMap;

  // X's parts in order, each at its own pose or its share of the whole
  // place's landing spot on Y.
  const referencePoses = useMemo<Pose[] | null>(() => {
    if (!reference) return null;
    const home = groupPoses(reference, (target ?? reference).center);
    return reference.parts.map((p, i) => poses[p.id] ?? home[i]);
  }, [reference, target, poses]);
  // In place, X is drawn like Y: at home, as it really is. Its poses are kept
  // for when the setting is turned off again.
  const referenceData = useMemo(() => {
    if (!reference || !referencePoses) return null;
    return inPlace
      ? placeFeatures(reference, colors.reference)
      : placeFeatures(reference, colors.reference, referencePoses);
  }, [reference, colors, referencePoses, inPlace]);
  const targetData = useMemo(
    () => (target ? placeFeatures(target, colors.target) : null),
    [target, colors],
  );
  const skiTarget = useMemo(() => skiHome(target), [target]);
  const skiReference = useMemo(
    () => (inPlace ? skiHome(reference) : skiPlaced(reference, referencePoses)),
    [reference, referencePoses, inPlace],
  );

  const fitKey = `${reference?.id ?? ""}|${target?.id ?? ""}|${inPlace}`;
  const fitBounds = useMemo<Bounds | null>(() => {
    if (reference && target && inPlace)
      return mergeBounds(featureBounds(target.feature), featureBounds(reference.feature));
    if (reference && target)
      return unionBounds(target, reference, target.center);
    if (target) return featureBounds(target.feature);
    if (reference) return featureBounds(reference.feature);
    return null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitKey]);

  const r = reference && target ? readout(reference, target) : null;
  const both = !!reference && !!target;
  // Reset is on offer whenever there's something to undo: any chosen place
  // (clears it — the fields have no other way back to empty), or, with
  // nothing chosen, a view the user moved off the home globe.
  const anyPlace = !!reference || !!target;
  const showReset = anyPlace || viewMoved;
  const resetLabel = anyPlace ? "Reset" : "Reset view";

  // The link is made when someone asks for it, from what's on screen then.
  const makeShareUrl =
    reference && target
    ? () =>
        shareUrl(`${window.location.origin}${window.location.pathname}`, {
          reference: reference.parts,
          target: target.parts,
          poses,
          colors: [...colors.reference, ...colors.target],
          originalLocations,
          projection,
          styleKey,
          bgKey,
        })
    : null;

  return (
    <WorldCredits.Provider value={credits}>
    <main
      className={`relative h-dvh w-full overflow-hidden ${backgroundClassName(bgKey)}`}
    >
      {bgKey === "space" && <SpaceField />}
      <SpanMap
        mapStyle={mapStyle}
        fictional={!!world}
        // Game maps are a few km across; let a district fill the screen.
        fitMaxZoom={world ? 17 : FIT_MAX_ZOOM}
        targetData={targetData}
        referenceData={referenceData}
        skiTarget={skiTarget}
        skiReference={skiReference}
        colors={colors}
        referencePlace={reference}
        poses={referencePoses}
        onPose={(id, pose) => setPoses((all) => ({ ...all, [id]: pose }))}
        onRemovePart={removeReferencePart}
        fitBounds={fitBounds}
        fitKey={fitKey}
        projection={shownProjection}
        onToggleProjection={() =>
          setProjection((p) => (p === "globe" ? "mercator" : "globe"))
        }
        resetKey={resetKey}
        onReset={reset}
        canReset={showReset}
        resetLabel={resetLabel}
        onViewMovedChange={setViewMoved}
        readout={r}
        shareUrl={makeShareUrl}
        pinned={inPlace}
        originalLocations={{
          on: originalLocations,
          available: sameMap,
          onToggle: () => setOriginalLocations((on) => !on),
        }}
      />

      {/* Wordmark — desktop only; opens the live glass controls panel. On hover
          or while open, the chip grows to reveal a caret that flips to mark
          state. On mobile the same customization lives in the SettingsSheet,
          reached from the bottom-bar kebab, so the wordmark is hidden there. */}
      <div className="absolute left-6 top-5 z-40 hidden select-none sm:block">
        <Glass className="rounded-xl">
          <button
            type="button"
            onClick={() => setOpen((o) => !o)}
            onMouseEnter={() => setWordmarkHovered(true)}
            onMouseLeave={() => setWordmarkHovered(false)}
            onFocus={() => setWordmarkHovered(true)}
            onBlur={() => setWordmarkHovered(false)}
            title="Glass controls"
            aria-label={open ? "Close glass controls" : "Open glass controls"}
            aria-expanded={open}
            className="flex cursor-pointer items-center whitespace-nowrap rounded-xl px-3.5 py-1.5 text-lg font-bold tracking-tight text-foreground/85 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-foreground/40"
          >
            Onto
            <span
              className={cn(
                "grid overflow-hidden transition-[grid-template-columns,margin-left] duration-200 ease-out-soft",
                wordmarkHovered || open
                  ? "ml-1.5 grid-cols-[12px]"
                  : "ml-0 grid-cols-[0px]",
              )}
            >
              <CaretIcon
                className={cn(
                  "min-w-[12px] transition-[transform,opacity] duration-200 ease-out-soft",
                  wordmarkHovered || open ? "opacity-100" : "opacity-0",
                  open && "rotate-180",
                )}
              />
            </span>
          </button>
        </Glass>
      </div>
      <GlassControls />

      {/* Onto customization on mobile — a bottom sheet opened from the bar's
          kebab (returns null on desktop). */}
      <SettingsSheet />

      {/* Reset — desktop only. On mobile this folds into the bottom-bar kebab.
          Stays mounted so it can fade out as well as in; `inert` takes it out
          of the tab order and pointer hit-testing while hidden. */}
      <div
        inert={!showReset}
        className={cn(
          "absolute right-6 top-5 z-30 hidden transition-[opacity,scale] duration-200 ease-out-soft sm:block",
          showReset ? "scale-100 opacity-100" : "scale-95 opacity-0",
        )}
      >
        <Glass className="rounded-xl" refract={false}>
          <button
            type="button"
            onClick={reset}
            aria-label={resetLabel}
            title={resetLabel}
            className="grid h-9 w-9 cursor-pointer place-items-center rounded-xl text-foreground/70 outline-none transition-colors duration-150 hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-foreground/40 active:scale-95"
          >
            <svg width="19" height="19" viewBox="0 0 256 256" fill="currentColor" aria-hidden>
              <path d="M224,128a96,96,0,0,1-94.71,96H128A95.38,95.38,0,0,1,62.1,197.8a8,8,0,0,1,11-11.63A80,80,0,1,0,71.43,71.39a3.07,3.07,0,0,1-.26.25L44.59,96H72a8,8,0,0,1,0,16H24a8,8,0,0,1-8-8V56a8,8,0,0,1,16,0V85.8L60.25,60A96,96,0,0,1,224,128Z" />
            </svg>
          </button>
        </Glass>
      </div>

      {/* Composer: top-center. Desktop keeps the original size; mobile scales
          down (see PlaceComposer + the padding below). */}
      <div data-composer-card className="absolute left-1/2 top-4 z-30 w-max max-w-[calc(100vw-2rem)] -translate-x-1/2 sm:max-w-[min(52rem,calc(100vw-15rem))]">
        <Glass
          clip={false}
          className="span-elastic group rounded-[1.75rem] px-4 py-3 sm:px-6 sm:py-3.5"
        >
          <div className="pointer-events-none absolute inset-0 rounded-[inherit] bg-foreground/[0.04] opacity-0 transition-opacity duration-300 group-hover:opacity-100" />
          {/* Focus/active state — a light inset ring while a field inside is
              being edited (a focused place name has its own ring). Lives on
              its own layer (not Glass's own border/shadow, which are set inline
              per the glass config) so it composes cleanly with whatever glass
              look is active. */}
          <div className="pointer-events-none absolute inset-0 rounded-[inherit] opacity-0 shadow-[inset_0_0_0_1.5px_rgba(255,255,255,0.6)] transition-opacity duration-200 ease-out-soft group-has-[input:focus]:opacity-100" />
          <PlaceComposer
            reference={reference}
            target={target}
            referenceColors={colors.reference}
            targetColors={colors.target}
            onReference={selectReference}
            onTarget={selectTarget}
            onSwap={swap}
            onRefine={refine}
            compact={both}
            joiner={inPlace ? "with" : "on"}
          />
        </Glass>
      </div>

      {/* Readout — desktop only (centered card). Mobile shows it fused into the
          bottom-bar pill instead. */}
      {r && (
        <div className="pointer-events-none absolute bottom-7 left-1/2 z-20 hidden -translate-x-1/2 px-4 duration-500 animate-in fade-in slide-in-from-bottom-3 sm:block">
          <Readout data={r} colors={colors} />
        </div>
      )}

      {/* A shared link opening: where the readout will appear (above the bar
          on mobile). The text shimmers like a pick in progress. */}
      <div
        role="status"
        className="pointer-events-none absolute bottom-20 left-1/2 z-20 -translate-x-1/2 sm:bottom-7"
      >
        {opening && (
          <Glass className="rounded-full px-4 py-2 text-sm text-foreground/80 duration-300 animate-in fade-in slide-in-from-bottom-2">
            <ShimmerGroup active={opening === "loading"} as="span">
              <span data-shimmer>
                {opening === "loading"
                  ? "Opening shared comparison"
                  : "Couldn't open that link"}
              </span>
            </ShimmerGroup>
          </Glass>
        )}
      </div>

      {/* Ski resort facts: left side, only while a resort is picked. */}
      {(hasSki(reference) || hasSki(target)) && (
        <SkiPanel reference={reference} target={target} colors={colors} />
      )}
    </main>
    </WorldCredits.Provider>
  );
}
