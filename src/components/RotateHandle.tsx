"use client";

import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { MapRef } from "react-map-gl/maplibre";
import { clampPlacement, rotateAnchor } from "@/lib/geo";
import type { Frame, Pose } from "@/lib/types";

/** Distance from the shape's top edge to the knob's center, in px. */
const GAP = 22;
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
  /** The focused part's outline in its own frame. */
  frame: Frame;
  /** The part's pose right now (a drag or turn in progress included). */
  pose: () => Pose | null;
  /** The committed turn, degrees clockwise. */
  rotation: number;
  /** Every step of a turn, for the live redraw (no React state). */
  onTurn: (deg: number) => void;
  /** The turn is over; commit it. */
  onCommit: (deg: number) => void;
  /** The part's ink. */
  color: string;
  label: string;
}

/** The knob that turns a focused part. It sits a fixed distance past the
 *  part's top edge, along the part's own "up", so it is carried round with the
 *  outline like a handle fixed to it. Drag it, or focus it and use the arrow
 *  keys (Shift for 15° steps). */
export default function RotateHandle({
  mapRef,
  frame,
  pose,
  rotation,
  onTurn,
  onCommit,
  color,
  label,
}: RotateHandleProps) {
  const knobRef = useRef<HTMLButtonElement>(null);
  const stemRef = useRef<SVGLineElement>(null);
  const live = useRef({ deg: rotation, turning: false, grab: 0, start: 0 });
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
      const p = pose();
      const knob = knobRef.current;
      if (!p || !knob) return;
      const c = map.project(clampPlacement(frame, p.at));
      const a = map.project(rotateAnchor(frame, p));
      // Out from the center through the anchor; straight along the turn if
      // the anchor sits on the center (a sliver of a shape).
      let dx = a.x - c.x;
      let dy = a.y - c.y;
      let edge = Math.hypot(dx, dy);
      if (edge < 1) {
        const r = (p.rotation * Math.PI) / 180;
        dx = Math.sin(r);
        dy = -Math.cos(r);
        edge = 0;
      } else {
        dx /= edge;
        dy /= edge;
      }
      // A shape bigger than the screen would push the knob off it or under
      // the composer: pull it in along the same line until it's clear.
      const canvas = map.getCanvas();
      const safe = SAFE(canvas.clientWidth, canvas.clientHeight);
      let r = edge + GAP;
      if (dx > 0) r = Math.min(r, (safe.r - c.x) / dx);
      if (dx < 0) r = Math.min(r, (safe.l - c.x) / dx);
      if (dy > 0) r = Math.min(r, (safe.b - c.y) / dy);
      if (dy < 0) r = Math.min(r, (safe.t - c.y) / dy);
      r = Math.max(r, 24);
      const x = c.x + dx * r;
      const y = c.y + dy * r;
      // `translate`, not `transform`: CSS applies the pressed-state `scale`
      // inside `translate` but outside `transform`, where it would shrink
      // the whole offset and throw the knob toward the corner on press.
      knob.style.translate = `calc(${x}px - 50%) calc(${y}px - 50%)`;
      const stem = stemRef.current;
      if (stem) {
        // From the edge to the knob's rim; pulled inside the shape, none.
        const r1 = r - 10;
        stem.style.opacity = r1 > edge + 3 ? "" : "0";
        stem.setAttribute("x1", String(c.x + dx * edge));
        stem.setAttribute("y1", String(c.y + dy * edge));
        stem.setAttribute("x2", String(c.x + dx * r1));
        stem.setAttribute("y2", String(c.y + dy * r1));
      }
    };
    live.current.deg = rotation;
    place();
    map.on("render", place);
    return () => {
      map.off("render", place);
    };
  }, [mapRef, frame, pose, rotation]);

  const turnTo = (deg: number) => {
    live.current.deg = deg;
    setShown(Math.round(deg));
    onTurn(deg);
    mapRef.current?.getMap().triggerRepaint();
  };

  const centerOnScreen = () => {
    const map = mapRef.current?.getMap();
    const p = pose();
    if (!map || !p) return null;
    const c = map.project(clampPlacement(frame, p.at));
    const rect = map.getCanvas().getBoundingClientRect();
    return { x: c.x + rect.left, y: c.y + rect.top };
  };

  const onPointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    const c = centerOnScreen();
    if (!c) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const s = live.current;
    s.turning = true;
    s.start = s.deg;
    s.grab = angleOf(c.x, c.y, e.clientX, e.clientY);
    setTurning(true);
    setShown(Math.round(s.deg));
  };
  const onPointerMove = (e: PointerEvent<HTMLButtonElement>) => {
    const s = live.current;
    const c = centerOnScreen();
    if (!s.turning || !c) return;
    const a = angleOf(c.x, c.y, e.clientX, e.clientY);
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
        <line ref={stemRef} stroke={color} strokeWidth={1} strokeLinecap="round" opacity={0.45} />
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
        style={{ touchAction: "none" }}
        className="absolute left-0 top-0 z-20 grid size-5 cursor-grab place-items-center rounded-full border border-black/[0.08] bg-white/95 text-foreground/55 shadow-[0_1px_2px_rgba(0,0,0,0.08)] outline-none transition-[color,scale] duration-150 ease-out-soft before:absolute before:-inset-2 hover:text-foreground/85 focus-visible:ring-2 focus-visible:ring-foreground/35 active:scale-95 active:cursor-grabbing motion-safe:animate-in motion-safe:fade-in"
      >
        <svg width="11" height="11" viewBox="0 0 256 256" fill="currentColor" aria-hidden>
          {/* Phosphor arrow-clockwise (regular) */}
          <path d="M240,56v48a8,8,0,0,1-8,8H184a8,8,0,0,1,0-16H211.4L184.81,71.64l-.25-.24a80,80,0,1,0-1.67,114.78,8,8,0,0,1,11,11.63A95.44,95.44,0,0,1,128,224h-1.32A96,96,0,1,1,195.75,60L224,85.8V56a8,8,0,1,1,16,0Z" />
        </svg>
      </button>
    </>
  );
}
