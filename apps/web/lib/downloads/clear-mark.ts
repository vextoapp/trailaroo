// "Clear every download": left on the phone when its account is deleted, until that has been done (downloader.ts,
// `clearMarked`). It holds when the deletion was known, so a trail downloaded since is never cleared by it.
import { CLEAR_KEY } from "./index-store";

export function clearMark(): number | undefined {
  try {
    return Number(localStorage.getItem(CLEAR_KEY)) || undefined;
  } catch {
    return undefined; // storage blocked
  }
}

export function setClearMark(at: number): void {
  try {
    localStorage.setItem(CLEAR_KEY, String(at));
  } catch {
    /* storage blocked or full: only what's tried at once can clear them */
  }
}

/** Takes the mark for `at` away, and leaves a later one. */
export function dropClearMark(at: number): void {
  try {
    if (clearMark() === at) localStorage.removeItem(CLEAR_KEY);
  } catch {
    /* storage blocked */
  }
}
