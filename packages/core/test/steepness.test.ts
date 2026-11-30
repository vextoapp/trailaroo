import { describe, expect, it } from "vitest";
import { distanceM, lineLengthM, type Position, runsOnLines } from "../src/geo";
import { maxGradePct, steepness, steepRuns, windowGrades } from "../src/steepness";

const ramp = (n: number, rise: number) => Array.from({ length: n }, (_, i) => (rise * i) / (n - 1));

describe("steepness bands", () => {
  it("bands by absolute grade", () => {
    expect(steepness(4.9)).toBe("flat");
    expect(steepness(-5)).toBe("moderate");
    expect(steepness(9.99)).toBe("moderate");
    expect(steepness(10)).toBe("steep");
    expect(steepness(14.9)).toBe("steep");
    expect(steepness(15)).toBe("very-steep");
    expect(steepness(-30)).toBe("very-steep");
  });
});

describe("windowGrades", () => {
  it("gives every window the same grade on an even ramp", () => {
    const w = windowGrades(ramp(120, 119), 1190);
    expect(w.length).toBeGreaterThan(1);
    for (const g of w) expect(g.gradePct).toBeCloseTo(10, 5);
    expect(w[0]?.fromM).toBe(0);
    expect(w.at(-1)?.toM).toBeCloseTo(1190, 6);
  });
  it("uses windows of 10 steps (100 m) when steps are 10 m", () => {
    const w = windowGrades(ramp(120, 100), 1190);
    expect(w[0]?.toM).toBeCloseTo(100, 6);
    expect(w).toHaveLength(11); // 119 steps / 10 = 11 windows, the last takes the 19-step remainder
    expect(w.at(-1)?.fromM).toBeCloseTo(1000, 6);
  });
  it("uses one step per window when steps are already over 100 m", () => {
    expect(windowGrades(ramp(120, 100), 23_800)).toHaveLength(119);
  });
  it("treats a two-point profile as one window and keeps the sign", () => {
    expect(windowGrades([100, 50], 500)).toEqual([{ fromM: 0, toM: 500, gradePct: -10 }]);
  });
  it("returns nothing for an empty or zero-length profile", () => {
    expect(windowGrades([], 1000)).toEqual([]);
    expect(windowGrades([5], 1000)).toEqual([]);
    expect(windowGrades([5, 6], 0)).toEqual([]);
  });
});

describe("maxGradePct", () => {
  it("is the largest absolute window grade, whole percent", () => {
    expect(maxGradePct(ramp(120, 100), 1000)).toBe(10);
    expect(maxGradePct([100, 0], 1000)).toBe(10);
    expect(maxGradePct([0, 0, 0], 1000)).toBe(0);
    expect(maxGradePct([], 1000)).toBe(0);
  });
});

describe("steepRuns", () => {
  it("gives one run for an even 10% ramp", () => {
    expect(steepRuns(ramp(120, 100), 1000)).toEqual([["steep", 0, 1000]]);
  });
  it("gives three runs for flat, 20% then flat", () => {
    const p = Array.from({ length: 120 }, (_, i) => (i < 40 ? 0 : i < 80 ? (i - 39) * 20 : 800));
    const runs = steepRuns(p, 11_900); // 100 m steps
    expect(runs.map((r) => r[0])).toEqual(["flat", "very-steep", "flat"]);
    expect(runs[0]?.[1]).toBe(0);
    expect(runs.at(-1)?.[2]).toBe(11_900);
    expect(runs[0]?.[2]).toBe(runs[1]?.[1]);
    expect(runs[1]?.[2]).toBe(runs[2]?.[1]);
  });
  it("is empty for an empty profile", () => {
    expect(steepRuns([], 1000)).toEqual([]);
  });
});

describe("runsOnLines", () => {
  const line: Position[] = [[149, -35], [149.01, -35]];
  const len = lineLengthM(line);

  it("splits one straight line at 30%", () => {
    const out = runsOnLines([line], [["a", 0, 300], ["b", 300, 1000]], 1000);
    expect(out.map((o) => o.kind)).toEqual(["a", "b"]);
    expect(out[0]?.line.at(-1)).toEqual(out[1]?.line[0]);
    expect(lineLengthM(out[0]?.line ?? [])).toBeCloseTo(len * 0.3, 0);
    expect(lineLengthM(out[0]?.line ?? []) + lineLengthM(out[1]?.line ?? [])).toBeCloseTo(len, 0);
  });

  it("splits a run spanning two lines into one piece per line", () => {
    const l1: Position[] = [[149, -35], [149.005, -35]];
    const l2: Position[] = [[149.006, -35], [149.01, -35]];
    const total = lineLengthM(l1) + lineLengthM(l2);
    const out = runsOnLines([l1, l2], [["a", 0, 500], ["b", 500, 1000]], 1000);
    expect(out.every((o) => o.line.length >= 2)).toBe(true);
    const sum = out.reduce((s, o) => s + lineLengthM(o.line), 0);
    expect(Math.abs(sum - total)).toBeLessThan(1);
    // run "a" covers the first half of the combined length, which crosses from line 1 only; "b" spans the end of l1 or l2
    const b = out.filter((o) => o.kind === "b");
    expect(b.length).toBeGreaterThanOrEqual(1);
    const spanning = runsOnLines([l1, l2], [["x", 0, 1000]], 1000);
    expect(spanning).toHaveLength(2);
    expect(spanning[0]?.line[0]).toEqual(l1[0]);
    expect(spanning[1]?.line.at(-1)).toEqual(l2[1]);
  });

  it("keeps interior vertices and interpolates between them", () => {
    const bent: Position[] = [[149, -35], [149.005, -35], [149.005, -35.005]];
    const out = runsOnLines([bent], [["a", 0, 500], ["b", 500, 1000]], 1000);
    const a = out[0]?.line ?? [];
    const b = out[1]?.line ?? [];
    expect(distanceM(a.at(-1) as Position, b[0] as Position)).toBeLessThan(0.01);
    expect(lineLengthM(a) + lineLengthM(b)).toBeCloseTo(lineLengthM(bent), 0);
    expect(a).toContainEqual([149.005, -35]);
  });

  it("returns nothing without runs or length", () => {
    expect(runsOnLines([line], [], 1000)).toEqual([]);
    expect(runsOnLines([line], [["a", 0, 10]], 0)).toEqual([]);
  });
});
