import { type ComponentType, useEffect, useState } from "react";

/**
 * A component loaded after the page has hydrated, if `wanted()` says so then. Undefined until it's here; "none" if it
 * isn't wanted or can't load. Pass functions from outside the component.
 */
export function useLazy<P>(load: () => Promise<{ default: ComponentType<P> }>, wanted: () => boolean): ComponentType<P> | "none" | undefined {
  const [found, setFound] = useState<ComponentType<P> | "none">();
  useEffect(() => {
    if (!wanted()) return setFound("none");
    let live = true;
    load().then(
      (mod) => live && setFound(() => mod.default),
      () => live && setFound("none"),
    );
    return () => {
      live = false;
    };
  }, [load, wanted]);
  return found;
}
