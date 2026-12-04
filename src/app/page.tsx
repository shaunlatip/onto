"use client";

import dynamic from "next/dynamic";
import { useMemo, useState } from "react";
import { BackgroundProvider, useBackground } from "@/components/BackgroundConfig";
import { Glass } from "@/components/Glass";
import { GlassConfigProvider, useGlass } from "@/components/GlassConfig";
import GlassControls from "@/components/GlassControls";
import { MapStyleProvider, useMapStyle } from "@/components/MapStyleConfig";
import PlaceComposer from "@/components/PlaceComposer";
import Readout from "@/components/Readout";
import SettingsSheet from "@/components/SettingsSheet";
import SpaceField from "@/components/SpaceField";
import { backgroundClassName } from "@/lib/background";
import { ColorAssigner, PALETTE, type SpanColor } from "@/lib/colors";
import { FIT_MAX_ZOOM, mapStyleUrl } from "@/lib/map";
import {
  buildFromParts,
  featureBounds,
  placeOverlay,
  readout,
  unionBounds,
  type Bounds,
} from "@/lib/geo";
import type { Place, PlacePart } from "@/lib/types";
import { cn } from "@/lib/utils";
import { loadedWorld, worldAttribution, worldStyle } from "@/lib/worlds";
import { WorldCredits } from "@/components/AttributionLine";

const SpanMap = dynamic(() => import("@/components/SpanMap"), { ssr: false });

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
  const { styleKey } = useMapStyle();
  const { bgKey } = useBackground();
  const [wordmarkHovered, setWordmarkHovered] = useState(false);
  const [assigner] = useState(() => new ColorAssigner());

  const [reference, setReference] = useState<Place | null>(null);
  const [target, setTarget] = useState<Place | null>(null);
  const [referenceColor, setReferenceColor] = useState<SpanColor>(PALETTE[0]);
  const [targetColor, setTargetColor] = useState<SpanColor>(PALETTE[1]);
  const [placement, setPlacement] = useState<[number, number] | null>(null);
  const [projection, setProjection] = useState<"globe" | "mercator">("globe");
  const [resetKey, setResetKey] = useState(0);
  // The camera has left the home globe (panned, or zoomed away from it).
  const [viewMoved, setViewMoved] = useState(false);

  function reset() {
    setReference(null);
    setTarget(null);
    setPlacement(null);
    setProjection("globe");
    setResetKey((k) => k + 1);
  }

  // A side's color follows its first pick, so adding places to it keeps it.
  const colorOf = (p: Place) => assigner.colorFor(p.parts[0].id);

  // Fictional places default to the flat map: their worlds are drawn as 2D
  // maps, and a globe of a game map means nothing. (A fictional target forces
  // flat below; a fictional outline over a real place can still be toggled.)
  function flatIfFictional(p: Place) {
    if (p.world) setProjection("mercator");
  }

  // Any new selection re-centers the familiar place (X) onto the new place (Y),
  // and assigns/keeps that side's session color.
  function selectReference(parts: PlacePart[]) {
    if (!parts.length) return;
    const p = buildFromParts(parts);
    setReference(p);
    setReferenceColor(colorOf(p));
    setPlacement((target ?? p).center);
    flatIfFictional(p);
  }
  function selectTarget(parts: PlacePart[]) {
    if (!parts.length) return;
    const p = buildFromParts(parts);
    setTarget(p);
    setTargetColor(colorOf(p));
    setPlacement(p.center);
    flatIfFictional(p);
  }
  function swap() {
    if (!reference || !target) return;
    setReference(target);
    setTarget(reference);
    setReferenceColor(colorOf(target));
    setTargetColor(colorOf(reference));
    setPlacement(reference.center);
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

  const referenceFeature = useMemo(
    () => (reference && placement ? placeOverlay(reference, placement) : null),
    [reference, placement],
  );
  const targetFeature = target?.feature ?? null;

  const fitKey = `${reference?.id ?? ""}|${target?.id ?? ""}`;
  const fitBounds = useMemo<Bounds | null>(() => {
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
        targetFeature={targetFeature}
        targetColor={targetColor}
        referenceFeature={referenceFeature}
        referenceColor={referenceColor}
        referencePlace={reference}
        placement={placement}
        onDrag={setPlacement}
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
      <div className="absolute left-1/2 top-4 z-30 w-max max-w-[calc(100vw-2rem)] -translate-x-1/2 sm:max-w-[min(52rem,calc(100vw-15rem))]">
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
            referenceColor={reference ? referenceColor : null}
            targetColor={target ? targetColor : null}
            onReference={selectReference}
            onTarget={selectTarget}
            onSwap={swap}
            compact={both}
          />
        </Glass>
      </div>

      {/* Readout — desktop only (centered card). Mobile shows it fused into the
          bottom-bar pill instead. */}
      {r && (
        <div className="pointer-events-none absolute bottom-7 left-1/2 z-20 hidden -translate-x-1/2 px-4 duration-500 animate-in fade-in slide-in-from-bottom-3 sm:block">
          <Readout
            data={r}
            referenceColor={referenceColor}
            targetColor={targetColor}
          />
        </div>
      )}
    </main>
    </WorldCredits.Provider>
  );
}
