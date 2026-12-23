import { type FollowTrail, followTrailOf } from "@trailaroo/core/navigation";
import { keptTrail, trailSchema } from "./kept-trails";

const LOAD_TIMEOUT_MS = 10_000;

/**
 * The trail to follow: one "Start this trail" left on this phone (so it works without signal), else from our
 * own API. Undefined when it can't be loaded or isn't there.
 */
export async function loadFollowTrail(slug: string): Promise<FollowTrail | undefined> {
  const kept = keptTrail(slug);
  if (kept) return followTrailOf(kept);
  try {
    const res = await fetch(`/v1/trails/${encodeURIComponent(slug)}`, { signal: AbortSignal.timeout(LOAD_TIMEOUT_MS) });
    const parsed = trailSchema.safeParse(res.ok ? await res.json() : undefined);
    return parsed.success ? followTrailOf(parsed.data) : undefined;
  } catch {
    return undefined; // no signal, or no answer in time
  }
}
