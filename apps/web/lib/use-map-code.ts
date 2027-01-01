import { type ComponentType, useCallback, useState } from "react";
import { useLazyTries } from "./use-lazy";

/** Why a map isn't there: this browser can't draw one (no WebGL), or its code didn't load. */
export type NoMapWhy = "cannot" | "failed";

/** A map's code, loaded lazily, and why there's no map if there isn't one. Pass `onCannot` to the map. */
export function useMapCode<P>(load: () => Promise<{ default: ComponentType<P> }>) {
  const { found, failures, again } = useLazyTries(load);
  const [cannot, setCannot] = useState(false);
  const Shown = found === "none" || cannot ? undefined : found;
  const why: NoMapWhy | undefined = cannot ? "cannot" : !Shown && failures > 0 ? "failed" : undefined;
  return { Shown, why, failures, again, onCannot: useCallback(() => setCannot(true), []) };
}
