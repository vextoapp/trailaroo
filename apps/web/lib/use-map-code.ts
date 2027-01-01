import { type ComponentType, useEffect, useState } from "react";
import { useLazyTries } from "./use-lazy";

/** Why a map isn't there: this browser can't draw one (no WebGL), its code didn't load, or that was asked for again. */
export type NoMapWhy = "cannot" | "failed" | "loading";

const always = () => true;
const never = () => false;

/** A map's code, loaded lazily once `wanted`, and why there's no map if there isn't one. Pass `onCannot` to the map. */
export function useMapCode<P>(load: () => Promise<{ default: ComponentType<P> }>, wanted = true) {
  const { found, failures, again } = useLazyTries(load, wanted ? always : never);
  const [cannot, setCannot] = useState(false);
  const [asked, setAsked] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each failure answers what was asked
  useEffect(() => setAsked(false), [failures]);
  const Shown = found === "none" || cannot ? undefined : found;
  const why: NoMapWhy | undefined = cannot ? "cannot" : Shown || !failures ? undefined : asked ? "loading" : "failed";
  return {
    Shown, why, failures,
    again: () => {
      setAsked(true);
      again();
    },
    onCannot: () => setCannot(true),
  };
}
