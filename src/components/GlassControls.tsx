"use client";

import { useGlass } from "@/components/GlassConfig";
import SettingsControls from "@/components/SettingsControls";
import { DEFAULT_GLASS } from "@/lib/glass";
import { useIsMobile } from "@/lib/useIsMobile";
import AttributionLine from "@/components/AttributionLine";

/** Desktop floating control panel that opens from the "Onto" wordmark and tweaks
 *  the app's glass live. On mobile the same controls live in the SettingsSheet
 *  instead, so this returns null there. Deliberately a solid dark panel (not
 *  glass) so it stays legible whatever the glass config is set to. */
export default function GlassControls() {
  const { setCfg, open, setOpen } = useGlass();
  const isMobile = useIsMobile();
  if (!open || isMobile) return null;

  return (
    <div className="absolute left-6 top-[4.25rem] z-40 w-[19rem] max-w-[calc(100vw-3rem)] p-4 text-white duration-200 animate-in fade-in slide-in-from-top-2">
      {/* Panel surface on its own layer: a backdrop-filter on an ancestor of
          the DialKit controls would misplace their fixed-position dropdowns. */}
      <div className="absolute inset-0 -z-10 rounded-2xl bg-[#11141b]/92 shadow-2xl ring-1 ring-white/10 backdrop-blur-md" />

      <div className="mb-3 flex items-center justify-between">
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
            aria-label="Close glass controls"
            className="grid h-6 w-6 place-items-center rounded-full text-white/55 hover:bg-white/10 hover:text-white"
          >
            ✕
          </button>
        </div>
      </div>

      <SettingsControls />

      <p className="mt-3 text-[10px] leading-snug text-white/40">
        Refraction (Edge lens / Chromatic) needs a Chromium browser and shows best
        over high-contrast map areas.
      </p>

      <AttributionLine className="mt-3 border-t border-white/10 pt-3" />
    </div>
  );
}
