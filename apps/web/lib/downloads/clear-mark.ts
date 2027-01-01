// "Clear every download": left on the phone when its account is deleted, until that has been done (downloader.ts,
// `clearMarked`). It holds when the deletion was known, so a trail downloaded since is never cleared by it.
import { CLEAR_KEY } from "./index-store";

/** A mark the phone wouldn't keep: this tab goes by it for as long as it's open. */
let unkept: number | undefined;

/** What was there before that: word of it may still be on its way from the tab that left it. */
let replaced: string | null = null;

/**
 * Another tab's later mark takes over, whatever it's dated: clearing for that one covers both, and what comes after it
 * is the next person's.
 */
const onOther = ({ key, newValue }: StorageEvent) => {
  if (key === CLEAR_KEY && newValue && newValue !== replaced) unkept = undefined;
};

/** The latest one. */
export function clearMark(): number | undefined {
  try {
    return Number(localStorage.getItem(CLEAR_KEY)) || unkept;
  } catch {
    return unkept; // storage blocked
  }
}

/** An older mark never stays in its place: what came after that one would be kept. Clearing for this one covers both. */
export function setClearMark(at: number): void {
  unkept = at;
  try {
    replaced = localStorage.getItem(CLEAR_KEY);
    localStorage.removeItem(CLEAR_KEY); // makes room, too
    localStorage.setItem(CLEAR_KEY, String(at));
    unkept = undefined;
  } catch {
    window.addEventListener("storage", onOther); // storage blocked or full: only this tab can clear them
  }
}

/** Takes the mark for `at` away, and leaves a later one. */
export function dropClearMark(at: number): void {
  if (clearMark() !== at) return;
  unkept = undefined;
  try {
    localStorage.removeItem(CLEAR_KEY);
  } catch {
    /* storage blocked */
  }
}
