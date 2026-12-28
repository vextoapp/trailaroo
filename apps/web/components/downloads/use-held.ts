import { useCallback, useRef, useState, useSyncExternalStore } from "react";
import { type DownloadState, type Entry, entries, subscribe, useDownload } from "@/lib/downloads/index-store";

/** This trail's download, also when it's still under the address the trail had before it was renamed. */
export const heldFor = (slug: string): Entry | undefined => entries().find((e) => `-${slug}`.endsWith(`-${e.osmId}`));

export function useHeld(slug: string): ReturnType<typeof useDownload> {
  return useDownload(useSyncExternalStore(subscribe, () => heldFor(slug)?.slug ?? slug));
}

const sign = (entry: Entry | undefined) => `${entry?.state} ${entry?.stopped}`;

/** Starts what a tap or a save asks of a trail's download, and knows how that went until the quick list does. */
export function useStart(slug: string) {
  const now = sign(useHeld(slug));
  /** Asked for, and the list doesn't show it yet: what to show until then, and what the list said. */
  const [asked, setAsked] = useState<{ as: DownloadState; was: string }>();
  /** What was asked for couldn't even be written down, so the list knows nothing about it: what the list said then. */
  const [lost, setLost] = useState<string>();
  const begun = useRef(false);
  if (asked && asked.was !== now) setAsked(undefined);
  if (lost !== undefined && lost !== now) setLost(undefined);

  const start = useCallback(async (as: DownloadState, work: () => Promise<unknown>): Promise<void> => {
    const was = sign(heldFor(slug));
    begun.current = true;
    setLost(undefined);
    setAsked({ as, was });
    try {
      await work();
    } catch (error) {
      console.error("downloads", error);
      setLost(was);
    }
    setAsked(undefined);
  }, [slug]);
  /** `begun`: something was asked for that the box may not have been there to read out. The box clears it. */
  return { asked: asked?.as, lost: lost !== undefined, begun, start };
}

const onSignal = (notify: () => void) => {
  window.addEventListener("online", notify);
  window.addEventListener("offline", notify);
  return () => {
    window.removeEventListener("online", notify);
    window.removeEventListener("offline", notify);
  };
};
/** Whether the phone has signal. Only for components that load in the browser. */
export const useOnline = (): boolean => useSyncExternalStore(onSignal, () => navigator.onLine);
