import type { Position } from "./geo";

/** The trail a recording follows: what navigation needs, carried on the recording so it works offline. */
export type FollowTrail = { slug: string; name: string; lines: Position[][]; lengthM: number; routeType: "loop" | "one-way"; start: Position };
