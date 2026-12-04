"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Map, {
  Layer,
  Source,
  type MapLayerMouseEvent,
  type MapLayerTouchEvent,
  type MapRef,
} from "react-map-gl/maplibre";
import type {
  ExpressionSpecification,
  GeoJSONSource,
  StyleSpecification,
  SymbolLayerSpecification,
} from "maplibre-gl";
import type { FeatureCollection } from "geojson";
import {
  ACCENTS,
  FIT_PADDING,
  HOME_CENTER,
  HOME_ZOOM_TOLERANCE,
  homeZoom,
} from "@/lib/map";
import BottomBar from "@/components/BottomBar";
import MapControls from "@/components/MapControls";
import RotateHandle from "@/components/RotateHandle";
import { skiPlaced } from "@/lib/ski";
import {
  clampBounds,
  canRotate,
  clampPlacement,
  placeFeatures,
  type Bounds,
  type Readout,
} from "@/lib/geo";
import { prefetchTilesForBounds } from "@/lib/tilePrefetch";
import type { ReadoutColors } from "@/components/Readout";
import type { OriginalLocationsSetting, Place, Pose } from "@/lib/types";

interface SpanMapProps {
  /** Active basemap: a CARTO style.json URL (swapped live from the Onto
   *  menu), or a fictional world's own style object. */
  mapStyle: string | StyleSpecification;
  /** A fictional world is on screen: flat only, no globe toggle. */
  fictional: boolean;
  /** Cap on how far a fit zooms in (game maps need to go deeper). */
  fitMaxZoom: number;
  /** Y — the new place, drawn static at its real location, each part in its
   *  own color (see placeFeatures). */
  targetData: FeatureCollection | null;
  /** X — the familiar place, displayed overlay at true size. */
  referenceData: FeatureCollection | null;
  /** Ski resorts' runs and lifts: Y's at home, X's carried with X. */
  skiTarget: FeatureCollection | null;
  skiReference: FeatureCollection | null;
  /** Needed to recompute the overlay imperatively during drag. */
  referencePlace: Place | null;
  /** Each part of X's pose, in part order: where its centroid sits (so a
   *  grab doesn't snap it to the cursor) and its turn. */
  poses: Pose[] | null;
  /** Commit one part's new pose (on drag release, knob release or key). */
  onPose: (partId: string, pose: Pose) => void;
  /** Remove a part of X (Backspace or Delete while it's focused). */
  onRemovePart: (partId: string) => void;
  /** Bounds to frame; only re-applied when `fitKey` changes (not during drag). */
  fitBounds: Bounds | null;
  fitKey: string;
  /** User-controlled. The overlay geometry is the same in both. */
  projection: "globe" | "mercator";
  onToggleProjection: () => void;
  /** Increments on reset → zoom back out + resume the cold-globe drift. */
  resetKey: number;
  /** Clears any selection and returns home; lives in the bottom-bar kebab. */
  onReset: () => void;
  /** Offer reset when there's a selection or the view has left home. */
  canReset: boolean;
  /** "Reset" (clears places) vs "Reset view" (camera only). */
  resetLabel: string;
  /** Fires when the camera leaves / returns to the home view (panned, or
   *  zoomed past HOME_ZOOM_TOLERANCE). */
  onViewMovedChange: (moved: boolean) => void;
  /** Comparison numbers; rendered fused with the kebab in the bottom bar. */
  readout: Readout | null;
  /** Each side's part colors, in part order (map, drag and readout names). */
  colors: ReadoutColors;
  /** Makes a link to the comparison on screen; null until both sides are set. */
  shareUrl: (() => string) | null;
  /** X is shown where it really is: it can't be grabbed, focused or turned. */
  pinned: boolean;
  originalLocations: OriginalLocationsSetting;
}

const isFill: ExpressionSpecification = ["==", ["get", "role"], "fill"];
const lineOf = (open: boolean): ExpressionSpecification => [
  "all",
  ["==", ["get", "role"], "line"],
  ["==", ["get", "open"], open],
];
/** Where a fictional map just stops, its outline is a map edge, not a coast. */
const OPEN_DASH = [1.5, 2];

/** X's outline width: the focused (or held) part a little heavier. */
function setReferenceLineWidth(
  map: ReturnType<MapRef["getMap"]>,
  heavier: string | null,
  extra = 0.75,
) {
  const base = ACCENTS.reference.lineWidth;
  const width: number | ExpressionSpecification = heavier
    ? ["case", ["==", ["get", "part"], heavier], base + extra, base]
    : base;
  for (const id of ["reference-line", "reference-line-open"])
    if (map.getLayer(id)) map.setPaintProperty(id, "line-width", width);
}

const SKI_TARGET = "ski-target";
const SKI_REFERENCE = "ski-reference";
/** Thin at resort-overview zoom, a real trail width up close. */
const RUN_WIDTH: ExpressionSpecification = [
  "interpolate", ["exponential", 1.6], ["zoom"], 9, 0.5, 12, 1.2, 15, 2.6, 17, 4,
];
const LIFT_WIDTH: ExpressionSpecification = [
  "interpolate", ["linear"], ["zoom"], 9, 0.6, 13, 1.1, 16, 1.8,
];
/** Run and lift names: the basemap's own Montserrat (CARTO glyphs, which
 *  the fictional worlds' styles load too). */
const SKI_FONT = {
  run: ["Montserrat Medium", "Open Sans Regular", "Noto Sans Regular"],
  lift: ["Montserrat Regular Italic", "Open Sans Italic", "Noto Sans Regular"],
};
const SKI_LABEL: SymbolLayerSpecification["layout"] = {
  "symbol-placement": "line",
  "text-field": ["get", "n"],
  "text-size": ["interpolate", ["linear"], ["zoom"], 13, 10.5, 16, 12.5],
  "text-max-angle": 35,
  // beside the line, not on it, so the line doesn't show between words
  "text-offset": [0, -0.85],
  "text-padding": 4,
  "symbol-spacing": 320,
};
const SKI_LABEL_PAINT: SymbolLayerSpecification["paint"] = {
  "text-halo-color": "rgba(255,255,255,0.92)",
  "text-halo-width": 1.4,
};

const REFERENCE_SOURCE = "reference";
const REFERENCE_FILL = "reference-fill";
/** Very subtle lift while held. */
const GRAB_SCALE = 1.02;
/** Idle drift of the cold globe, in degrees of longitude per second. */
const DRIFT_DEG_PER_S = 3.5;
/** Seconds for the drift to ease from rest up to full speed. */
const DRIFT_RAMP_S = 1.2;
/** After a wheel/trackpad event, hold the drift this long (ms). */
const WHEEL_QUIET_MS = 300;

export default function SpanMap({
  mapStyle,
  fictional,
  fitMaxZoom,
  targetData,
  referenceData,
  skiTarget,
  skiReference,
  referencePlace,
  poses,
  onPose,
  onRemovePart,
  fitBounds,
  fitKey,
  projection,
  onToggleProjection,
  resetKey,
  onReset,
  canReset,
  resetLabel,
  onViewMovedChange,
  readout,
  colors,
  shareUrl,
  pinned,
  originalLocations,
}: SpanMapProps) {
  const mapRef = useRef<MapRef>(null);
  const dragging = useRef(false);
  const spinRaf = useRef<number | null>(null);
  // Cold-globe drift state. `panned` latches on the first pan and clears only
  // when the camera is sent home (reset, or switching back to the globe).
  const panned = useRef(false);
  // Pointers currently pressed on the map. While any is down the drift must
  // not move the camera: each drift step is a jumpTo, which calls stop() and
  // resets MapLibre's gesture handlers — dropping a grab that hasn't yet
  // passed the click tolerance, so the globe can't be picked up.
  const pointersDown = useRef(new Set<number>());
  // Wheel/trackpad zoom has a ~40ms type-detection window with the same
  // problem, so the drift also holds briefly after each wheel event.
  const quietUntil = useRef(0);
  const viewMoved = useRef(false);
  const onViewMovedChangeRef = useRef(onViewMovedChange);
  // The part being dragged or turned and its pose this frame, until the
  // release commits it. Null otherwise: the committed poses are the truth.
  const live = useRef<{ index: number; pose: Pose } | null>(null);
  // Offset (in lng/lat) between the held part's centroid and the grab point,
  // so it moves *with* the cursor instead of snapping its center under it.
  const grabOffset = useRef<[number, number]>([0, 0]);
  const onPoseRef = useRef(onPose);
  const onRemovePartRef = useRef(onRemovePart);
  const referencePlaceRef = useRef(referencePlace);
  const colorsRef = useRef(colors.reference);
  const posesRef = useRef(poses);
  useEffect(() => {
    onPoseRef.current = onPose;
    onRemovePartRef.current = onRemovePart;
    referencePlaceRef.current = referencePlace;
    colorsRef.current = colors.reference;
    posesRef.current = poses;
    onViewMovedChangeRef.current = onViewMovedChange;
  });
  /** Every part's pose right now, the held one's live pose included. */
  const currentPoses = useCallback((): Pose[] | null => {
    const all = posesRef.current;
    const l = live.current;
    if (!all || !l) return all;
    return all.map((p, i) => (i === l.index ? l.pose : p));
  }, []);

  // Click a part of X (without dragging it) to focus it: a knob appears to
  // turn it, and Backspace or Delete removes it. Clicking anywhere else,
  // Escape, or picking another place lets go. Stored as the part's id, so a
  // part that's gone is unfocused without an effect.
  const [focusedId, setFocusedId] = useState<string | null>(null);
  // A pinned X (shown in place) has nothing to turn.
  const focusedIndex =
    referencePlace && referenceData && focusedId && !pinned
      ? referencePlace.parts.findIndex((p) => p.id === focusedId)
      : -1;
  const focused = focusedIndex >= 0 ? focusedId : null;
  const canTurn =
    !!referencePlace && focusedIndex >= 0 && canRotate(referencePlace.partFrames[focusedIndex]);
  const focusedRef = useRef<string | null>(null);
  useEffect(() => {
    focusedRef.current = focused;
  });
  useEffect(() => {
    if (!focused) return;
    const map = mapRef.current?.getMap();
    if (map?.getLayer(REFERENCE_FILL)) setReferenceLineWidth(map, focused);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setFocusedId(null);
        return;
      }
      if (e.key !== "Backspace" && e.key !== "Delete") return;
      // Typing in a field deletes text, not the place.
      const t = e.target as HTMLElement | null;
      if (t?.closest("input, textarea, [contenteditable]")) return;
      e.preventDefault();
      setFocusedId(null);
      onRemovePartRef.current(focused);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      // On unmount the map may already be removed (no style left to ask).
      if (map?.style && map.getLayer(REFERENCE_FILL)) setReferenceLineWidth(map, null);
    };
  }, [focused]);

  // The knob reads where the focused part is right now (drag included).
  const knobPose = useCallback((): Pose | null => {
    const i = referencePlaceRef.current?.parts.findIndex((p) => p.id === focused) ?? -1;
    return i >= 0 ? (currentPoses()?.[i] ?? null) : null;
  }, [focused, currentPoses]);
  /** Redraw X (and its resorts' runs and lifts) for one drag or turn frame,
   *  straight to the sources: no React render per frame. */
  const paintReference = useCallback(
    (map: ReturnType<MapRef["getMap"]>, place: Place, lifted?: number) => {
      const all = currentPoses();
      if (!all) return;
      const lift = lifted === undefined ? undefined : { index: lifted, scale: GRAB_SCALE };
      const data = placeFeatures(place, colorsRef.current, all, lift);
      (map.getSource(REFERENCE_SOURCE) as GeoJSONSource | undefined)?.setData(data);
      const ski = skiPlaced(place, all, lift);
      if (ski) (map.getSource(SKI_REFERENCE) as GeoJSONSource | undefined)?.setData(ski);
    },
    [currentPoses],
  );
  const turnLive = useCallback(
    (deg: number) => {
      const place = referencePlaceRef.current;
      const map = mapRef.current?.getMap();
      const i = place?.parts.findIndex((p) => p.id === focused) ?? -1;
      const base = i >= 0 ? currentPoses()?.[i] : undefined;
      if (!place || !map || !base) return;
      live.current = { index: i, pose: { ...base, rotation: deg } };
      paintReference(map, place);
    },
    [focused, currentPoses, paintReference],
  );
  const commitTurn = useCallback(
    (deg: number) => {
      const place = referencePlaceRef.current;
      const i = place?.parts.findIndex((p) => p.id === focused) ?? -1;
      const base = i >= 0 ? currentPoses()?.[i] : undefined;
      live.current = null;
      if (place && base && focused) onPoseRef.current(focused, { ...base, rotation: deg });
    },
    [focused, currentPoses],
  );

  const [loaded, setLoaded] = useState(false);
  const [initialViewState] = useState(() => ({
    longitude: HOME_CENTER[0],
    latitude: HOME_CENTER[1],
    zoom: homeZoom(),
  }));

  const reportViewMoved = useCallback((moved: boolean) => {
    if (moved === viewMoved.current) return;
    viewMoved.current = moved;
    onViewMovedChangeRef.current(moved);
  }, []);

  /** Re-derive "has the view left home?" from the camera + pan latch. */
  const syncViewMoved = useCallback(() => {
    const map = mapRef.current?.getMap();
    if (!map) return;
    reportViewMoved(
      panned.current ||
        Math.abs(map.getZoom() - homeZoom()) > HOME_ZOOM_TOLERANCE,
    );
  }, [reportViewMoved]);

  /** Ease back to the home globe and re-arm the drift. The control hides at
   *  once rather than after the ease; a grab or zoom mid-ease re-shows it. */
  const goHome = useCallback(() => {
    const map = mapRef.current?.getMap();
    if (!map) return;
    panned.current = false;
    reportViewMoved(false);
    map.easeTo({ center: HOME_CENTER, zoom: homeZoom(), duration: 500 });
  }, [reportViewMoved]);

  const setCursor = (c: string) => {
    const canvas = mapRef.current?.getMap().getCanvas();
    if (canvas) canvas.style.cursor = c;
  };

  const beginDrag = useCallback(
    (
      e: MapLayerMouseEvent | MapLayerTouchEvent,
      lngLat: [number, number],
      partId: string | undefined,
    ) => {
      const place = referencePlaceRef.current;
      const index = partId ? (place?.parts.findIndex((p) => p.id === partId) ?? -1) : -1;
      const pose = index >= 0 ? posesRef.current?.[index] : undefined;
      if (!place || !pose) return;
      dragging.current = true;
      grabOffset.current = [pose.at[0] - lngLat[0], pose.at[1] - lngLat[1]];
      live.current = { index, pose };
      const map = e.target;
      map.dragPan.disable();
      map.getCanvas().style.cursor = "grabbing";
      // press feedback: redraw in place, the held part a hair larger
      paintReference(map, place, index);
      if (map.getLayer(REFERENCE_FILL)) {
        map.setPaintProperty(REFERENCE_FILL, "fill-opacity", 0.44);
        setReferenceLineWidth(map, partId ?? null);
      }
    },
    [paintReference],
  );

  const moveDrag = useCallback(
    (e: MapLayerMouseEvent | MapLayerTouchEvent, lngLat: [number, number]) => {
      const place = referencePlaceRef.current;
      const l = live.current;
      if (!dragging.current || !place || !l) return;
      // Commit the clamped spot, so a drag past the map edge doesn't leave the
      // next grab's offset measured from somewhere the shape never went.
      const at = clampPlacement(place.partFrames[l.index], [
        lngLat[0] + grabOffset.current[0],
        lngLat[1] + grabOffset.current[1],
      ]);
      live.current = { index: l.index, pose: { ...l.pose, at } };
      paintReference(e.target, place, l.index);
    },
    [paintReference],
  );

  // End drag from anywhere (release outside the canvas still counts).
  useEffect(() => {
    const end = () => {
      if (!dragging.current) return;
      dragging.current = false;
      const map = mapRef.current?.getMap();
      if (map) {
        map.dragPan.enable();
        map.getCanvas().style.cursor = "";
        if (map.getLayer(REFERENCE_FILL)) {
          map.setPaintProperty(
            REFERENCE_FILL,
            "fill-opacity",
            ACCENTS.reference.fillOpacity,
          );
          setReferenceLineWidth(map, focusedRef.current);
        }
      }
      const l = live.current;
      const id = l ? referencePlaceRef.current?.parts[l.index]?.id : undefined;
      if (l && id) onPoseRef.current(id, l.pose);
      // From here the committed poses are the truth again.
      live.current = null;
    };
    window.addEventListener("mouseup", end);
    window.addEventListener("touchend", end);
    return () => {
      window.removeEventListener("mouseup", end);
      window.removeEventListener("touchend", end);
    };
  }, []);

  // Frame the union of Y and X — but only when the *selection* changes.
  useEffect(() => {
    if (!loaded || !fitBounds) return;
    const map = mapRef.current?.getMap();
    if (!map) return;
    const b = clampBounds(fitBounds);
    // Warm the destination's tiles up front so the basemap is already there when
    // the fly lands, instead of popping in a beat after the camera settles.
    if (!fictional) prefetchTilesForBounds(map, b, FIT_PADDING, fitMaxZoom);
    map.fitBounds(
      [
        [b[0], b[1]],
        [b[2], b[3]],
      ],
      { padding: FIT_PADDING, duration: 900, maxZoom: fitMaxZoom },
    );
    // fitBounds value intentionally excluded: re-fit on selection, not on drag.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitKey, loaded]);

  // Switching to the globe with nothing chosen sends the camera home. (The
  // projection itself is applied by the <Map projection> prop.)
  useEffect(() => {
    if (!loaded) return;
    if (projection === "globe" && !fitBounds) goHome();
    // fitBounds read once on projection change, not a dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projection, loaded]);

  // Keep the home view sized to the viewport across resizes, without touching
  // the longitude the drift has reached. A view the user moved is left alone.
  useEffect(() => {
    if (!loaded) return;
    const onResize = () => {
      const map = mapRef.current?.getMap();
      if (!map) return;
      if (!fitBounds && !viewMoved.current) map.jumpTo({ zoom: homeZoom() });
      syncViewMoved();
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [loaded, fitBounds, syncViewMoved]);

  useEffect(() => {
    if (!resetKey || !loaded) return;
    goHome();
  }, [resetKey, loaded, goHome]);

  // Track presses and wheel input on the map so the drift can hold for them.
  useEffect(() => {
    if (!loaded) return;
    const map = mapRef.current?.getMap();
    if (!map) return;
    const el = map.getCanvasContainer();
    const held = pointersDown.current;
    const down = (e: PointerEvent) => held.add(e.pointerId);
    const up = (e: PointerEvent) => held.delete(e.pointerId);
    // A release outside the window may never arrive; don't stay paused.
    const clear = () => held.clear();
    const wheel = () => {
      quietUntil.current = performance.now() + WHEEL_QUIET_MS;
    };
    el.addEventListener("pointerdown", down);
    el.addEventListener("wheel", wheel, { passive: true });
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    window.addEventListener("blur", clear);
    return () => {
      el.removeEventListener("pointerdown", down);
      el.removeEventListener("wheel", wheel);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      window.removeEventListener("blur", clear);
      held.clear();
    };
  }, [loaded]);

  // Idle drift of the cold globe. Runs only at home with nothing chosen, and
  // holds (without being cancelled) while the pointer is down, the camera is
  // already moving (a user zoom or any ease — stepping it would cancel that
  // animation), or the view is zoomed in past home. A pan stops it until the
  // camera goes home again. Each resume eases back up to speed.
  useEffect(() => {
    if (!loaded || projection !== "globe" || fitBounds) return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    let last = 0;
    let ramp = 0;
    const tick = (now: number) => {
      const dt = last ? Math.min(0.05, (now - last) / 1000) : 0;
      last = now;
      const map = mapRef.current?.getMap();
      const free =
        !!map &&
        !panned.current &&
        pointersDown.current.size === 0 &&
        now >= quietUntil.current &&
        !map.isMoving() &&
        map.getZoom() <= homeZoom() + HOME_ZOOM_TOLERANCE;
      if (!free) {
        ramp = 0;
      } else {
        ramp = Math.min(1, ramp + dt / DRIFT_RAMP_S);
        const speed = ramp * ramp * (3 - 2 * ramp); // smoothstep
        if (speed > 0) {
          const c = map.getCenter();
          const lon =
            ((c.lng + DRIFT_DEG_PER_S * speed * dt + 540) % 360) - 180;
          map.setCenter([lon, c.lat]);
        }
      }
      spinRaf.current = requestAnimationFrame(tick);
    };
    spinRaf.current = requestAnimationFrame(tick);
    return () => {
      if (spinRaf.current) cancelAnimationFrame(spinRaf.current);
    };
  }, [loaded, projection, fitBounds]);

  // Hide continent labels — when zoomed out the highest-level label should be
  // countries, not continents. Re-run on every style swap (e.g. picking a
  // different basemap from the Onto menu), not just the initial load.
  const hideContinentLabels = (map: ReturnType<MapRef["getMap"]>) => {
    for (const layer of map.getStyle().layers ?? []) {
      if (/continent/i.test(layer.id)) {
        try {
          map.setLayoutProperty(layer.id, "visibility", "none");
        } catch {
          /* ignore */
        }
      }
    }
  };

  const onMapLoad = () => {
    setLoaded(true);
    const map = mapRef.current?.getMap();
    if (!map) return;
    // Test/debug seam: expose the map + a render-settled flag so automated
    // review (scripts/webgl-review.mjs) can wait for the map to finish
    // painting. Note the pre-selection globe spin re-renders continuously, so
    // the flag only latches once the camera is at rest — wait on it AFTER a
    // selection, not on the cold globe.
    const w = window as unknown as {
      __ontoMap?: typeof map;
      __ontoMapIdle?: boolean;
    };
    w.__ontoMap = map;
    map.on("render", () => {
      w.__ontoMapIdle = false;
    });
    map.on("idle", () => {
      w.__ontoMapIdle = true;
    });
    hideContinentLabels(map);
    // A basemap swap (Onto menu) calls setStyle() under the hood; the <Map
    // projection> prop re-applies the projection, labels need re-hiding.
    map.on("style.load", () => hideContinentLabels(map));
  };

  // Grabbing the globe (mouse, touch, or two-finger) counts as a pan.
  const onDragStart = () => {
    panned.current = true;
    reportViewMoved(true);
  };
  // Arrow-key pans don't fire dragstart; catch them from the keyboard ease.
  const onMoveStart = (e: { originalEvent?: unknown }) => {
    const ev = e.originalEvent;
    if (ev instanceof KeyboardEvent && ev.key.startsWith("Arrow")) {
      panned.current = true;
      reportViewMoved(true);
    }
  };

  /** The part of X under the pointer (the topmost, where parts overlap). */
  const partAt = (e: MapLayerMouseEvent | MapLayerTouchEvent): string | undefined => {
    const f = e.features?.find((x) => x.layer.id === REFERENCE_FILL);
    return typeof f?.properties?.part === "string" ? f.properties.part : undefined;
  };
  const onMouseDown = (e: MapLayerMouseEvent) =>
    beginDrag(e, [e.lngLat.lng, e.lngLat.lat], partAt(e));
  const onMouseMove = (e: MapLayerMouseEvent) =>
    moveDrag(e, [e.lngLat.lng, e.lngLat.lat]);
  // A click (press and release without moving) on a part of X focuses it;
  // anywhere else lets go. Fires for taps too.
  const onClick = (e: MapLayerMouseEvent) => setFocusedId(partAt(e) ?? null);
  const onTouchStart = (e: MapLayerTouchEvent) =>
    beginDrag(e, [e.lngLat.lng, e.lngLat.lat], partAt(e));
  const onTouchMove = (e: MapLayerTouchEvent) =>
    moveDrag(e, [e.lngLat.lng, e.lngLat.lat]);

  const hoverReference = (on: boolean) => {
    if (dragging.current) return;
    const map = mapRef.current?.getMap();
    if (!map?.getLayer(REFERENCE_FILL)) return;
    map.setPaintProperty(
      REFERENCE_FILL,
      "fill-opacity",
      on ? 0.4 : ACCENTS.reference.fillOpacity,
    );
  };
  const onMouseEnter = () => {
    if (dragging.current) return;
    setCursor("grab");
    hoverReference(true);
  };
  const onMouseLeave = () => {
    if (dragging.current) return;
    setCursor("");
    hoverReference(false);
  };

  return (
    <>
    <Map
      ref={mapRef}
      mapStyle={mapStyle}
      initialViewState={initialViewState}
      projection={projection}
      // Tiles render the instant they arrive rather than cross-fading in over
      // ~300ms — paired with the prefetch above, textures land with the camera.
      fadeDuration={0}
      // Hold more tiles so revisits / swaps between two places don't re-download.
      maxTileCacheSize={512}
      attributionControl={false}
      // Pinned in place, X can't be grabbed (no grab cursor, no drag).
      interactiveLayerIds={referenceData && !pinned ? [REFERENCE_FILL] : []}
      onLoad={onMapLoad}
      onDragStart={onDragStart}
      onMoveStart={onMoveStart}
      onMoveEnd={syncViewMoved}
      onMouseDown={onMouseDown}
      onMouseMove={onMouseMove}
      onClick={onClick}
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      dragRotate={false}
      pitchWithRotate={false}
      touchPitch={false}
      maxPitch={0}
      style={{ position: "absolute", inset: 0 }}
    >
      {/* Attribution lives at the bottom of the Onto menu instead of on the map
          — see AttributionLine in GlassControls / SettingsSheet. */}
      {targetData && (
        <Source id="target" type="geojson" data={targetData}>
          <Layer
            id="target-fill"
            type="fill"
            filter={isFill}
            paint={{
              "fill-color": ["get", "fill"],
              "fill-opacity": ACCENTS.target.fillOpacity,
            }}
          />
          {[false, true].map((open) => (
            <Layer
              key={String(open)}
              id={open ? "target-line-open" : "target-line"}
              type="line"
              filter={lineOf(open)}
              layout={{ "line-join": "round", "line-cap": open ? "butt" : "round" }}
              paint={{
                "line-color": ["get", "line"],
                "line-width": ACCENTS.target.lineWidth,
                "line-opacity": ACCENTS.target.lineOpacity,
                ...(open ? { "line-dasharray": OPEN_DASH } : {}),
              }}
            />
          ))}
        </Source>
      )}

      {referenceData && (
        <Source id="reference" type="geojson" data={referenceData}>
          <Layer
            id={REFERENCE_FILL}
            type="fill"
            filter={isFill}
            paint={{
              "fill-color": ["get", "fill"],
              "fill-opacity": ACCENTS.reference.fillOpacity,
              "fill-opacity-transition": { duration: 130, delay: 0 },
            }}
          />
          {[false, true].map((open) => (
            <Layer
              key={String(open)}
              id={open ? "reference-line-open" : "reference-line"}
              type="line"
              filter={lineOf(open)}
              layout={{ "line-join": "round", "line-cap": open ? "butt" : "round" }}
              paint={{
                "line-color": ["get", "line"],
                "line-width": ACCENTS.reference.lineWidth,
                "line-opacity": ACCENTS.reference.lineOpacity,
                ...(open ? { "line-dasharray": OPEN_DASH } : {}),
              }}
            />
          ))}
        </Source>
      )}

      {/* Ski resorts: runs in their grade's color, lifts in ink, over both
          outlines. X's are redrawn with it per drag frame (paintReference). */}
      {(
        [
          [SKI_TARGET, skiTarget],
          [SKI_REFERENCE, skiReference],
        ] as const
      ).map(
        ([id, data]) =>
          data && (
            <Source key={id} id={id} type="geojson" data={data}>
              <Layer
                id={`${id}-runs`}
                type="line"
                filter={["==", ["get", "kind"], "run"]}
                layout={{ "line-join": "round", "line-cap": "round" }}
                paint={{
                  "line-color": ["get", "c"],
                  "line-width": RUN_WIDTH,
                  "line-opacity": 0.9,
                }}
              />
              <Layer
                id={`${id}-lifts`}
                type="line"
                filter={["==", ["get", "kind"], "lift"]}
                layout={{ "line-cap": "butt" }}
                paint={{
                  "line-color": ["get", "c"],
                  "line-width": LIFT_WIDTH,
                  "line-opacity": 0.85,
                  "line-dasharray": [6, 1.5],
                }}
              />
              {/* Names along the lines, once the resort is big enough to
                  read: runs in their grade's color, lifts in italic ink.
                  Lifts sit above runs, so a lift wins a crowded spot. */}
              <Layer
                id={`${id}-run-names`}
                type="symbol"
                minzoom={13}
                filter={["all", ["==", ["get", "kind"], "run"], ["has", "n"]]}
                layout={{ ...SKI_LABEL, "text-font": SKI_FONT.run }}
                paint={{ "text-color": ["get", "c"], ...SKI_LABEL_PAINT }}
              />
              <Layer
                id={`${id}-lift-names`}
                type="symbol"
                minzoom={12.5}
                filter={["all", ["==", ["get", "kind"], "lift"], ["has", "n"]]}
                layout={{ ...SKI_LABEL, "text-font": SKI_FONT.lift }}
                paint={{ "text-color": ["get", "c"], ...SKI_LABEL_PAINT }}
              />
            </Source>
          ),
      )}
    </Map>
    {canTurn && referencePlace && poses?.[focusedIndex] && (
      <RotateHandle
        key={focused}
        mapRef={mapRef}
        frame={referencePlace.partFrames[focusedIndex]}
        pose={knobPose}
        rotation={poses[focusedIndex].rotation}
        onTurn={turnLive}
        onCommit={commitTurn}
        color={colors.reference[focusedIndex]?.line ?? "currentColor"}
        label={referencePlace.parts[focusedIndex].shortLabel}
      />
    )}
    {/* Desktop map chrome (bottom-right, hidden on mobile). */}
    <MapControls
      mapRef={mapRef}
      fictional={fictional}
      projection={projection}
      onToggleProjection={onToggleProjection}
      shareUrl={shareUrl}
      originalLocations={originalLocations}
    />
    {/* Mobile: readout + all actions fused into one bottom-bar kebab. */}
    <BottomBar
      mapRef={mapRef}
      fictional={fictional}
      projection={projection}
      onToggleProjection={onToggleProjection}
      onReset={onReset}
      canReset={canReset}
      resetLabel={resetLabel}
      readout={readout}
      readoutColors={colors}
      shareUrl={shareUrl}
      originalLocations={originalLocations}
    />
    </>
  );
}
