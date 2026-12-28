"use client";
import { useEffect } from "react";
import { canDownload, hasDownloads } from "@/lib/downloads/index-store";

/** Loads the code for looking after downloads and does `work` with it. Nothing loads when there are none. */
function look(work: (upkeep: typeof import("@/lib/downloads/upkeep")) => Promise<void>): void {
  if (!hasDownloads() || !canDownload()) return;
  import("@/lib/downloads/upkeep").then(work).catch((error) => console.error("downloads", error));
}

/**
 * Once the page has loaded and is idle, checks the phone's downloads, carries on with unfinished ones and refreshes
 * old ones. Carries on again whenever signal comes back.
 */
export function DownloadsKeeper() {
  useEffect(() => {
    let live = true;
    const start = () => {
      const idle = window.requestIdleCallback ?? ((cb: () => void) => setTimeout(cb, 200));
      idle(() => {
        if (live) look((upkeep) => upkeep.keepUp());
      });
    };
    const carryOn = () => look((upkeep) => upkeep.carryOn());
    if (document.readyState === "complete") start();
    else window.addEventListener("load", start, { once: true });
    window.addEventListener("online", carryOn);
    return () => {
      live = false;
      window.removeEventListener("load", start);
      window.removeEventListener("online", carryOn);
    };
  }, []);
  return null;
}
