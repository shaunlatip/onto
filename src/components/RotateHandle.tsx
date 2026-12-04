"use client";

import type { FeatureCollection, Position } from "geojson";
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { MapRef } from "react-map-gl/maplibre";

type MapLike = ReturnType<MapRef["getMap"]>;

/** Gap between the shape's farthest point and the knob, in px. */
const GAP = 26;
/** Most vertices sampled to measure the shape's on-screen reach. */
const SAMPLES = 360;
/** Free rotation sticks to these within this many degrees; Shift snaps to 15°. */
const DETENTS = [0, 90, 180, 270];
const DETENT_DEG = 3;

/** Where the knob may sit: clear of the composer (top), the readout and
 *  controls (bottom) and the screen edges. */
const SAFE = (w: number, h: number) => ({ l: 32, r: w - 32, t: 112, b: h - 128 });

const norm = (deg: number) => ((deg % 360) + 360) % 360;

function snap(deg: number, coarse: boolean): number {
  if (coarse) return norm(Math.round(deg / 15) * 15);
  const d = norm(deg);
  for (const t of DETENTS) {
    const off = ((d - t + 540) % 360) - 180;
    if (Math.abs(off) < DETENT_DEG) return t;
  }
  return d;
}

/** Screen angle of a point around a center, clockwise from straight up. */
const angleOf = (cx: number, cy: number, x: number, y: number) =>
  (Math.atan2(x - cx, cy - y) * 180) / Math.PI;

interface RotateHandleProps {
  mapRef: React.RefObject<MapRef | null>;
  /** Where the shape's centroid sits (lon/lat). */
  center: () => [number, number];
  /** The outline as currently drawn (changes during drag and rotation). */
  shape: () => FeatureCollection | null;
  rotation: number;
  /** Every step of a turn, for the live redraw (no React state). */
  onTurn: (deg: number) => void;
  /** The turn is over; commit it. */
  onCommit: (deg: number) => void;
  /** The ink of the shape's (first) part. */
  color: string;
  label: string;
}

/** The knob that turns a focused shape. It orbits the shape on a circle just
 *  outside its farthest point, sitting at the shape's own "up", so it turns
 *  with the shape like a dial. Drag it, or focus it and use the arrow keys
 *  (Shift for 15° steps). */
export default function RotateHandle({
  mapRef,
  center,
  shape,
  rotation,
  onTurn,
  onCommit,
  color,
  label,
}: RotateHandleProps) {
  const knobRef = useRef<HTMLButtonElement>(null);
  const stemRef = useRef<SVGLineElement>(null);
  const badgeRef = useRef<HTMLDivElement>(null);
  const live = useRef({ deg: rotation, radius: 60, turning: false, grab: 0, start: 0 });
  const [turning, setTurning] = useState(false);
  // Mid-drag the angle lives here (the parent only hears it on release);
  // otherwise the prop is the truth, so an outside reset shows at once.
  const [dragShown, setShown] = useState(rotation);
  const shown = turning ? dragShown : Math.round(rotation);

  // Position from the map each frame it renders. Style writes only.
  useEffect(() => {
    const map = mapRef.current?.getMap();
    if (!map) return;
    const place = () => {
      const c = map.project(center());
      const s = live.current;
      if (!s.turning) s.radius = reach(map, shape(), c.x, c.y) + GAP;
      const a = (s.deg * Math.PI) / 180;
      const dx = Math.sin(a);
      const dy = -Math.cos(a);
      // A shape bigger than the screen would push the knob off it or under
      // the composer: pull it in along the same direction until it's clear.
      const canvas = map.getCanvas();
      const safe = SAFE(canvas.clientWidth, canvas.clientHeight);
      let r = s.radius;
      if (dx > 0) r = Math.min(r, (safe.r - c.x) / dx);
      if (dx < 0) r = Math.min(r, (safe.l - c.x) / dx);
      if (dy > 0) r = Math.min(r, (safe.b - c.y) / dy);
      if (dy < 0) r = Math.min(r, (safe.t - c.y) / dy);
      r = Math.max(r, 36);
      const x = Math.min(safe.r, Math.max(safe.l, c.x + dx * r));
      const y = Math.min(safe.b, Math.max(safe.t, c.y + dy * r));
      if (knobRef.current) knobRef.current.style.transform = `translate(${x}px, ${y}px) translate(-50%, -50%) rotate(${s.deg}deg)`;
      const stem = stemRef.current;
      if (stem) {
        // The stem bridges shape edge to knob; pulled inside the shape, the
        // knob stands alone.
        const r0 = s.radius - GAP + 6;
        const r1 = r - 13;
        stem.style.opacity = r1 > r0 + 4 ? "" : "0";
        stem.setAttribute("x1", String(c.x + dx * r0));
        stem.setAttribute("y1", String(c.y + dy * r0));
        stem.setAttribute("x2", String(c.x + dx * r1));
        stem.setAttribute("y2", String(c.y + dy * r1));
      }
      if (badgeRef.current) badgeRef.current.style.transform = `translate(${x}px, ${y - 30}px) translate(-50%, -50%)`;
    };
    live.current.deg = rotation;
    place();
    map.on("render", place);
    return () => {
      map.off("render", place);
    };
  }, [mapRef, center, shape, rotation]);

  const turnTo = (deg: number) => {
    live.current.deg = deg;
    setShown(Math.round(deg));
    onTurn(deg);
    mapRef.current?.getMap().triggerRepaint();
  };

  const onPointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    const map = mapRef.current?.getMap();
    if (!map) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const c = map.project(center());
    const rect = map.getCanvas().getBoundingClientRect();
    const s = live.current;
    s.turning = true;
    s.start = s.deg;
    s.grab = angleOf(c.x, c.y, e.clientX - rect.left, e.clientY - rect.top);
    setTurning(true);
    setShown(Math.round(s.deg));
  };
  const onPointerMove = (e: PointerEvent<HTMLButtonElement>) => {
    const s = live.current;
    const map = mapRef.current?.getMap();
    if (!s.turning || !map) return;
    const c = map.project(center());
    const rect = map.getCanvas().getBoundingClientRect();
    const a = angleOf(c.x, c.y, e.clientX - rect.left, e.clientY - rect.top);
    turnTo(snap(s.start + a - s.grab, e.shiftKey));
  };
  const end = () => {
    const s = live.current;
    if (!s.turning) return;
    s.turning = false;
    setTurning(false);
    onCommit(s.deg);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    const step = e.shiftKey ? 15 : 1;
    let next: number | null = null;
    if (e.key === "ArrowRight" || e.key === "ArrowUp") next = live.current.deg + step;
    else if (e.key === "ArrowLeft" || e.key === "ArrowDown") next = live.current.deg - step;
    else if (e.key === "Home") next = 0;
    if (next === null) return;
    e.preventDefault();
    const deg = e.shiftKey ? snap(next, true) : norm(next);
    turnTo(deg);
    onCommit(deg);
  };

  return (
    <>
      <svg className="pointer-events-none absolute inset-0 z-10 h-full w-full overflow-visible" aria-hidden>
        <line ref={stemRef} stroke={color} strokeWidth={1.5} strokeLinecap="round" strokeDasharray="2 3" opacity={0.7} />
      </svg>
      <button
        ref={knobRef}
        type="button"
        role="slider"
        aria-label={`Rotate ${label}`}
        aria-valuemin={0}
        aria-valuemax={359}
        aria-valuenow={shown}
        aria-valuetext={`${shown} degrees`}
        title="Drag to rotate. Shift snaps to 15°."
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={end}
        onPointerCancel={end}
        onKeyDown={onKeyDown}
        onDoubleClick={() => {
          turnTo(0);
          onCommit(0);
        }}
        style={{ color, touchAction: "none" }}
        className="absolute left-0 top-0 z-20 grid h-7 w-7 cursor-grab place-items-center rounded-full border border-black/[0.06] bg-white/90 shadow-[0_1px_2px_rgba(0,0,0,0.12),0_4px_12px_rgba(0,0,0,0.12)] outline-none backdrop-blur-sm transition-[scale,box-shadow] duration-150 ease-out-soft before:absolute before:-inset-2 hover:scale-110 focus-visible:ring-2 focus-visible:ring-current/50 active:scale-95 active:cursor-grabbing motion-safe:animate-in motion-safe:fade-in motion-safe:zoom-in-90"
      >
        <svg width="15" height="15" viewBox="0 0 256 256" fill="currentColor" aria-hidden>
          {/* Phosphor arrow-clockwise (bold) */}
          <path d="M244,56v48a12,12,0,0,1-12,12H184a12,12,0,1,1,0-24H201.1l-19-17.38c-.13-.12-.26-.24-.38-.37A76,76,0,1,0,180.18,184a12,12,0,0,1,17.4,16.53,100,100,0,1,1,1.9-143.17L220,76.2V56a12,12,0,0,1,24,0Z" />
        </svg>
      </button>
      <div
        ref={badgeRef}
        aria-hidden
        className={`tabular pointer-events-none absolute left-0 top-0 z-20 rounded-md bg-foreground/85 px-1.5 py-0.5 text-[11px] font-medium text-background transition-opacity duration-150 ${turning ? "opacity-100" : "opacity-0"}`}
      >
        {shown}°
      </div>
    </>
  );
}

/** Farthest on-screen distance from (cx, cy) to the outline, sampled. */
function reach(map: MapLike, fc: FeatureCollection | null, cx: number, cy: number): number {
  if (!fc) return 40;
  const pts: Position[] = [];
  for (const f of fc.features) {
    if (f.properties?.role !== "fill" || f.geometry.type !== "MultiPolygon") continue;
    for (const poly of f.geometry.coordinates) for (const p of poly[0]) pts.push(p);
  }
  const step = Math.max(1, Math.floor(pts.length / SAMPLES));
  let max = 0;
  for (let i = 0; i < pts.length; i += step) {
    const p = map.project(pts[i] as [number, number]);
    max = Math.max(max, Math.hypot(p.x - cx, p.y - cy));
  }
  return max;
}
