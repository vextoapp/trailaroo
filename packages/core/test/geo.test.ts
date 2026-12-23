import { describe, expect, it } from "vitest";
import { bbox, distanceM, gapsM, inMultiPolygon, inOneWalk, lineLengthM, multiLineLengthM, nearestOnLines, orderPieces, type Position, pointAlong, simplify, stitch } from "../src/geo";

describe("distanceM", () => {
  it("measures Mt Ainslie summit to Parliament House at about 5.1 km", () => {
    // Mt Ainslie lookout and Parliament House flagpole, both well-known points.
    const d = distanceM([149.1573, -35.2706], [149.1244, -35.3082]);
    expect(d).toBeGreaterThan(5050);
    expect(d).toBeLessThan(5250);
  });
  it("is zero for the same point", () => {
    expect(distanceM([149, -35], [149, -35])).toBe(0);
  });
  it("gives about 111.2 km for one degree of latitude", () => {
    expect(distanceM([149, -35], [149, -36])).toBeCloseTo(111_195, -2);
  });
});

describe("line lengths", () => {
  const line: Position[] = [[149, -35], [149, -35.001], [149, -35.002]];
  it("adds segment lengths", () => {
    expect(lineLengthM(line)).toBeCloseTo(222.4, 0);
  });
  it("adds lines in a multi-line", () => {
    expect(multiLineLengthM([line, line])).toBeCloseTo(444.8, 0);
  });
  it("is zero for a single point", () => {
    expect(lineLengthM([[149, -35]])).toBe(0);
  });
});

describe("bbox", () => {
  it("covers every point", () => {
    expect(bbox([[[149, -35], [149.2, -35.3]], [[148.9, -35.1]]])).toEqual([148.9, -35.3, 149.2, -35]);
  });
});

describe("simplify", () => {
  it("drops points that sit on a straight line", () => {
    const straight: Position[] = Array.from({ length: 11 }, (_, i) => [149 + i * 0.001, -35]);
    expect(simplify(straight, 1)).toEqual([straight[0], straight[10]]);
  });
  it("keeps a corner bigger than the tolerance", () => {
    const corner: Position[] = [[149, -35], [149.001, -35.001], [149.002, -35]];
    expect(simplify(corner, 5)).toHaveLength(3);
  });
  it("leaves two-point lines alone", () => {
    const two: Position[] = [[149, -35], [149.1, -35]];
    expect(simplify(two, 100)).toEqual(two);
  });
});

describe("stitch", () => {
  const a: Position = [0, 0], b: Position = [1, 0], c: Position = [2, 0], d: Position = [3, 0];
  it("joins segments end to end", () => {
    expect(stitch([[a, b], [b, c], [c, d]])).toEqual([[a, b, c, d]]);
  });
  it("flips reversed and out-of-order segments", () => {
    expect(stitch([[c, d], [b, a], [c, b]])).toEqual([[a, b, c, d]]);
  });
  it("keeps disconnected pieces separate", () => {
    expect(stitch([[a, b], [c, d]])).toEqual([[a, b], [c, d]]);
  });
  it("ignores empty or one-point segments", () => {
    expect(stitch([[a], [], [a, b]])).toEqual([[a, b]]);
  });
});

describe("inMultiPolygon", () => {
  const square: Position[] = [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]];
  const hole: Position[] = [[4, 4], [6, 4], [6, 6], [4, 6], [4, 4]];
  const shape = [[square, hole], [[[20, 20], [30, 20], [30, 30], [20, 30], [20, 20]]]] as Position[][][];
  it("finds a point inside the first polygon", () => expect(inMultiPolygon([2, 2], shape)).toBe(true));
  it("finds a point inside the second polygon", () => expect(inMultiPolygon([25, 25], shape)).toBe(true));
  it("excludes a point in a hole", () => expect(inMultiPolygon([5, 5], shape)).toBe(false));
  it("excludes a point outside every polygon", () => expect(inMultiPolygon([15, 15], shape)).toBe(false));
});

describe("pointAlong", () => {
  const line: Position[] = [[149, -35], [149, -35.01], [149, -35.02]];
  it("finds the start and end", () => {
    expect(pointAlong([line], 0)).toEqual([149, -35]);
    expect(pointAlong([line], 1)?.[1]).toBeCloseTo(-35.02, 6);
  });
  it("finds the halfway point", () => expect(pointAlong([line], 0.5)?.[1]).toBeCloseTo(-35.01, 6));
  it("carries on into the next piece of a multi-line", () => {
    const second: Position[] = [[149.1, -35], [149.1, -35.02]];
    expect(pointAlong([line, second], 0.75)?.[0]).toBeCloseTo(149.1, 6);
  });
});

describe("orderPieces", () => {
  // Three pieces of a walk heading east, stored out of order and with the middle one reversed.
  const p1: Position[] = [[149, -35], [149.01, -35]];
  const p2: Position[] = [[149.011, -35], [149.02, -35]];
  const p3: Position[] = [[149.021, -35], [149.03, -35]];
  const rev = (l: Position[]) => [...l].reverse();
  it("puts pieces in walking order and flips the ones stored backwards", () =>
    expect(orderPieces([p3, rev(p2), p1])).toEqual([p1, p2, p3]));
  it("starts from a loose end, not from the middle", () =>
    expect(orderPieces([p2, p3, p1])).toEqual([p1, p2, p3]));
  it("keeps the longest piece's mapped direction", () => {
    const long: Position[] = [[149.021, -35], [149.025, -35], [149.03, -35]];
    expect(orderPieces([rev(long), p1, p2])).toEqual([rev(long), rev(p2), rev(p1)]);
  });
  it("leaves a single piece alone", () => expect(orderPieces([p2])).toEqual([p2]));
});

describe("inOneWalk", () => {
  // A grid of points about 1 km apart; at(1.05, 0) is about 50 m east of at(1, 0).
  const at = (x: number, y: number): Position => [149 + x * 0.011, -35 + y * 0.009];
  const LINK_M = 100;
  const jumps = (lines: Position[][]) => lines.slice(1).map((l, i) => distanceM(lines[i]?.at(-1) as Position, l[0] as Position));
  /** Every stretch between two neighbouring points, whichever way it's walked. */
  const stretches = (lines: Position[][]) => lines.flatMap((l) => l.slice(1).map((p, i) => [String(l[i]), String(p)].sort().join(" "))).sort();

  it("joins a loop and the path to it, stored as a line that ends partway along another", () => {
    // From the car park at 0,0 to the junction at 1,0, on round the loop, and back to the junction.
    const pathAndHalf = [at(0, 0), at(1, 0), at(2, 0), at(2, 1)];
    const otherHalf = [at(2, 1), at(1, 1), at(1, 0)];
    const stored = [[at(1, 0), at(2, 0), at(2, 1), at(1, 1), at(1, 0)], [at(0, 0), at(1, 0)]];
    const walk = inOneWalk(stored, at(0, 0), LINK_M);
    expect(walk).toHaveLength(1);
    expect(walk?.[0]?.[0]).toEqual(at(0, 0));
    expect(walk?.[0]?.at(-1)).toEqual(at(1, 0));
    expect(stretches(walk ?? [])).toEqual(stretches([pathAndHalf, otherHalf]));
  });
  it("walks a side trip that leaves and rejoins as part of the route", () => {
    const main = [at(0, 0), at(1, 0), at(2, 0), at(3, 0)];
    const side = [at(1, 0), at(1, 1), at(1.05, 0)];
    const stored = [main.toSpliced(2, 0, at(1.05, 0)), side];
    const walk = inOneWalk(stored, at(0, 0), LINK_M) ?? [];
    expect(walk[0]?.[0]).toEqual(at(0, 0));
    expect(walk.at(-1)?.at(-1)).toEqual(at(3, 0));
    expect(stretches(walk)).toEqual(stretches(stored));
    expect(jumps(walk).every((m) => m <= LINK_M)).toBe(true);
  });
  it("walks out along a short dead end, then carries on from where it left the trail", () => {
    const stored = [[at(0, 0), at(1, 0), at(2, 0)], [at(1, 0), at(1, 0.05)]];
    expect(inOneWalk(stored, at(0, 0), LINK_M)).toEqual([[at(0, 0), at(1, 0), at(1, 0.05)], [at(1, 0), at(2, 0)]]);
  });
  it("starts at the end nearest the start pin", () => {
    const stored = [[at(0, 0), at(1, 0), at(2, 0)], [at(1, 0), at(1, 0.05)]];
    expect(inOneWalk(stored, at(1.8, 0), LINK_M)?.[0]?.[0]).toEqual(at(2, 0));
  });
  it("starts a loop at the far end of the path to it, even when the start pin is nearer the junction", () => {
    const stored = [[at(1, 0), at(2, 0), at(2, 1), at(1, 1), at(1, 0)], [at(0, 0), at(1, 0)]];
    expect(inOneWalk(stored, at(2, 0), LINK_M)?.[0]?.[0]).toEqual(at(0, 0));
  });
  it("starts at the start pin when the walk ends where it began", () => {
    // Two loops that touch at 0,0: a figure of eight.
    const stored = [[at(0, 0), at(1, 0), at(1, 1), at(0, 0)], [at(0, 0), at(-1, 0), at(-1, -1), at(0, 0)]];
    const walk = inOneWalk(stored, at(1, 0), LINK_M);
    expect(walk).toHaveLength(1);
    expect(walk?.[0]?.[0]).toEqual(at(1, 0));
    expect(walk?.[0]?.at(-1)).toEqual(at(1, 0));
    expect(stretches(walk ?? [])).toEqual(stretches(stored));
  });
  it("goes round a loop in its mapped direction, whichever way its pieces are stored", () => {
    const path = [at(0, 0), at(1, 0)];
    const loop = [at(2, 1), at(1, 1), at(1, 0), at(2, 0), at(2, 1)];
    const round = [at(0, 0), at(1, 0), at(2, 0), at(2, 1), at(1, 1), at(1, 0)];
    expect(inOneWalk([path, loop], at(0, 0.1), LINK_M)).toEqual([round]);
    expect(inOneWalk([loop, path], at(0, 0.1), LINK_M)).toEqual([round]);
  });
  it("gives nothing for a dead end too long to skip back from", () =>
    expect(inOneWalk([[at(0, 0), at(1, 0), at(2, 0)], [at(1, 0), at(1, 1)]], at(0, 0), LINK_M)).toBeNull());
  it("gives nothing for a real gap wider than the link", () =>
    expect(inOneWalk([[at(0, 0), at(1, 0)], [at(1.2, 0), at(2, 0)]], at(0, 0), LINK_M)).toBeNull());
  it("gives nothing for two loops that don't touch", () => {
    const loop = (x: number) => [at(x, 0), at(x + 1, 0), at(x + 1, 1), at(x, 0)];
    expect(inOneWalk([loop(0), loop(5)], at(0, 0), LINK_M)).toBeNull();
  });
});

describe("gapsM", () => {
  it("adds the shortest links needed to join every piece", () => {
    const gaps = gapsM([[[149, -35], [149.01, -35]], [[149.03, -35], [149.04, -35]], [[149.02, -35], [149.03, -35]]]);
    expect(gaps).toBeCloseTo(distanceM([149.01, -35], [149.02, -35]), 6);
  });
  it("counts a piece that meets another mid-way, at a junction, as joined", () => {
    const main: Position[] = [[149, -35], [149.01, -35], [149.02, -35]];
    const spur: Position[] = [[149.01, -35], [149.01, -35.01]];
    expect(gapsM([main, spur])).toBe(0);
  });
  it("counts pieces that cross at a shared point, where neither ends, as joined", () => {
    const westEast: Position[] = [[148.99, -35], [149, -35], [149.01, -35]];
    const southNorth: Position[] = [[149, -35.01], [149, -35], [149, -34.99]];
    expect(gapsM([westEast, southNorth])).toBe(0);
  });
  it("is zero for one piece", () => expect(gapsM([[[149, -35], [149.01, -35]]])).toBe(0));
});

describe("nearestOnLines", () => {
  // About 1 km east-west at -35°: 0.011° of longitude ≈ 1,002 m.
  const line: Position[] = [[149, -35], [149.011, -35]];
  it("gives the perpendicular distance and the distance along the route", () => {
    const r = nearestOnLines([149.0055, -35 + 100 / 111_195], [line]);
    expect(r.distM).toBeCloseTo(100, -0.5);
    expect(Math.abs(r.atM - 501)).toBeLessThanOrEqual(2);
  });
  it("counts earlier lines in the distance along", () => {
    const second: Position[] = [[150, -35], [150.011, -35]];
    const r = nearestOnLines([150, -35], [line, second]);
    expect(r.distM).toBe(0);
    expect(Math.abs(r.atM - 1002)).toBeLessThanOrEqual(2);
  });
  it("measures to the nearest end beyond the line", () => {
    expect(nearestOnLines([148.99, -35], [line]).atM).toBe(0);
  });
});
