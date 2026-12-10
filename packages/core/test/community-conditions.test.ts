import { describe, expect, it } from "vitest";
import { CONDITION_TYPES, expiresAt, isExpired, WATER_TYPES, waterStatus } from "../src/community-conditions";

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

describe("waterStatus", () => {
  const now = t0.getTime();
  const ago = (h: number) => new Date(now - h * 3_600_000).toISOString();
  const soon = new Date(now + 86_400_000).toISOString();
  const r = (id: string, type: string, createdAt: string, extra: Partial<{ kind: "condition" | "water"; waterPoi: string | null; expiresAt: string | null; state: "pending" | "live" | "hidden" | "removed" }> = {}) => ({
    id, type, createdAt, kind: "water" as const, waterPoi: "n1", expiresAt: soon, state: "live" as const, ...extra,
  });

  it("marks a point dry or wet from its newest live report", () => {
    const s = waterStatus([r("a", "water-flowing", ago(30)), r("b", "creek-dry", ago(2)), r("c", "tank-full", ago(1), { waterPoi: "n2" })], now);
    expect(s.get("n1")).toEqual({ status: "dry", reportId: "b" });
    expect(s.get("n2")).toEqual({ status: "water", reportId: "c" });
  });
  it("ignores expired, pending and removed reports, and condition reports", () => {
    const s = waterStatus([
      r("old", "tank-empty", ago(200), { expiresAt: ago(1) }),
      r("wait", "creek-dry", ago(1), { state: "pending" }),
      r("gone", "creek-dry", ago(1), { state: "removed" }),
      r("mud", "muddy", ago(1), { kind: "condition", waterPoi: null }),
    ], now);
    expect(s.size).toBe(0);
  });
  it("an expired newer report leaves the older live one in charge", () => {
    const s = waterStatus([r("live", "tank-full", ago(50)), r("stale", "tank-empty", ago(10), { expiresAt: ago(1) })], now);
    expect(s.get("n1")).toEqual({ status: "water", reportId: "live" });
  });
});

describe("isExpired", () => {
  it("a closure never expires; others do at their time", () => {
    expect(isExpired({ expiresAt: null }, t0.getTime())).toBe(false);
    expect(isExpired({ expiresAt: t0.toISOString() }, t0.getTime())).toBe(true);
  });
});
