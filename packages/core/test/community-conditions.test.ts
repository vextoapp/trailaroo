import { describe, expect, it } from "vitest";
import { CONDITION_TYPES, expiresAt, WATER_TYPES } from "../src/community-conditions";

const t0 = new Date("2026-12-01T00:00:00Z");
const days = (d: Date | null) => (d ? (d.getTime() - t0.getTime()) / 86_400_000 : null);

describe("expiresAt", () => {
  it("mud lasts 3 days, a fallen tree 14, and a closure until cleared", () => {
    expect(days(expiresAt("muddy", t0))).toBe(3);
    expect(days(expiresAt("fallen-tree", t0))).toBe(14);
    expect(expiresAt("closed", t0)).toBeNull();
  });
  it("every water report lasts 7 days", () => {
    for (const w of WATER_TYPES) expect(days(expiresAt(w, t0))).toBe(7);
  });
  it("covers the nine quick taps from the SPEC", () => {
    expect(CONDITION_TYPES).toHaveLength(9);
  });
});
