// Runs from the root layout (components/recording-keeper.tsx) while a recording is open, on any page: brings the
// recorder back after a reload, keeps the screen on, lets the off-route alert make a sound, and clears the header's flag when nothing is recording.
// Loaded lazily, so Dexie and the recorder stay out of every page's first load when nobody is recording.
import { unlockOnTap } from "./alert-sound";
import { recorder } from "./recorder";
import { setRecordingFlag } from "./recording-flag";
import { keepAwake } from "./wake-lock";

/** Returns the function that stops it. */
export function keepRecording(): () => void {
  let stopped = false;
  let settled = false;
  let lock: ReturnType<typeof keepAwake> | undefined;
  let off = () => {};
  let noTap: (() => void) | undefined;
  const r = recorder();
  const settle = () => {
    if (stopped || settled) return;
    settled = true;
    off = r.subscribe((s) => {
      const open = s.recording !== undefined && s.recording.state !== "finished";
      if (!open) setRecordingFlag(false); // a stale flag: the dot goes
      if (open && !s.elsewhere) lock ??= keepAwake();
      else {
        lock?.release();
        lock = undefined;
      }
      if (open && !s.elsewhere && s.recording?.trail && s.recording.offRouteOn) noTap ??= unlockOnTap();
      else {
        noTap?.();
        noTap = undefined;
      }
    });
  };
  // Only after resume() has looked for the open recording: before that the recorder says "none". If it can't look
  // (storage busy), the flag stays as it is. Every time the page is visible it looks again: the tab that was
  // recording may have closed since, and this one takes over (resume() is a no-op while this tab is recording).
  const look = () => r.resume().then(settle, (e) => console.error("recording: couldn't open the recorder yet", e));
  const onVisible = () => !document.hidden && void look();
  document.addEventListener("visibilitychange", onVisible);
  void look();
  return () => {
    stopped = true;
    document.removeEventListener("visibilitychange", onVisible);
    off();
    noTap?.();
    lock?.release();
  };
}
