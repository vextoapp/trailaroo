// The trails "Start this trail" leaves on the phone for the record screen, so they open without signal. Small, with no
// recorder code: it's in the trail page's first-load JS.
import { FOLLOW_TRAIL_KEY } from "@trailaroo/core/client";
import * as z from "zod/mini";
import { coord, readStored, writeStored } from "../device-store";

const position = z.tuple([coord(180), coord(90)]);
/** The parts of a trail (as the API serves it) that following needs. */
export const trailSchema = z.object({
  slug: z.string(),
  name: z.string(),
  lines: z.array(z.array(position)).check(z.minLength(1)),
  lengthM: z.number().check(z.positive()),
  start: position,
  stats: z.optional(z.object({ routeType: z.enum(["loop", "one-way"]) })),
});
export type KeptTrail = z.infer<typeof trailSchema>;

/** More than one, so picking a trail in another tab doesn't lose the one a record screen is about to open. */
const MAX = 3;

/** Newest first. Each is checked on its own, so one bad entry doesn't lose the others. */
const kept = (): KeptTrail[] =>
  (readStored(FOLLOW_TRAIL_KEY, z.array(z.unknown())) ?? []).flatMap((t) => {
    const parsed = trailSchema.safeParse(t);
    return parsed.success ? [parsed.data] : [];
  });

export const keptTrail = (slug: string): KeptTrail | undefined => kept().find((t) => t.slug === slug);

/** Keeps `trail` with the ones before it, or with fewer of them when the phone has no room. */
export function keepTrail(trail: KeptTrail): void {
  const list = [trail, ...kept().filter((t) => t.slug !== trail.slug)].slice(0, MAX);
  while (list.length > 0 && !writeStored(FOLLOW_TRAIL_KEY, list)) list.pop();
}
