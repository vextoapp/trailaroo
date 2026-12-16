// Keeps the screen on while recording, so the browser keeps handing over GPS fixes (the Screen Wake Lock API).
// The browser drops the lock whenever the page is hidden, so it asks again when the page is visible.

/** Whether this browser has a Screen Wake Lock. */
export const wakeLockSupported = (): boolean => typeof navigator !== "undefined" && "wakeLock" in navigator;

export function keepAwake(): { supported: boolean; release(): void } {
  if (!wakeLockSupported()) return { supported: false, release: () => {} };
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
      s.addEventListener("release", () => {
        if (sentinel === s) sentinel = undefined;
      });
    } catch {
      // Refused (power saving, hidden page): the next time the page is visible it asks again.
    } finally {
      asking = false;
    }
  };
  const onVisible = () => void ask();
  document.addEventListener("visibilitychange", onVisible);
  void ask();
  return {
    supported: true,
    release() {
      wanted = false;
      document.removeEventListener("visibilitychange", onVisible);
      void sentinel?.release();
      sentinel = undefined;
    },
  };
}
