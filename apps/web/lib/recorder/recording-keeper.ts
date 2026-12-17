// Runs from the root layout while a recording is open (components/recording-keeper.tsx, mounted in the root layout), on any page: brings the
// recorder back after a reload, keeps the screen on, and clears the header's flag when nothing is recording.
// Loaded lazily, so Dexie and the recorder stay out of every page's first load when nobody is recording.
import { recorder } from "./recorder";
import { setRecordingFlag } from "./recording-flag";
import { keepAwake } from "./wake-lock";

/** Returns the function that stops it. */
export function keepRecording(): () => void {
  let stopped = false;
  let settled = false;
  let lock: ReturnType<typeof keepAwake> | undefined;
  let off = () => {};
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
    });
  };
  // Only after resume() has looked for the open recording: before that the recorder says "none". If it can't look
  // (storage busy), the flag stays as it is and the next time the page is visible it looks again.
  const look = () => r.resume().then(settle, (e) => console.error("recording: couldn't open the recorder yet", e));
  const onVisible = () => !document.hidden && !settled && void look();
  document.addEventListener("visibilitychange", onVisible);
  void look();
  return () => {
    stopped = true;
    document.removeEventListener("visibilitychange", onVisible);
    off();
    lock?.release();
  };
}
