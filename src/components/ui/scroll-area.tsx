"use client";

import * as React from "react";
import * as ScrollAreaPrimitive from "@radix-ui/react-scroll-area";

import { cn } from "@/lib/utils";

function ScrollArea({
  className,
  viewportClassName,
  viewportProps,
  children,
  ...props
}: React.ComponentProps<typeof ScrollAreaPrimitive.Root> & {
  /** Applied to the scrolling viewport — put height/max-height caps here, not on
   *  the Root, so the overflow (and thus the scrollbar) resolves correctly. */
  viewportClassName?: string;
  /** Extra attributes for the scrolling viewport, e.g. to make it the listbox
   *  itself so the scrolling element and the popup are one node. */
  viewportProps?: React.ComponentProps<typeof ScrollAreaPrimitive.Viewport>;
}) {
  return (
    <ScrollAreaPrimitive.Root
      data-slot="scroll-area"
      className={cn("relative", className)}
      {...props}
    >
      <ScrollAreaPrimitive.Viewport
        {...viewportProps}
        data-slot="scroll-area-viewport"
        className={cn(
          "focus-visible:ring-ring/50 size-full rounded-[inherit] transition-[color,box-shadow] outline-none focus-visible:ring-[3px] focus-visible:outline-1",
          // Radix wraps content in a `display:table` div that shrink-wraps to
          // content width, letting wide rows overflow horizontally and defeat
          // `truncate`. Force it block so content is bounded to the viewport.
          "[&>div]:!block",
          viewportClassName,
        )}
      >
        {children}
      </ScrollAreaPrimitive.Viewport>
      <ScrollBar />
      <ScrollAreaPrimitive.Corner />
    </ScrollAreaPrimitive.Root>
  );
}

function ScrollBar({
  className,
  orientation = "vertical",
  ...props
}: React.ComponentProps<typeof ScrollAreaPrimitive.ScrollAreaScrollbar>) {
  return (
    <ScrollAreaPrimitive.ScrollAreaScrollbar
      data-slot="scroll-area-scrollbar"
      orientation={orientation}
      // Only the thumb shows: no track, no border. A thin pill inset from the
      // edge, a little wider and darker under the pointer.
      className={cn(
        "group/bar flex touch-none bg-transparent select-none",
        orientation === "vertical" && "h-full w-2.5 justify-center py-1.5",
        orientation === "horizontal" && "h-2.5 flex-col justify-center px-1.5",
        className,
      )}
      {...props}
    >
      <ScrollAreaPrimitive.ScrollAreaThumb
        data-slot="scroll-area-thumb"
        className={cn(
          "relative rounded-full bg-foreground/20 transition-[background-color,width,height] duration-150 group-hover/bar:bg-foreground/35",
          // the hit area stays the whole 10 px strip
          "before:absolute before:top-1/2 before:left-1/2 before:size-full before:min-h-11 before:min-w-11 before:-translate-x-1/2 before:-translate-y-1/2",
          orientation === "vertical" ? "!w-1 group-hover/bar:!w-1.5" : "!h-1 group-hover/bar:!h-1.5",
        )}
      />
    </ScrollAreaPrimitive.ScrollAreaScrollbar>
  );
}

export { ScrollArea, ScrollBar };
