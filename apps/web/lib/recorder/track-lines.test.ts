import type { FollowTrail } from "@trailaroo/core/navigation";
import type { Gap, Point } from "@trailaroo/core/recording";
import { describe, expect, it } from "vitest";
import { gapLines, trackLines } from "./track-lines";

/** Point `n`, `n` seconds in. */
const pt = (n: number): Point => ({ seq: n, t: n * 1000, lon: 149 + n / 1000, lat: -35, ele: null, accuracy: 5, speed: null });
const P = (n: number): [number, number] => [149 + n / 1000, -35];
const gap = (a: number, b: number): Gap => ({ from: a * 1000, to: b * 1000, fromAt: P(a), toAt: P(b) });

describe("trackLines", () => {
  it("is one line when there are no gaps or pauses", () => {
    expect(trackLines([pt(0), pt(1), pt(2)], [])).toEqual([[P(0), P(1), P(2)]]);
  });
  it("cuts the line at a gap", () => {
    expect(trackLines([pt(0), pt(1), pt(2), pt(3)], [gap(1, 2)])).toEqual([[P(0), P(1)], [P(2), P(3)]]);
  });
  it("cuts the line where a manual pause lies between two points", () => {
    expect(trackLines([pt(0), pt(1), pt(2), pt(3)], [{ from: 1200, to: 1800 }])).toEqual([[P(0), P(1)], [P(2), P(3)]]);
  });
  it("doesn't cut at a gap still waiting for its end (it ends where it began)", () => {
    expect(trackLines([pt(0), pt(1), pt(2)], [gap(2, 2)])).toEqual([[P(0), P(1), P(2)]]);
  });
  it("drops a piece of one point", () => {
    expect(trackLines([pt(0), pt(1), pt(2)], [gap(0, 1)])).toEqual([[P(1), P(2)]]);
  });
});

describe("gapLines", () => {
  it("draws closed gaps only", () => {
    expect(gapLines([gap(1, 2), gap(3, 3)])).toEqual([[P(1), P(2)]]);
  });
  it("draws a gap filled along the trail along it", () => {
    const bend: [number, number][] = [P(-9), P(1), [149.0015, -35.001], P(2), P(9)];
    const trail: FollowTrail = { slug: "t", name: "T", lines: [bend], lengthM: 1800, routeType: "one-way", start: P(-9) };
    expect(gapLines([{ ...gap(1, 2), repair: "trail", addedM: 250 }], trail)[0]).toHaveLength(3);
    expect(gapLines([{ ...gap(1, 2), repair: "straight", addedM: 91 }], trail)).toEqual([[P(1), P(2)]]);
    expect(gapLines([{ ...gap(1, 2), repair: "trail", addedM: 250 }])).toEqual([[P(1), P(2)]]);
  });
});
