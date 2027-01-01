// A one-bit signal that a recording is open on this phone, so the header can show its "Recording" dot on every
// page without loading Dexie or the recorder. The record screen sets it; other tabs hear it through the storage event.
import { useSyncExternalStore } from "react";

const KEY = "trailaroo.recording";
const EVENT = "trailaroo:recording";

/** A recording open in this tab that storage couldn't be told of. */
let here = false;

/** Returns false if storage blocked the write (the keeper then never mounts, so the record screen holds the screen lock itself). */
export function setRecordingFlag(on: boolean): boolean {
  let written = true;
  try {
    if (on) localStorage.setItem(KEY, "1");
    else localStorage.removeItem(KEY);
  } catch {
    /* storage blocked: the dot just doesn't show */
    written = false;
  }
  here = on && !written;
  window.dispatchEvent(new Event(EVENT));
  return written;
}

export const recordingFlag = (): boolean => {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
};
/** The same, and true for one in this tab even when storage is blocked. */
export const isRecording = (): boolean => here || recordingFlag();
const subscribe = (notify: () => void) => {
  const onStorage = (e: StorageEvent) => e.key === KEY && notify();
  window.addEventListener(EVENT, notify);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(EVENT, notify);
    window.removeEventListener("storage", onStorage);
  };
};

/** Whether a recording is open on this phone (false on the server and until the page has hydrated). */
export const useRecordingFlag = (): boolean => useSyncExternalStore(subscribe, recordingFlag, () => false);
