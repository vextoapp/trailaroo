import { type ComponentType, useEffect, useState } from "react";

const always = () => true;

/**
 * A component loaded after the page has hydrated, if `wanted()` says so then. Undefined until it's here; "none" if it
 * isn't wanted. One that can't load is tried again each time signal comes back: the bundler asks for a failed file afresh
 * (unlike the browser's own `import()`). Pass functions from outside the component.
 */
export function useLazy<P>(load: () => Promise<{ default: ComponentType<P> }>, wanted: () => boolean = always): ComponentType<P> | "none" | undefined {
  const [found, setFound] = useState<ComponentType<P> | "none">();
  useEffect(() => {
    if (!wanted()) return setFound("none");
    const done = new AbortController();
    const get = () =>
      load().then(
        (mod) => {
          if (!done.signal.aborted) setFound(() => mod.default);
          done.abort();
        },
        (error) => console.error("load", error),
      );
    window.addEventListener("online", get, { signal: done.signal });
    void get();
    return () => done.abort();
  }, [load, wanted]);
  return found;
}
