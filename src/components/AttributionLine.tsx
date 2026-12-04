"use client";

import { createContext, useContext } from "react";
import { ATTRIBUTION } from "@/lib/map";
import { cn } from "@/lib/utils";

type Credit = { label: string; href?: string };

/** Credits for whatever fictional world is on screen (set by the page), shown
 *  ahead of the basemap's own. Empty on the real map. */
export const WorldCredits = createContext<Credit[]>([]);

/** Data credits as a single quiet line — sits at the bottom of the Onto menu
 *  (desktop panel and mobile sheet), styled for their dark surface. */
export default function AttributionLine({ className }: { className?: string }) {
  const world = useContext(WorldCredits);
  const credits = [...world, ...ATTRIBUTION];
  return (
    <p className={cn("text-[10px] leading-relaxed text-white/35", className)}>
      {credits.map((a, i) => (
        <span key={a.label}>
          {i > 0 && <span className="text-white/20"> · </span>}
          {a.href ? (
            <a
              href={a.href}
              target="_blank"
              rel="noreferrer noopener"
              className="underline-offset-2 transition-colors hover:text-white/70 hover:underline"
            >
              {a.label}
            </a>
          ) : (
            a.label
          )}
        </span>
      ))}
    </p>
  );
}
