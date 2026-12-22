import { FOLLOW_TRAIL_KEY } from "@trailaroo/core/client";
import { type FollowTrail, followTrailOf } from "@trailaroo/core/navigation";
import * as z from "zod/mini";
import { coord, readStored } from "../device-store";

const position = z.tuple([coord(180), coord(90)]);
/** The parts of a trail (as the API serves it) that following needs. */
const trailSchema = z.object({
  slug: z.string(),
  name: z.string(),
  lines: z.array(z.array(position)).check(z.minLength(1)),
  lengthM: z.number().check(z.positive()),
  start: position,
  stats: z.optional(z.object({ routeType: z.enum(["loop", "one-way"]) })),
});

const LOAD_TIMEOUT_MS = 10_000;

/**
 * The trail to follow: the one "Start this trail" just left on this phone (so it works without signal), else from our
 * own API. Undefined when it can't be loaded or isn't there.
 */
export async function loadFollowTrail(slug: string): Promise<FollowTrail | undefined> {
  const kept = readStored(FOLLOW_TRAIL_KEY, trailSchema);
  if (kept?.slug === slug) return followTrailOf(kept);
  try {
    const res = await fetch(`/v1/trails/${encodeURIComponent(slug)}`, { signal: AbortSignal.timeout(LOAD_TIMEOUT_MS) });
    const parsed = trailSchema.safeParse(res.ok ? await res.json() : undefined);
    return parsed.success ? followTrailOf(parsed.data) : undefined;
  } catch {
    return undefined; // no signal, or no answer in time
  }
}
