// A small list of the downloads and their states, so cards and buttons can show them without loading the phone's
// database. The database is the truth and this is rewritten from it (downloader.ts): never decide from this list that
// something is stored. Tiny on purpose: it's in first-load JS.
import { useCallback, useSyncExternalStore } from "react";
import { isIosBrowser } from "../install";
import type { Stop } from "./db";

const STATES = ["waiting", "downloading", "updating", "paused", "failed", "no-room", "ready", "newer-map", "broken"] as const;
/** `updating`: the copy on the phone works and one with a newer map is being fetched. New details alone are fetched without saying so. */
export type DownloadState = (typeof STATES)[number];
/** `stopped`: a copy is on the phone (`state` says whether it works), and fetching a newer one stopped early for this reason. */
export type Entry = { osmId: number; slug: string; state: DownloadState; stopped?: Stop; unlisted?: boolean; bytes?: number };
type Progress = { osmId: number; percent: number };

const KEY = "ta-downloads";
const AUTO_KEY = "ta-downloads-auto";
const LEFT_KEY = "ta-downloads-left";
/** clear-mark.ts */
export const CLEAR_KEY = "ta-downloads-clear";
const EVENT = "trailaroo:downloads";

const raw = (): string | null => {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null; // storage blocked
  }
};

const isEntry = (e: unknown): e is Entry => {
  const { osmId, slug, state } = (e ?? {}) as Partial<Entry>;
  return typeof osmId === "number" && typeof slug === "string" && STATES.some((s) => s === state);
};

/** What's kept, checked by hand: zod stays out of first-load JS. */
function read(text = raw()): { all: Entry[]; progress?: Progress } {
  try {
    const { all, progress } = (JSON.parse(text ?? "null") ?? {}) as { all?: unknown; progress?: Partial<Progress> };
    const known = typeof progress?.osmId === "number" && typeof progress.percent === "number";
    return { all: Array.isArray(all) ? all.filter(isEntry) : [], progress: known ? (progress as Progress) : undefined };
  } catch {
    return { all: [] };
  }
}

export const entries = (): Entry[] => read().all;
/** This trail's download, also when it's still under the address the trail had before it was renamed. */
export const heldFor = (slug: string): Entry | undefined => entries().find((e) => `-${slug}`.endsWith(`-${e.osmId}`));
export const isRunning = (e: Entry): boolean => e.state === "downloading" || e.state === "updating";

/** Whether a whole copy is on the phone, also while a newer one is being fetched. */
export const worksOffline = (e: Entry | undefined): boolean => e?.state === "ready" || e?.state === "newer-map" || e?.state === "updating";

/** Kept while a removal is clearing the phone, so one that's cut off is finished later even if the list is empty. */
export function setLeftovers(some: boolean): void {
  try {
    if (some) localStorage.setItem(LEFT_KEY, "1");
    else localStorage.removeItem(LEFT_KEY);
  } catch {
    /* storage blocked or full: they're cleared the next time anything is downloaded */
  }
}

/** Whether there's anything to look after: a download, what a removal left, or everything to clear. */
export function hasDownloads(): boolean {
  try {
    return entries().length > 0 || (localStorage.getItem(LEFT_KEY) ?? localStorage.getItem(CLEAR_KEY)) !== null;
  } catch {
    return false;
  }
}

/** Replaces the list. Without `progress`, a download that's still running keeps the percentage it had. */
export function publish(all: Entry[], progress?: Progress): void {
  const had = read().progress;
  const now = progress ?? (all.some((e) => e.osmId === had?.osmId && isRunning(e)) ? had : undefined);
  try {
    localStorage.setItem(KEY, JSON.stringify({ all, progress: now }));
  } catch {
    /* storage blocked or full: the marks are out of date until the next change */
  }
  window.dispatchEvent(new Event(EVENT));
}

/** Calls `notify` when the list changes in this tab or another. Returns the function that stops listening. */
export function subscribe(notify: () => void): () => void {
  const onStorage = (e: StorageEvent) => e.key === KEY && notify();
  window.addEventListener(EVENT, notify);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(EVENT, notify);
    window.removeEventListener("storage", onStorage);
  };
}

export function downloadOf(slug: string, text = raw()): (Entry & { percent?: number }) | undefined {
  const { all, progress } = read(text);
  const entry = all.find((e) => e.slug === slug);
  return entry && progress?.osmId === entry.osmId ? { ...entry, percent: progress.percent } : entry;
}

/** The trail's download, or undefined when there's none (and on the server, until the page has hydrated). */
export function useDownload(slug: string): (Entry & { percent?: number }) | undefined {
  return downloadOf(slug, useSyncExternalStore(subscribe, raw, () => null));
}

/** "Download trails when I save or start them": on unless turned off on this phone. */
export function autoOn(): boolean {
  try {
    return localStorage.getItem(AUTO_KEY) !== "off";
  } catch {
    return true;
  }
}

export function setAutoOn(on: boolean): void {
  try {
    localStorage.setItem(AUTO_KEY, on ? "on" : "off");
  } catch {
    /* storage blocked: nothing downloads there anyway */
  }
}

/** Whether this browser can keep a trail at all: a private window or blocked storage can't. */
export function canDownload(): boolean {
  try {
    if (typeof window === "undefined" || !navigator.serviceWorker || !navigator.locks || !globalThis.indexedDB || !globalThis.caches) return false;
    localStorage.setItem(`${KEY}-test`, "1");
    localStorage.removeItem(`${KEY}-test`);
    return true;
  } catch {
    return false;
  }
}

/** For `useLazy`: whether there's anything to say about this trail's download. When small storage is full, only one that's here has. */
export const useCanShow = (slug: string) => useCallback(() => canDownload() || heldFor(slug) !== undefined, [slug]);

/** Data Saver, which TypeScript doesn't know: only some browsers have it. */
type WithConnection = Navigator & { connection?: { saveData?: boolean } };
export const savesData = (): boolean => (navigator as WithConnection).connection?.saveData === true;

/** Whether saving or starting a trail may download it without being asked. In an iPhone browser saving doesn't: the copy would be missing from the installed app. */
export function mayAutoDownload(why: "save" | "start"): boolean {
  return canDownload() && autoOn() && !savesData() && !(why === "save" && isIosBrowser());
}
