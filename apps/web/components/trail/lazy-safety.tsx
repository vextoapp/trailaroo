"use client";
import { type ComponentType, type ReactNode, useEffect, useState } from "react";
import type { SafetyPanelProps } from "./safety-panel";

/**
 * Keeps the safety panel out of first-load JS, but loads it straight away (not when scrolled to): safety sits above the
 * fold. Until it arrives, and if JavaScript never runs, the server's placeholder (`children`, with the official links) shows.
 */
export function LazySafety({ children, ...props }: Omit<SafetyPanelProps, "placeholder"> & { children: ReactNode }) {
  const [Panel, setPanel] = useState<ComponentType<SafetyPanelProps> | null>(null);
  useEffect(() => {
    let live = true;
    import("./safety-panel").then((mod) => live && setPanel(() => mod.default));
    return () => {
      live = false;
    };
  }, []);
  return Panel ? <Panel {...props} placeholder={children} /> : children;
}
