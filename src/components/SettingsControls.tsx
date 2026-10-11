"use client";

import { Folder, SelectControl, Slider } from "dialkit";
import { useBackground } from "@/components/BackgroundConfig";
import { useGlass } from "@/components/GlassConfig";
import { useMapStyle } from "@/components/MapStyleConfig";
import { BACKGROUND_STYLES } from "@/lib/background";
import {
  GLASS_BRANCHES,
  GLASS_SLIDERS,
  type GlassBranch,
  type GlassConfig,
} from "@/lib/glass";
import { MAP_STYLES } from "@/lib/map";

const toOptions = (items: { key: string; label: string }[]) =>
  items.map((i) => ({ value: i.key, label: i.label }));

const MAP_STYLE_OPTIONS = toOptions(MAP_STYLES);
const BACKGROUND_OPTIONS = toOptions(BACKGROUND_STYLES);
const BRANCH_OPTIONS = toOptions(GLASS_BRANCHES);

/** The Onto customization controls — map style, background, and live glass
 *  tuning — built from DialKit's standalone controls and wired to the app's
 *  own config contexts. Shared by the desktop panel (GlassControls) and the
 *  mobile SettingsSheet.
 *
 *  The `.dialkit-root` wrapper carries DialKit's theme variables and is where
 *  its select dropdowns portal to. Dropdowns are `position: fixed`, so no
 *  ancestor of this element may set `backdrop-filter` or `transform` —
 *  either would turn that ancestor into the dropdown's containing block and
 *  misplace it. */
export default function SettingsControls() {
  const { cfg, setCfg } = useGlass();
  const { styleKey, setStyleKey } = useMapStyle();
  const { bgKey, setBgKey } = useBackground();

  const set = (k: keyof GlassConfig) => (v: number) =>
    setCfg((c) => ({ ...c, [k]: v }));
  const sliders = GLASS_SLIDERS.filter(
    (s) => !s.branches || s.branches.includes(cfg.branch),
  );

  return (
    <div className="dialkit-root onto-dial" data-theme="dark">
      <Folder title="Scene">
        <SelectControl
          label="Map style"
          value={styleKey}
          options={MAP_STYLE_OPTIONS}
          onChange={setStyleKey}
        />
        <SelectControl
          label="Background"
          value={bgKey}
          options={BACKGROUND_OPTIONS}
          onChange={setBgKey}
        />
      </Folder>
      <Folder title="Glass">
        <SelectControl
          label="Style"
          value={cfg.branch}
          options={BRANCH_OPTIONS}
          onChange={(v) => setCfg((c) => ({ ...c, branch: v as GlassBranch }))}
        />
        {sliders.map((s) => (
          <Slider
            key={s.key}
            label={s.label}
            value={cfg[s.key] as number}
            min={s.min}
            max={s.max}
            step={s.step}
            unit={s.unit}
            onChange={set(s.key)}
          />
        ))}
      </Folder>
    </div>
  );
}
