/** A place's color. `line`/`fill` paint the map outline; `ink` is the text-safe
 *  variant for names in the sentence + readout. Fill opacity is set per role
 *  (a faint target vs a more solid reference) in the map layer, not here. */
export interface SpanColor {
  key: string;
  line: string;
  fill: string;
  ink: string;
}

/** Ten distinct, map-legible hues: enough for every place on screen to have
 *  its own (five per side at most). New places cycle through these in order. */
export const PALETTE: SpanColor[] = [
  { key: "emerald", line: "#0f9d63", fill: "#13a86f", ink: "#0a7a4d" },
  { key: "amber", line: "#d9870a", fill: "#f3a51f", ink: "#a9680a" },
  { key: "indigo", line: "#4f5bd5", fill: "#5d69e0", ink: "#3b46ad" },
  { key: "rose", line: "#df3f74", fill: "#ec5b8c", ink: "#b82a5c" },
  { key: "teal", line: "#0d97a4", fill: "#15b1bf", ink: "#0a7480" },
  { key: "violet", line: "#864ff0", fill: "#9b73f7", ink: "#6a39cc" },
  { key: "coral", line: "#ec6336", fill: "#f4824f", ink: "#c44a20" },
  { key: "blue", line: "#2f6df0", fill: "#4a83f5", ink: "#2356c9" },
  { key: "olive", line: "#6f8f12", fill: "#86a81c", ink: "#566f0c" },
  { key: "fuchsia", line: "#c0399f", fill: "#d457b5", ink: "#9c2a80" },
];

/** Session-stable color assignment that never shows two places in one color.
 *  - a never-seen place gets the next free color in rotation
 *  - a place seen before gets its old color back, unless something else on
 *    screen holds it now
 *  Live entirely in event handlers (never during render). */
export class ColorAssigner {
  private byId = new Map<string, number>();
  private next = 0;

  /** Colors for every place on screen, aligned with `ids`, all distinct (the
   *  same place on both sides gets two). Places that already had a color keep
   *  it before any newcomer picks, so adding a place never recolors another. */
  assign(ids: string[]): SpanColor[] {
    const used = new Set<number>();
    const slots: (number | undefined)[] = ids.map((id) => {
      const idx = this.byId.get(id);
      if (idx === undefined || used.has(idx)) return undefined;
      used.add(idx);
      return idx;
    });
    return ids.map((id, i) => {
      let idx = slots[i];
      if (idx !== undefined) return PALETTE[idx];
      const own = this.byId.get(id);
      if (own !== undefined && ids.indexOf(id) < i) {
        // A repeat of a place shown earlier in the list: the next free hue
        // after its own, so it's stable across calls and the original keeps
        // its color.
        idx = this.freeFrom(own + 1, used);
      } else {
        idx = this.freeFrom(this.next, used);
        this.next = idx + 1;
        this.byId.set(id, idx);
      }
      used.add(idx);
      return PALETTE[idx];
    });
  }

  /** Give places their palette index up front (a shared link's colors), so
   *  the next `assign` keeps them. */
  seed(indexById: Record<string, number>) {
    for (const [id, idx] of Object.entries(indexById)) {
      this.byId.set(id, idx);
      this.next = Math.max(this.next, idx + 1);
    }
  }

  private freeFrom(start: number, used: Set<number>): number {
    for (let k = 0; k < PALETTE.length; k++) {
      const idx = (start + k) % PALETTE.length;
      if (!used.has(idx)) return idx;
    }
    return start % PALETTE.length;
  }
}
