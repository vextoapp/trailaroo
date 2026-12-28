import { useSyncExternalStore } from "react";
import { type Entry, entries, subscribe, useDownload } from "@/lib/downloads/index-store";

/** This trail's download, also when it's still under the address the trail had before it was renamed. */
export const heldFor = (slug: string): Entry | undefined => entries().find((e) => `-${slug}`.endsWith(`-${e.osmId}`));

export function useHeld(slug: string): ReturnType<typeof useDownload> {
  return useDownload(useSyncExternalStore(subscribe, () => heldFor(slug)?.slug ?? slug));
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
