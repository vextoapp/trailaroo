import type { Position } from "@trailaroo/core/client";
import { type Gap, type Point, pieces, type Span } from "@trailaroo/core/recording";

/**
 * The recorded track as lines, cut wherever a manual pause or a gap lies between two points, so the map never draws a
 * solid line across time that wasn't recorded (the same cuts trackStats makes for distance).
 */
export const trackLines = (points: Point[], breaks: Span[]): Position[][] =>
  pieces(points, breaks)
    .filter((piece) => piece.length > 1)
    .map((piece) => piece.map((p): Position => [p.lon, p.lat]));

/** Each closed gap as a straight line between its ends, to draw dashed. */
export const gapLines = (gaps: Gap[]): Position[][] => gaps.filter((g) => g.fromAt[0] !== g.toAt[0] || g.fromAt[1] !== g.toAt[1]).map((g) => [g.fromAt, g.toAt]);
