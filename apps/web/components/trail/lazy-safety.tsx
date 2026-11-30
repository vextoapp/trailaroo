"use client";
import { type ComponentType, type ReactNode, useEffect, useState } from "react";
import type { SafetyPanelProps } from "./safety-panel";

/**
 * Keeps the safety panel out of first-load JS, but loads it straight away (not when scrolled to): safety sits above the
 * fold. Until it arrives, and if JavaScript never runs, the server's placeholder (`children`, with the official links)
 * shows. If the panel's code can't load, the server's `failed` note ("We couldn't load alerts", with links) replaces it.
 * Neither is a live region, nor are the panel's notices: they are read in place, never announced as they change.
 */
export function LazySafety({ children, failed, ...props }: Omit<SafetyPanelProps, "placeholder"> & { children: ReactNode; failed: ReactNode }) {
  const [Panel, setPanel] = useState<ComponentType<SafetyPanelProps> | "failed" | null>(null);
  useEffect(() => {
    let live = true;
    import("./safety-panel").then(
      (mod) => live && setPanel(() => mod.default),
      () => live && setPanel("failed"),
    );
    return () => {
      live = false;
    };
  }, []);
  if (Panel === "failed") return failed;
  return Panel ? <Panel {...props} placeholder={children} /> : children;
}
