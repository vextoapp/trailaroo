// Keeps the screen on while recording, so the browser keeps handing over GPS fixes (the Screen Wake Lock API).
// The browser drops the lock whenever the page is hidden, so it asks again when the page is visible. Whether a lock
// is actually held is tracked, because a request can be refused (power saving): the screen then says "may lock".

/** Whether this browser has a Screen Wake Lock. */
export const wakeLockSupported = (): boolean => typeof navigator !== "undefined" && "wakeLock" in navigator;

const subs = new Set<() => void>();
const retries = new Set<() => void>();
let heldNow = false;
const holders = new Set<symbol>();
const setHeld = (id: symbol, on: boolean) => {
  if (on) holders.add(id);
  else holders.delete(id);
  const next = holders.size > 0;
  if (next === heldNow) return;
  heldNow = next;
  for (const s of subs) s();
};

/** Whether a screen lock is held right now (for useSyncExternalStore). */
export const awakeHeld = (): boolean => heldNow;
export function subscribeAwake(notify: () => void): () => void {
  subs.add(notify);
  return () => subs.delete(notify);
}
/** Asks again for every lock that isn't held (a tap on "Keep the screen on"). */
export const retryAwake = (): void => {
  for (const r of retries) r();
};

export function keepAwake(): { supported: boolean; release(): void } {
  if (!wakeLockSupported()) return { supported: false, release: () => {} };
  const id = Symbol("wake-lock");
  let sentinel: WakeLockSentinel | undefined;
  let asking = false;
  let wanted = true;
  const ask = async () => {
    if (asking || sentinel || !wanted || document.hidden) return;
    asking = true;
    try {
      const s = await navigator.wakeLock.request("screen");
      if (!wanted) return void s.release();
      sentinel = s;
      setHeld(id, true);
      s.addEventListener("release", () => {
        if (sentinel !== s) return;
        sentinel = undefined;
        setHeld(id, false);
      });
    } catch {
      // Refused (power saving, hidden page): not held; asks again when the page is visible or on a tap.
      setHeld(id, false);
    } finally {
      asking = false;
    }
  };
  const onVisible = () => void ask();
  const retry = () => void ask();
  document.addEventListener("visibilitychange", onVisible);
  retries.add(retry);
  void ask();
  return {
    supported: true,
    release() {
      wanted = false;
      document.removeEventListener("visibilitychange", onVisible);
      retries.delete(retry);
      void sentinel?.release();
      sentinel = undefined;
      setHeld(id, false);
    },
  };
}
