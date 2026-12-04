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
import type { Place } from "@/lib/types";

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
  /** Current centroid of X — used so a grab doesn't snap the shape to the cursor. */
  placement: [number, number] | null;
  /** Commit a new placement (centroid lng/lat) on drag release. */
  onDrag: (target: [number, number]) => void;
  /** X's turn about its own centroid, degrees clockwise. */
  rotation: number;
  /** Commit a turn (on release of the rotate knob, or per key press). */
  onRotate: (deg: number) => void;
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
}

const isFill: ExpressionSpecification = ["==", ["get", "role"], "fill"];
const lineOf = (open: boolean): ExpressionSpecification => [
  "all",
  ["==", ["get", "role"], "line"],
  ["==", ["get", "open"], open],
];
/** Where a fictional map just stops, its outline is a map edge, not a coast. */
const OPEN_DASH = [1.5, 2];

function setReferenceLineWidth(
  map: ReturnType<MapRef["getMap"]>,
  width: number,
) {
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
  placement,
  onDrag,
  rotation,
  onRotate,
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
  const latestTarget = useRef<[number, number] | null>(null);
  // Offset (in lng/lat) between X's centroid and the grab point, so the shape
  // moves *with* the cursor instead of snapping its center under it.
  const grabOffset = useRef<[number, number]>([0, 0]);
  const onDragRef = useRef(onDrag);
  const referencePlaceRef = useRef(referencePlace);
  const colorsRef = useRef(colors.reference);
  const placementRef = useRef(placement);
  const rotationRef = useRef(rotation);
  // X as currently drawn, including mid-drag and mid-turn frames.
  const shownRef = useRef<FeatureCollection | null>(referenceData);
  useEffect(() => {
    onDragRef.current = onDrag;
    referencePlaceRef.current = referencePlace;
    colorsRef.current = colors.reference;
    placementRef.current = placement;
    rotationRef.current = rotation;
    shownRef.current = referenceData;
    onViewMovedChangeRef.current = onViewMovedChange;
  });

  // Click X (without dragging it) to focus it: a knob appears to turn it.
  // Clicking anywhere else, Escape, or picking another place lets go. Stored
  // as the focused place's id, so a new pick is unfocused without an effect.
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const focused =
    !!referencePlace &&
    focusedId === referencePlace.id &&
    !!referenceData &&
    canRotate(referencePlace);
  useEffect(() => {
    if (!focused) return;
    const map = mapRef.current?.getMap();
    if (map?.getLayer(REFERENCE_FILL))
      setReferenceLineWidth(map, ACCENTS.reference.lineWidth + 0.75);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setFocusedId(null);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      // On unmount the map may already be removed (no style left to ask).
      if (map?.style && map.getLayer(REFERENCE_FILL))
        setReferenceLineWidth(map, ACCENTS.reference.lineWidth);
    };
  }, [focused]);

  // The knob reads where X is and how it's drawn right now (drag included).
  const knobCenter = useCallback((): [number, number] => {
    const place = referencePlaceRef.current;
    const at = latestTarget.current ?? placementRef.current ?? place?.center ?? [0, 0];
    return place ? clampPlacement(place, at) : at;
  }, []);
  const knobShape = useCallback(() => shownRef.current, []);
  /** Redraw X (and its resort's runs and lifts) for one drag or turn frame,
   *  straight to the sources: no React render per frame. */
  const paintReference = useCallback(
    (
      map: ReturnType<MapRef["getMap"]>,
      place: Place,
      at: [number, number],
      grabScale: number,
      deg: number,
    ) => {
      const data = placeFeatures(place, colorsRef.current, at, grabScale, deg);
      (map.getSource(REFERENCE_SOURCE) as GeoJSONSource | undefined)?.setData(data);
      shownRef.current = data;
      const ski = skiPlaced(place, at, grabScale, deg);
      if (ski) (map.getSource(SKI_REFERENCE) as GeoJSONSource | undefined)?.setData(ski);
    },
    [],
  );
  const turnLive = useCallback(
    (deg: number) => {
      const place = referencePlaceRef.current;
      const map = mapRef.current?.getMap();
      if (!place || !map) return;
      rotationRef.current = deg;
      const at = latestTarget.current ?? placementRef.current ?? place.center;
      paintReference(map, place, at, 1, deg);
    },
    [paintReference],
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
      hit: boolean,
    ) => {
      const place = referencePlaceRef.current;
      if (!place || !hit) return;
      dragging.current = true;
      const cur = placementRef.current ?? place.center;
      grabOffset.current = [cur[0] - lngLat[0], cur[1] - lngLat[1]];
      latestTarget.current = cur;
      const map = e.target;
      map.dragPan.disable();
      map.getCanvas().style.cursor = "grabbing";
      // press feedback: redraw in place, a hair larger
      paintReference(map, place, cur, GRAB_SCALE, rotationRef.current);
      if (map.getLayer(REFERENCE_FILL)) {
        map.setPaintProperty(REFERENCE_FILL, "fill-opacity", 0.44);
        setReferenceLineWidth(map, ACCENTS.reference.lineWidth + 0.75);
      }
    },
    [paintReference],
  );

  const moveDrag = useCallback(
    (e: MapLayerMouseEvent | MapLayerTouchEvent, lngLat: [number, number]) => {
      const place = referencePlaceRef.current;
      if (!dragging.current || !place) return;
      // Commit the clamped spot, so a drag past the map edge doesn't leave the
      // next grab's offset measured from somewhere the shape never went.
      const target = clampPlacement(place, [
        lngLat[0] + grabOffset.current[0],
        lngLat[1] + grabOffset.current[1],
      ]);
      latestTarget.current = target;
      paintReference(e.target, place, target, GRAB_SCALE, rotationRef.current);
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
          setReferenceLineWidth(map, ACCENTS.reference.lineWidth);
        }
      }
      if (latestTarget.current) onDragRef.current(latestTarget.current);
      // From here the committed placement is the truth again.
      latestTarget.current = null;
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

  const onMouseDown = (e: MapLayerMouseEvent) =>
    beginDrag(
      e,
      [e.lngLat.lng, e.lngLat.lat],
      !!e.features?.some((f) => f.layer.id === REFERENCE_FILL),
    );
  const onMouseMove = (e: MapLayerMouseEvent) =>
    moveDrag(e, [e.lngLat.lng, e.lngLat.lat]);
  // A click (press and release without moving) on X focuses it; anywhere
  // else lets go. Fires for taps too.
  const onClick = (e: MapLayerMouseEvent) => {
    const hit = e.features?.some((f) => f.layer.id === REFERENCE_FILL);
    setFocusedId(hit && referencePlace ? referencePlace.id : null);
  };
  const onTouchStart = (e: MapLayerTouchEvent) =>
    beginDrag(
      e,
      [e.lngLat.lng, e.lngLat.lat],
      !!e.features?.some((f) => f.layer.id === REFERENCE_FILL),
    );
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
      interactiveLayerIds={referenceData ? [REFERENCE_FILL] : []}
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
            </Source>
          ),
      )}
    </Map>
    {focused && referencePlace && (
      <RotateHandle
        mapRef={mapRef}
        center={knobCenter}
        shape={knobShape}
        rotation={rotation}
        onTurn={turnLive}
        onCommit={onRotate}
        color={colors.reference[0]?.ink ?? "currentColor"}
        label={referencePlace.shortLabel}
      />
    )}
    {/* Desktop map chrome (bottom-right, hidden on mobile). */}
    <MapControls
      mapRef={mapRef}
      fictional={fictional}
      projection={projection}
      onToggleProjection={onToggleProjection}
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
    />
    </>
  );
}
