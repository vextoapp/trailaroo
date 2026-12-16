import type { Gap } from "@trailaroo/core/recording";
import { describe, expect, it } from "vitest";
import { gapLines, trackLines } from "./track-lines";

const P = (n: number): [number, number] => [149 + n / 1000, -35];
const gap = (a: number, b: number): Gap => ({ from: 0, to: 1, fromAt: P(a), toAt: P(b) });

describe("trackLines", () => {
  it("is one line when there are no gaps", () => {
    expect(trackLines([P(0), P(1), P(2)], [])).toEqual([[P(0), P(1), P(2)]]);
  });
  it("cuts the line at a gap", () => {
    expect(trackLines([P(0), P(1), P(2), P(3)], [gap(1, 2)])).toEqual([[P(0), P(1)], [P(2), P(3)]]);
  });
  it("doesn't cut at a gap still waiting for its end (it ends where it began)", () => {
    expect(trackLines([P(0), P(1), P(2)], [gap(2, 2)])).toEqual([[P(0), P(1), P(2)]]);
  });
  it("drops a piece of one point", () => {
    expect(trackLines([P(0), P(1), P(2)], [gap(0, 1)])).toEqual([[P(1), P(2)]]);
  });
});

describe("gapLines", () => {
  it("draws closed gaps only", () => {
    expect(gapLines([gap(1, 2), gap(3, 3)])).toEqual([[P(1), P(2)]]);
  });
});
