import type { Position } from "@trailaroo/core/client";
import type { Gap } from "@trailaroo/core/recording";

const key = (a: Position, b: Position) => `${a[0]},${a[1]}>${b[0]},${b[1]}`;

/**
 * The recorded track as lines, cut wherever a gap lies between two points, so the map never draws a solid line
 * across time that wasn't recorded. (A gap's ends are the stored positions on either side of it.)
 */
export function trackLines(points: Position[], gaps: Gap[]): Position[][] {
  const cuts = new Set(gaps.map((g) => key(g.fromAt, g.toAt)));
  const lines: Position[][] = [];
  let line: Position[] = [];
  points.forEach((p, i) => {
    line.push(p);
    const next = points[i + 1];
    if (next && cuts.has(key(p, next))) {
      lines.push(line);
      line = [];
    }
  });
  lines.push(line);
  return lines.filter((l) => l.length > 1);
}

/** Each closed gap as a straight line between its ends, to draw dashed. */
export const gapLines = (gaps: Gap[]): Position[][] => gaps.filter((g) => g.fromAt[0] !== g.toAt[0] || g.fromAt[1] !== g.toAt[1]).map((g) => [g.fromAt, g.toAt]);
