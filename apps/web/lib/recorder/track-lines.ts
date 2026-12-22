import type { Position } from "@trailaroo/core/client";
import { type FollowTrail, repairer } from "@trailaroo/core/navigation";
import { type Gap, type Point, pieces, type Span } from "@trailaroo/core/recording";

/**
 * The recorded track as lines, cut wherever a manual pause or a gap lies between two points, so the map never draws a
 * solid line across time that wasn't recorded (the same cuts trackStats makes for distance).
 */
export const trackLines = (points: Point[], breaks: Span[]): Position[][] =>
  pieces(points, breaks)
    .filter((piece) => piece.length > 1)
    .map((piece) => piece.map((p): Position => [p.lon, p.lat]));

/** One repairer for each trail: it keeps the trail's network, which takes a few milliseconds to build. */
const repairers = new WeakMap<FollowTrail, ReturnType<typeof repairer>>();
export function repairAlong(trail: FollowTrail): ReturnType<typeof repairer> {
  const made = repairers.get(trail) ?? repairer(trail);
  repairers.set(trail, made);
  return made;
}

/** Each closed gap as a line to draw dashed: along the trail where it was filled that way, else straight between its ends. */
export const gapLines = (gaps: Gap[], trail?: FollowTrail): Position[][] =>
  gaps
    .filter((g) => g.fromAt[0] !== g.toAt[0] || g.fromAt[1] !== g.toAt[1])
    .map((g) => (g.repair === "trail" && trail && repairAlong(trail)(g)?.line) || [g.fromAt, g.toAt]);
