import { useEffect, useRef } from "react";
import { mayAutoDownload } from "@/lib/downloads/index-store";
import { isWanted, lookAfter } from "../downloads/look-after";
import { useStart } from "../downloads/use-held";

/**
 * Downloads the trail picked to follow (`picked`), and the one a recording under way follows (`recorded`), or looks after
 * the download that's here. Once for each trail, however often the screen is drawn again: the hike never waits for it.
 */
export function useTrailDownload(picked: string | undefined, recorded: string | undefined): ReturnType<typeof useStart> {
  const starter = useStart(picked ?? "");
  const { start } = starter;
  const seen = useRef(new Set<string>());
  useEffect(() => {
    for (const slug of [picked, recorded]) {
      if (!slug || seen.current.has(slug)) continue;
      seen.current.add(slug);
      const add = async () => (await import("@/lib/downloads/downloader")).downloads.add(slug);
      if (!isWanted(slug) || !mayAutoDownload("start")) void lookAfter(slug);
      else if (slug === picked) void start("waiting", add);
      else add().catch((error) => console.error("downloads", error)); // nothing on this screen shows it
    }
  }, [picked, recorded, start]);
  return starter;
}
