import { type ComponentType, useCallback, useEffect, useRef, useState } from "react";

const always = () => true;
/** How long after each failure it's tried again by itself. After the last, only when something changes. */
const WAITS_MS = [10_000, 30_000, 60_000, 120_000];

type Load<P> = () => Promise<{ default: ComponentType<P> }>;

/**
 * A component loaded after the page has hydrated, if `wanted()` says so then. Undefined until it's here; "none" if it
 * isn't wanted. One that can't load is tried again when signal comes back or the page comes back to the front, and a few
 * times by itself while the page is in front: weak signal can fail without the phone ever saying it's offline. The
 * bundler asks for a failed file afresh (unlike the browser's own `import()`). Pass functions from outside the component.
 */
export const useLazy = <P>(load: Load<P>, wanted?: () => boolean) => useLazyTries(load, wanted).found;

/** The same, for a place that says when it has failed: how many times, and a way to try again now. */
export function useLazyTries<P>(load: Load<P>, wanted: () => boolean = always): { found: ComponentType<P> | "none" | undefined; failures: number; again: () => void } {
  const [found, setFound] = useState<ComponentType<P> | "none">();
  const [failures, setFailures] = useState(0);
  const now = useRef<() => void>(undefined);
  useEffect(() => {
    if (!wanted()) return setFound("none");
    const done = new AbortController();
    const { signal } = done;
    let asking = false;
    let tries = 0;
    let timer: ReturnType<typeof setTimeout>;
    const inFront = () => document.visibilityState === "visible";
    const get = () => {
      if (asking || signal.aborted) return;
      asking = true;
      clearTimeout(timer);
      load().then(
        (mod) => {
          if (!signal.aborted) setFound(() => mod.default);
          done.abort();
        },
        (error) => {
          console.error("load", error);
          asking = false;
          if (signal.aborted) return;
          setFailures((n) => n + 1);
          const wait = WAITS_MS[tries++];
          if (wait) timer = setTimeout(() => inFront() && get(), wait);
        },
      );
    };
    const afresh = () => {
      tries = 0;
      get();
    };
    now.current = afresh;
    window.addEventListener("online", afresh, { signal });
    document.addEventListener("visibilitychange", () => inFront() && afresh(), { signal });
    get();
    return () => {
      clearTimeout(timer);
      done.abort();
    };
  }, [load, wanted]);
  return { found, failures, again: useCallback(() => now.current?.(), []) };
}
