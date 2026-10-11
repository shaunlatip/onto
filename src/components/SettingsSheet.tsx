"use client";

import { useEffect } from "react";
import { useGlass } from "@/components/GlassConfig";
import SettingsControls from "@/components/SettingsControls";
import { DEFAULT_GLASS } from "@/lib/glass";
import { useIsMobile } from "@/lib/useIsMobile";
import AttributionLine from "@/components/AttributionLine";

/** The Onto customization surface — map style, background, and the live glass
 *  tuning — presented as a bottom sheet. Deliberately a solid dark panel (not
 *  glass) so it stays legible whatever the glass config is set to. Opened from
 *  the "Onto" item in the bottom-bar kebab. */
export default function SettingsSheet() {
  const { setCfg, open, setOpen } = useGlass();
  const isMobile = useIsMobile();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, setOpen]);

  // Desktop uses the GlassControls panel instead — don't mount the sheet there.
  if (!open || !isMobile) return null;

  return (
    <>
      {/* Scrim — tap to dismiss. */}
      <button
        type="button"
        aria-label="Close"
        onClick={() => setOpen(false)}
        className="fixed inset-0 z-40 cursor-default bg-black/40 backdrop-blur-[2px] duration-200 animate-in fade-in"
      />

      {/* Sheet — anchored to the bottom, constrained + centered on desktop. */}
      <div
        role="dialog"
        aria-label="Onto settings"
        className="fixed inset-x-0 bottom-0 z-50 mx-auto flex max-h-[86dvh] w-full max-w-md flex-col text-white duration-300 animate-in slide-in-from-bottom-4"
      >
        {/* Sheet surface on its own layer: a backdrop-filter on an ancestor of
            the DialKit controls would misplace their fixed-position dropdowns. */}
        <div className="absolute inset-0 -z-10 rounded-t-[1.75rem] bg-[#11141b]/95 shadow-2xl ring-1 ring-white/10 backdrop-blur-md" />

        {/* Drag handle. */}
        <div className="flex shrink-0 justify-center pt-2.5">
          <span className="h-1.5 w-10 rounded-full bg-white/25" />
        </div>

        <div className="flex items-center justify-between px-5 pb-3 pt-3">
          <span className="text-sm font-semibold tracking-tight text-white">
            Onto
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setCfg(DEFAULT_GLASS)}
              className="rounded-full px-2 py-0.5 text-[11px] text-white/55 hover:bg-white/10 hover:text-white"
            >
              Reset glass
            </button>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close"
              className="grid h-7 w-7 place-items-center rounded-full text-white/55 hover:bg-white/10 hover:text-white"
            >
              ✕
            </button>
          </div>
        </div>

        <div className="min-h-0 overflow-y-auto px-5 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
          <SettingsControls />

          <p className="mt-3 text-[10px] leading-snug text-white/40">
            Refraction (Edge lens / Chromatic) needs a Chromium browser and shows
            best over high-contrast map areas.
          </p>

          <AttributionLine className="mt-3 border-t border-white/10 pt-3" />
        </div>
      </div>
    </>
  );
}
