import { describe, expect, it } from "vitest";
import type { Position } from "../src/geo";
import { surfaceBreakdown, surfaceKind, surfaceRuns } from "../src/surface";

describe("surfaceKind", () => {
  it.each([
    ["asphalt", "sealed"],
    ["wood", "sealed"],
    ["ASPHALT", "sealed"],
    ["fine_gravel", "gravel"],
    ["compacted", "gravel"],
    ["ground", "dirt"],
    ["unpaved", "dirt"],
    ["paving_stones;gravel", "unknown"],
    ["cobblestone:flattened", "unknown"],
  ])("%s is %s", (osm, kind) => expect(surfaceKind(osm)).toBe(kind));
  it("is unknown without a tag", () => expect(surfaceKind(undefined)).toBe("unknown"));
});

// About 50 m per step of 0.00045° latitude.
const line1: Position[] = [[149, -35], [149, -35.00045], [149, -35.0009]];
const line2: Position[] = [[150, -35], [150, -35.00045]];

describe("surfaceRuns", () => {
  it("measures runs across lines in order and merges equal neighbours", () => {
    const first = line1[0] as Position;
    const runs = surfaceRuns([line1, line2], (a) => (a === first ? "sealed" : "dirt"));
    expect(runs).toEqual([["sealed", 0, 50], ["dirt", 50, 150]]);
  });
  it("is one unknown run for an all-unknown route", () => {
    expect(surfaceRuns([line1, line2], () => "unknown")).toEqual([["unknown", 0, 150]]);
  });
});

describe("surfaceBreakdown", () => {
  it("sums metres per kind with all four keys", () => {
    expect(surfaceBreakdown([["sealed", 0, 50], ["dirt", 50, 120], ["sealed", 120, 150]])).toEqual({ sealed: 80, gravel: 0, dirt: 70, unknown: 0 });
  });
});

describe("surfaceKind with inherited object keys", () => {
  it.each(["constructor", "toString", "__proto__"])("%s is unknown", (v) => expect(surfaceKind(v)).toBe("unknown"));
});
