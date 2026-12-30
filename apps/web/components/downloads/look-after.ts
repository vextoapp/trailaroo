// What the screens do about a trail's download as they open. Apart from use-held.ts, which is in Explore's first-load JS.
import { heldFor } from "./use-held";

/** Whether saving or starting the trail has something to download: not when it's here, on its way or no longer listed. */
export function isWanted(slug: string): boolean {
  const held = heldFor(slug);
  return !held || (!held.unlisted && (held.state === "failed" || held.state === "no-room"));
}

/** For a trail with a download, or for every download: looks whether it's all still there, then carries on with what isn't finished. */
export async function lookAfter(slug?: string): Promise<void> {
  const held = slug === undefined ? undefined : heldFor(slug);
  if (slug !== undefined && !held) return;
  try {
    const { check, settleMissing } = await import("@/lib/downloads/upkeep");
    const { downloads } = await import("@/lib/downloads/downloader");
    await check(held?.osmId);
    for (const missing of await downloads.resume()) await settleMissing(missing);
  } catch (error) {
    console.error("downloads", error);
  }
}
