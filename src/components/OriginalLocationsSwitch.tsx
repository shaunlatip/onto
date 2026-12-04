"use client";

import { useId, type ReactNode, type Ref } from "react";
import type { OriginalLocationsSetting } from "@/lib/types";
import { cn } from "@/lib/utils";

interface OriginalLocationsSwitchProps {
  setting: OriginalLocationsSetting;
  /** The row's own layout and hover, from the menu it sits in. */
  className?: string;
  /** Leading icon, for menus whose rows all carry one. */
  icon?: ReactNode;
  ref?: Ref<HTMLButtonElement>;
}

/** The "Original locations" row: a label, what it does (or why it can't
 *  apply right now), and a switch. Shared by the desktop settings menu and the
 *  mobile menu. */
export default function OriginalLocationsSwitch({
  setting,
  className,
  icon,
  ref,
}: OriginalLocationsSwitchProps) {
  const { on, available, onToggle } = setting;
  const id = useId();
  return (
    <button
      ref={ref}
      type="button"
      role="switch"
      aria-checked={on}
      aria-labelledby={`${id}-label`}
      aria-describedby={`${id}-hint`}
      onClick={onToggle}
      className={cn("flex w-full items-center gap-3 text-left", className)}
    >
      {icon}
      <span className="min-w-0 flex-1">
        <span id={`${id}-label`} className="block">
          Original locations
        </span>
        <span id={`${id}-hint`} className="block text-xs text-foreground/55">
          {available
            ? "Both places where they really are"
            : "Needs both places on the same map"}
        </span>
      </span>
      <span
        aria-hidden
        className={cn(
          "relative h-[18px] w-8 shrink-0 rounded-full transition-colors duration-150",
          on ? "bg-foreground/75" : "bg-foreground/15",
          // Kept as set, but faded while it can't apply.
          !available && "opacity-40",
        )}
      >
        <span
          className={cn(
            "absolute left-0.5 top-0.5 size-3.5 rounded-full bg-white shadow-sm transition-[translate] duration-150 ease-out-soft",
            on && "translate-x-3.5",
          )}
        />
      </span>
    </button>
  );
}
