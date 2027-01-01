"use client";
import { type ReactNode, useLayoutEffect, useState } from "react";

/** The longest a timer can wait (about 25 days). A report may last longer, so then it looks again. */
const LONGEST_MS = 2 ** 31 - 1;

/**
 * Shows a report until its time is up, by the phone's clock: a kept page, or one left open, outlives its reports.
 * Looks again when the page comes back, as timers stop while the phone sleeps.
 */
export function UntilExpiry({ at, children }: { at: string; children: ReactNode }) {
  const [over, setOver] = useState(false);
  useLayoutEffect(() => { // before the browser paints
    let timer: ReturnType<typeof setTimeout>;
    const look = () => {
      clearTimeout(timer);
      const left = Date.parse(at) - Date.now();
      setOver(left <= 0);
      if (left > 0) timer = setTimeout(look, Math.min(left, LONGEST_MS));
    };
    look();
    document.addEventListener("visibilitychange", look);
    window.addEventListener("pageshow", look);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", look);
      window.removeEventListener("pageshow", look);
    };
  }, [at]);
  return over ? null : children;
}
