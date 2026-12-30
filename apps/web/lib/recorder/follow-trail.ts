import { type FollowTrail, followTrailOf } from "@trailaroo/core/navigation";
import { openDownloads, osmIdOf, readDownload } from "../downloads/db";
import { type KeptTrail, keptTrail, trailSchema } from "./kept-trails";

const LOAD_TIMEOUT_MS = 10_000;
/** How long the phone's database is waited for alone, and again once the network has failed. */
const PHONE_MS = 1000;
const PHONE_LAST_MS = 4000;

/** The trail as its download has it, also from before it was renamed. */
async function downloadedTrail(slug: string): Promise<KeptTrail | undefined> {
  try {
    const db = openDownloads();
    try {
      const trail = (await readDownload(db, osmIdOf(slug)))?.active?.trail;
      return trail && { ...trail, slug };
    } finally {
      db.close();
    }
  } catch {
    return undefined; // no such trail, or the phone's storage is blocked
  }
}

async function servedTrail(slug: string): Promise<KeptTrail | undefined> {
  try {
    const res = await fetch(`/v1/trails/${encodeURIComponent(slug)}`, { signal: AbortSignal.timeout(LOAD_TIMEOUT_MS) });
    return trailSchema.safeParse(res.ok ? await res.json() : undefined).data;
  } catch {
    return undefined; // no signal, or no answer in time
  }
}

/** What `work` gives, or undefined if that takes longer than `ms`. */
const within = <T>(ms: number, work: Promise<T>) => Promise.race([work, new Promise<undefined>((done) => setTimeout(done, ms))]);

/**
 * The trail to follow: one "Start this trail" left on this phone, else its download (so either works without signal),
 * else from our own API. Undefined when it can't be loaded or isn't there.
 */
export async function loadFollowTrail(slug: string): Promise<FollowTrail | undefined> {
  const kept = keptTrail(slug);
  if (kept) return followTrailOf(kept);
  const downloaded = downloadedTrail(slug);
  const trail = (await within(PHONE_MS, downloaded)) ?? (await servedTrail(slug)) ?? (await within(PHONE_LAST_MS, downloaded));
  return trail && followTrailOf(trail);
}
