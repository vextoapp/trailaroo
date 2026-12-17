// Runs from the app layout while a recording is open (components/recording-keeper.tsx), on any page: brings the
// recorder back after a reload, keeps the screen on, and clears the header's flag when nothing is recording.
// Loaded lazily, so Dexie and the recorder stay out of every page's first load when nobody is recording.
import { recorder } from "./recorder";
import { setRecordingFlag } from "./recording-flag";
import { keepAwake } from "./wake-lock";

/** Returns the function that stops it. */
export function keepRecording(): () => void {
  let stopped = false;
  let lock: ReturnType<typeof keepAwake> | undefined;
  let off = () => {};
  const r = recorder();
  const settle = () => {
    if (stopped) return;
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
  // Only after resume() has looked for the open recording: before that the recorder says "none".
  r.resume().then(settle, settle);
  return () => {
    stopped = true;
    off();
    lock?.release();
  };
}
