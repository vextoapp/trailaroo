"use client";
import type { ComponentProps } from "react";
import { useLazy } from "@/lib/use-lazy";

const load = () => import("./trail-map");

/** Keeps MapLibre out of the first-load bundle (CLAUDE.md > Performance budget). */
export function LazyMap(props: ComponentProps<Awaited<ReturnType<typeof load>>["default"]>) {
  const TrailMap = useLazy(load);
  return TrailMap && TrailMap !== "none" && <TrailMap {...props} />;
}
