import { describe, expect, it } from "vitest";
import { type CameraPoint, cameraAt, FLYOVER, flyoverDurationS, flyoverPath, tourOrder } from "../src/flyover";
import type { Position } from "../src/geo";

/** Metres per degree of latitude, close enough for building test lines. */
const DEG_LAT_M = 111_195;
const north = (from: Position, m: number): Position => [from[0], from[1] + m / DEG_LAT_M];
const east = (from: Position, m: number): Position => [from[0] + m / (DEG_LAT_M * Math.cos((from[1] * Math.PI) / 180)), from[1]];
const origin: Position = [149.1, -35.3];

describe("FLYOVER", () => {
  it("holds the agreed values", () => {
    expect(FLYOVER).toEqual({ pitch: 60, zoom: 14, exaggeration: 1.5, stepM: 25, lookAheadM: 250, sPerKm: 6, minS: 20, maxS: 90, tourPitch: 50, tourZoom: 15 });
  });
});

describe("flyoverPath", () => {
  it("samples a 1 km line due north every 25 m, bearing 0", () => {
    const path = flyoverPath([[origin, north(origin, 1000)]]);
    expect(path).toHaveLength(41);
    expect(path[0]?.distM).toBe(0);
    expect(path[1]?.distM).toBeCloseTo(25, 0);
    expect(path[40]?.distM).toBeCloseTo(1000, 0);
    for (const p of path) {
      const b = p.bearing;
      expect(Math.min(b, 360 - b)).toBeLessThan(1);
    }
  });
  it("gives bearing 90 for a line due east", () => {
    const path = flyoverPath([[origin, east(origin, 1000)]]);
    for (const p of path) expect(p.bearing).toBeCloseTo(90, 0);
  });
  it("keeps both ends of a two-point 30 m line, with equal bearings", () => {
    const path = flyoverPath([[origin, north(origin, 30)]]);
    expect(path).toHaveLength(2);
    expect(path[0]?.bearing).toBeCloseTo(path[1]?.bearing ?? -1, 5);
  });
  it("keeps the start of a line shorter than half a step, facing along it", () => {
    const path = flyoverPath([[origin, east(origin, 10)]]);
    expect(path).toHaveLength(2);
    expect(path[0]?.distM).toBe(0);
    for (const p of path) expect(p.bearing).toBeCloseTo(90, 0);
  });
  it("path across a gap keeps the bearing of the piece", () => {
    const a: Position[] = [origin, north(origin, 500)];
    const startB = east(north(origin, 500), 2000);
    const b: Position[] = [startB, east(startB, 500)];
    const path = flyoverPath([a, b]);
    // The north piece has 21 points (0 to 500 m every 25 m), so the east piece starts at index 21.
    const first = 21;
    const northLast = path[first - 1] as CameraPoint;
    const eastFirst = path[first] as CameraPoint;
    expect(Math.min(northLast.bearing, 360 - northLast.bearing)).toBeLessThan(1);
    expect(eastFirst.bearing).toBeCloseTo(90, 0);
    // The 2 km gap is not counted: the next point is at most one step further on.
    expect(eastFirst.distM - northLast.distM).toBeLessThanOrEqual(25.5);
    expect(path.at(-1)?.distM).toBeCloseTo(1000, 0);
  });
  it("returns nothing for no lines", () => {
    expect(flyoverPath([])).toEqual([]);
  });
});

describe("flyoverDurationS", () => {
  it("clamps to 20 to 90 s", () => {
    expect(flyoverDurationS(300)).toBe(20);
    expect(flyoverDurationS(5000)).toBe(30);
    expect(flyoverDurationS(45_000)).toBe(90);
  });
});

describe("cameraAt", () => {
  const path: CameraPoint[] = [
    { at: [149, -35], bearing: 350, distM: 0 },
    { at: [149.01, -35.01], bearing: 10, distM: 1000 },
  ];
  it("returns the ends at 0 and 1 and clamps outside", () => {
    expect(cameraAt(path, 0)).toEqual(path[0]);
    expect(cameraAt(path, 1)).toEqual(path[1]);
    expect(cameraAt(path, -1)).toEqual(path[0]);
    expect(cameraAt(path, 2)).toEqual(path[1]);
  });
  it("interpolates position linearly and bearing the short way round", () => {
    const mid = cameraAt(path, 0.5);
    expect(mid.at[0]).toBeCloseTo(149.005, 6);
    expect(mid.at[1]).toBeCloseTo(-35.005, 6);
    expect(mid.distM).toBeCloseTo(500, 6);
    expect(Math.min(mid.bearing, 360 - mid.bearing)).toBeLessThan(1e-6);
  });
  it("is linear in distance, not in point index", () => {
    const uneven: CameraPoint[] = [
      { at: [0, 0], bearing: 0, distM: 0 },
      { at: [1, 0], bearing: 0, distM: 100 },
      { at: [2, 0], bearing: 0, distM: 1000 },
    ];
    expect(cameraAt(uneven, 0.55).at[0]).toBeCloseTo(1 + 450 / 900, 6);
  });
});

describe("tourOrder", () => {
  const line: Position[] = [origin, north(origin, 2000)];
  it("orders photos along the route whatever their input order", () => {
    const late = { id: "late", at: north(origin, 1800) };
    const early = { id: "early", at: north(origin, 100) };
    const mid = { id: "mid", at: north(origin, 900) };
    expect(tourOrder([late, early, mid], [line]).map((p) => p.id)).toEqual(["early", "mid", "late"]);
  });
  it("keeps input order for ties", () => {
    const a = { id: "a", at: north(origin, 500) };
    const b = { id: "b", at: north(origin, 500) };
    expect(tourOrder([a, b], [line]).map((p) => p.id)).toEqual(["a", "b"]);
  });
});

describe("cameraAt with a one-point path", () => {
  it("returns that point for any fraction", () => {
    const only: CameraPoint = { at: [149, -35], bearing: 0, distM: 0 };
    for (const f of [0, 0.5, 1]) expect(cameraAt([only], f)).toEqual(only);
  });

  it("does not throw for a line of two identical points", () => {
    const path = flyoverPath([[[149, -35], [149, -35]]]);
    expect(() => cameraAt(path, 0.5)).not.toThrow();
  });
});
