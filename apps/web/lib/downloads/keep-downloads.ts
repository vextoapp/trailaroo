// When the app looks after its downloads (components/downloads/keeper.tsx). Tiny on purpose: it's in first-load JS, and
// the code that does the work loads only when there's something to look after.
import { canDownload, hasDownloads } from "./index-store";

const HOUR_MS = 60 * 60 * 1000;

/**
 * Looks after the phone's downloads (upkeep.ts, `keepUp`) once the page has loaded and is idle, whenever signal comes
 * back, and when the app comes back to the front, then at most once an hour. Returns the function that stops it.
 */
export function keepDownloads(load: () => Promise<{ keepUp: () => Promise<void> }> = () => import("./upkeep")): () => void {
  let last = 0;
  let running = false;
  let again = false;
  const stopped = new AbortController();
  const { signal } = stopped;

  async function look(): Promise<void> {
    if (running) {
      again = true; // what's running may have found no signal
      return;
    }
    if (!hasDownloads() || !canDownload()) return;
    running = true;
    try {
      const { keepUp } = await load();
      do {
        again = false;
        last = Date.now();
        await keepUp();
      } while (again && !signal.aborted);
    } catch (error) {
      console.error("downloads", error);
    } finally {
      running = false;
    }
  }
  const onVisible = () => {
    if (document.visibilityState === "visible" && !running && Math.abs(Date.now() - last) >= HOUR_MS) void look();
  };
  const start = () => {
    const idle = window.requestIdleCallback ?? ((cb: () => void) => setTimeout(cb, 200));
    idle(() => {
      if (signal.aborted) return;
      window.addEventListener("online", look, { signal });
      document.addEventListener("visibilitychange", onVisible, { signal });
      void look();
    });
  };
  if (document.readyState === "complete") start();
  else window.addEventListener("load", start, { once: true, signal });
  return () => stopped.abort();
}
