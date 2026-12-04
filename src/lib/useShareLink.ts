"use client";

import { useEffect, useState } from "react";
import { sendLink } from "./share";

type Sent = "shared" | "copied" | "failed";

/** What the share control says after a share. */
export const SENT_LABEL: Record<Sent, string> = {
  shared: "Link shared",
  copied: "Link copied",
  failed: "Couldn't copy the link",
};

/** Share the comparison on screen, and remember for a moment how it went so
 *  the button can say so. */
export function useShareLink(makeUrl: (() => string) | null) {
  const [sent, setSent] = useState<Sent | null>(null);

  useEffect(() => {
    if (!sent) return;
    const t = setTimeout(() => setSent(null), 1800);
    return () => clearTimeout(t);
  }, [sent]);

  async function share() {
    if (!makeUrl) return;
    const result = await sendLink(makeUrl());
    setSent(result === "cancelled" ? null : result);
  }

  // The link went out (copied or shared), so the control shows a check.
  const done = sent === "copied" || sent === "shared";
  return { share, sent, done };
}
