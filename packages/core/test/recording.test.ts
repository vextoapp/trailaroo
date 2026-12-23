import { describe, expect, it } from "vitest";
import { distanceM } from "../src/geo";
import { rt } from "../src/record-i18n";
import {
  ACTIVITIES,
  type AutoPauseState, autoPause, countsForDistance, type FilterState, type Fix, filterFix, type Gap, isGap, type Point, pieces, presetFor, recentPaceSPerKm, splits, trackStats, unrecordedS,
} from "../src/recording";
import { activitySchema, gapSchema, pointTupleSchema, spanSchema } from "../src/recording-schemas";

const LAT = -35.3;
/** One metre of longitude at LAT, in degrees. */
const M_LON = 0.001 / distanceM([149, LAT], [149.001, LAT]);
const fix = (t: number, eastM: number, o: Partial<Fix> = {}): Fix => ({ t, lon: 149 + eastM * M_LON, lat: LAT, ele: 600, accuracy: 5, speed: null, heading: null, ...o });
const pt = (seq: number, t: number, eastM: number, o: Partial<Point> = {}): Point => ({ seq, t, lon: 149 + eastM * M_LON, lat: LAT, ele: 600, accuracy: 5, speed: null, ...o });
const T0 = 1_700_000_000_000;
const hiking = presetFor("hiking");
const run = (fixes: Fix[], preset = hiking, saver = false) => {
  let state: FilterState = { started: false, sinceKept: 0 };
  return fixes.map((f) => { const r = filterFix(state, f, preset, saver); state = r.state; return r.keep; });
};

describe("presets", () => {
  it("gives every activity its family preset", () => {
    expect(ACTIVITIES).toHaveLength(20);
    expect(presetFor("hiking")).toMatchObject({ family: "foot", autoPauseKmh: 1, glitchMps: 10, keepEvery: 1, offRouteDefault: true, mainStat: "pace" });
    expect(presetFor("via-ferrata")).toMatchObject({ family: "technical", autoPauseKmh: null, mainStat: "time", offRouteDefault: false });
    expect(presetFor("mountain-biking")).toMatchObject({ family: "bike", autoPauseKmh: 3, glitchMps: 25, offRouteDefault: true });
    expect(presetFor("horse-riding")).toMatchObject({ family: "bike", autoPauseKmh: 3 });
    expect(presetFor("scenic-driving")).toMatchObject({ family: "vehicle", glitchMps: 60, keepEvery: 5, offRouteDefault: false });
    expect(presetFor("snowshoeing")).toMatchObject({ family: "snow", autoPauseKmh: 1, mainStat: "pace", offRouteDefault: true });
    expect(presetFor("skiing")).toMatchObject({ family: "snow", autoPauseKmh: null, glitchMps: 40, mainStat: "speed", offRouteDefault: false });
    expect(presetFor("fishing")).toMatchObject({ family: "water", keepEvery: 5, glitchMps: 10 });
  });
  it("has a name for every activity", () => {
    for (const a of ACTIVITIES) expect(rt(`record.activity.${a}`)).not.toBe("");
  });
});

describe("filterFix", () => {
  it("waits for a first fix within 30 m, or 20 s", () => {
    expect(run([fix(T0, 0, { accuracy: 60 }), fix(T0 + 5000, 0, { accuracy: 25 })])).toEqual([false, true]);
    expect(run([fix(T0, 0, { accuracy: 60 }), fix(T0 + 20_001, 0, { accuracy: 60 })])).toEqual([false, true]);
  });
  it("drops a jump faster than the glitch speed and keeps the next real fix", () => {
    expect(run([fix(T0, 0), fix(T0 + 1000, 100), fix(T0 + 2000, 1.4)])).toEqual([true, false, true]);
  });
  it("ignores a fix that isn't newer than the last kept one", () => {
    expect(run([fix(T0, 0), fix(T0, 1), fix(T0 - 1000, 1), fix(T0 + 1000, 1.4)])).toEqual([true, false, false, true]);
  });
  it("keeps one fix in five in battery saver and for vehicle and water", () => {
    const fixes = Array.from({ length: 10 }, (_, i) => fix(T0 + i * 1000, i));
    const count = (ks: boolean[]) => ks.filter(Boolean).length;
    expect(count(run(fixes, hiking, true))).toBe(2);
    expect(count(run(fixes, presetFor("scenic-driving")))).toBe(2);
    expect(count(run(fixes, presetFor("fishing")))).toBe(2);
    expect(count(run(fixes))).toBe(10);
  });
  it("keeps a fix with poor accuracy but does not count it for distance", () => {
    expect(run([fix(T0, 0), fix(T0 + 1000, 1, { accuracy: 80 })])).toEqual([true, true]);
    expect(countsForDistance(50)).toBe(true);
    expect(countsForDistance(50.1)).toBe(false);
  });
});

describe("autoPause", () => {
  it("auto-pauses after 30 s slower than the family speed and resumes on the next faster fix", () => {
    let s: AutoPauseState = { paused: false };
    let prev: Fix | undefined;
    const feed = (f: Fix) => { s = autoPause(s, f, prev, 1); prev = f; return s.paused; };
    expect(feed(fix(T0, 0, { speed: 0.14 }))).toBe(false);
    expect(feed(fix(T0 + 29_000, 0, { speed: 0.14 }))).toBe(false);
    expect(feed(fix(T0 + 31_000, 0, { speed: 0.14 }))).toBe(true);
    expect(feed(fix(T0 + 32_000, 1.1, { speed: 1.1 }))).toBe(false);
  });
  it("never pauses when the family has no auto-pause", () => {
    const s = autoPause({ slowSince: T0 - 99_000, paused: true }, fix(T0, 0, { speed: 0 }), undefined, null);
    expect(s.paused).toBe(false);
  });
  it("works out speed from the last fix when the device gives none", () => {
    const a = fix(T0, 0), b = fix(T0 + 1000, 0.1);
    expect(autoPause({ slowSince: T0 - 31_000, paused: false }, b, a, 1).paused).toBe(true);
  });
});

describe("schemas", () => {
  it("parse the shapes recording.ts describes", () => {
    expect(activitySchema.parse("hiking")).toBe("hiking");
    expect(activitySchema.safeParse("sailing").success).toBe(false);
    expect(spanSchema.parse({ from: 1, to: 2 })).toEqual({ from: 1, to: 2 });
    expect(gapSchema.parse({ from: 1, to: 2, fromAt: [149, -35], toAt: [149, -35], repair: "trail", addedM: 5 }).repair).toBe("trail");
    expect(pointTupleSchema.safeParse([1, 2, 149, -35, null, 5, null]).success).toBe(true);
    expect(pointTupleSchema.safeParse([1, 2, 149, -35]).success).toBe(false);
    expect(pointTupleSchema.safeParse([1, 2, 200, -35, null, 5, null]).success).toBe(false);
    expect(pointTupleSchema.safeParse([-1, 2, 149, -35, null, 5, null]).success).toBe(false);
    expect(pointTupleSchema.safeParse([1, 2, 149, -35, null, -5, null]).success).toBe(false);
  });
});

describe("gaps", () => {
  it("finds gaps longer than 60 s", () => {
    expect(isGap(0, 60_000)).toBe(false);
    expect(isGap(0, 60_001)).toBe(true);
  });
});

describe("trackStats", () => {
  const opts = (o: Partial<Parameters<typeof trackStats>[1]> = {}) => ({ startedAt: T0, endedAt: T0 + 3_000_000, pauses: [], autoPauses: [], gaps: [], ...o });
  const legs = (acc = [5, 5, 5, 5]) => acc.map((accuracy, i) => pt(i, T0 + i * 100_000, i * 100, { accuracy }));

  it("counts distance only from fixes within 50 m accuracy", () => {
    expect(trackStats(legs([5, 5, 5, 5]), opts()).distanceM).toBeCloseTo(300, 0);
    // Point 2 is poor: legs 1-2 and 2-3 both touch it, leaving 100 m.
    expect(trackStats(legs([5, 5, 80, 5]), opts()).distanceM).toBeCloseTo(100, 0);
  });
  it("never counts across a manual pause", () => {
    const stats = trackStats(legs(), opts({ pauses: [{ from: T0 + 110_000, to: T0 + 190_000 }] }));
    expect(stats.distanceM).toBeCloseTo(200, 0);
  });
  it("never counts across a gap, and adds a repair as estimated distance only", () => {
    const gap: Gap = { from: T0 + 110_000, to: T0 + 190_000, fromAt: [149, LAT], toAt: [149, LAT] };
    expect(trackStats(legs(), opts({ gaps: [gap] })).distanceM).toBeCloseTo(200, 0);
    const repaired = trackStats(legs(), opts({ gaps: [{ ...gap, repair: "trail", addedM: 100 }] }));
    expect(repaired.estimatedM).toBe(100);
    expect(repaired.distanceM).toBeCloseTo(200, 0);
  });
  it("bridges an auto-pause", () => {
    expect(trackStats(legs(), opts({ autoPauses: [{ from: T0 + 110_000, to: T0 + 190_000 }] })).distanceM).toBeCloseTo(300, 0);
  });
  it("leaves paused and auto-paused time out of moving time", () => {
    const s = trackStats([], { startedAt: 0, endedAt: 3_600_000, pauses: [{ from: 0, to: 600_000 }], autoPauses: [{ from: 1_000_000, to: 1_300_000 }], gaps: [] });
    expect(s).toMatchObject({ durationS: 3600, movingS: 2700 });
  });
  it("subtracts a stretch covered by both a manual pause and an auto-pause once", () => {
    const s = trackStats([], { startedAt: 0, endedAt: 3_600_000, pauses: [{ from: 0, to: 600_000 }], autoPauses: [{ from: 300_000, to: 900_000 }], gaps: [] });
    expect(s.movingS).toBe(2700);
  });
  it("counts climb with 10 m hysteresis, per piece", () => {
    const ps = [0, 4, 12, 30, 28].map((ele, i) => pt(i, T0 + i * 1000, i, { ele }));
    expect(trackStats(ps, opts()).gainM).toBe(30);
  });
  it("works out a 12-hour hike's stats in under 200 ms", () => {
    const points = Array.from({ length: 43_200 }, (_, i) => ({ seq: i, t: i * 1000, lon: 149 + i * 1e-5, lat: -35.3, ele: 600, accuracy: 5, speed: 1 }));
    const t0 = performance.now();
    trackStats(points, { startedAt: 0, endedAt: 43_200_000, pauses: [], autoPauses: [], gaps: [] });
    expect(performance.now() - t0).toBeLessThan(200);
  });
});

describe("pieces", () => {
  it("splits at breaks only", () => {
    const ps = [0, 1, 2, 3].map((i) => pt(i, T0 + i * 1000, i));
    expect(pieces(ps, []).map((p) => p.length)).toEqual([4]);
    expect(pieces(ps, [{ from: T0 + 1500, to: T0 + 1600 }]).map((p) => p.map((x) => x.seq))).toEqual([[0, 1], [2, 3]]);
    expect(pieces([], [])).toEqual([]);
  });
});

describe("splits and pace", () => {
  const walk = (seconds: number, mps = 1) => Array.from({ length: seconds + 1 }, (_, i) => pt(i, T0 + i * 1000, i * mps));
  it("makes one split per km with its moving time", () => {
    const out = splits(walk(2500), []);
    expect(out).toHaveLength(3);
    expect(out[0]).toMatchObject({ n: 1 });
    expect(out[0]?.timeS).toBeCloseTo(1000, 0);
    expect(out[1]?.timeS).toBeCloseTo(1000, 0);
    expect(out[2]?.timeS).toBeCloseTo(500, 0);
  });
  it("leaves manual pauses out of a split's time", () => {
    const out = splits(walk(1000), [{ from: T0 + 100_500, to: T0 + 200_500 }]);
    expect(out[0]?.timeS).toBeLessThan(910);
  });
  it("keeps the climb a split had before a pause", () => {
    const ps = [pt(0, T0, 0, { ele: 600 }), pt(1, T0 + 100_000, 100, { ele: 650 }), pt(2, T0 + 300_000, 100, { ele: 650 }), pt(3, T0 + 400_000, 200, { ele: 650 })];
    const out = splits(ps, [{ from: T0 + 150_000, to: T0 + 250_000 }]);
    expect(out).toHaveLength(1);
    expect(out[0]?.gainM).toBe(50);
  });
  it("gives each km of one long leg its own share of the time", () => {
    const out = splits([pt(0, T0, 0), pt(1, T0 + 2_500_000, 2500)], []);
    expect(out.map((s) => Math.round(s.timeS))).toEqual([1000, 1000, 500]);
  });
  it("puts climb in the split where it happens, even inside one long leg", () => {
    const out = splits([pt(0, T0, 0, { ele: 600 }), pt(1, T0 + 2_500_000, 2500, { ele: 850 })], []);
    expect(out.map((s) => s.gainM)).toEqual([100, 100, 50]);
  });
  it("gives each split its descent and distance, the last one partial", () => {
    const out = splits([pt(0, T0, 0, { ele: 850 }), pt(1, T0 + 2_500_000, 2500, { ele: 600 })], []);
    expect(out.map((s) => s.lossM)).toEqual([100, 100, 50]);
    expect(out.map((s) => Math.round(s.distM))).toEqual([1000, 1000, 500]);
    expect(out.map((s) => s.gainM)).toEqual([0, 0, 0]);
  });
  it("leaves a pair across a pause out of the pace", () => {
    const ps = [pt(0, T0, 0), pt(1, T0 + 22_000, 30), pt(2, T0 + 52_000, 60)];
    expect(recentPaceSPerKm(ps, T0 + 60_000)).toBeCloseTo((52 / 60) * 1000, 0);
    expect(recentPaceSPerKm(ps, T0 + 60_000, [{ from: T0 + 1000, to: T0 + 21_000 }])).toBeCloseTo(1000, 0);
    expect(recentPaceSPerKm(ps.slice(0, 2), T0 + 60_000, [{ from: T0 + 1000, to: T0 + 21_000 }])).toBeNull();
  });
  it("gives the last 5 minutes' pace", () => {
    const ps = walk(600);
    expect(recentPaceSPerKm(ps, T0 + 600_000)).toBeCloseTo(1000, -1);
    expect(recentPaceSPerKm(ps.slice(0, 1), T0)).toBeNull();
  });
});

describe("unrecordedS", () => {
  const g = (from: number, to: number) => ({ from: from * 1000, to: to * 1000, fromAt: [149, -35] as [number, number], toAt: [149, -35] as [number, number] });
  it("is the time in gaps, leaving out what a pause already covers", () => {
    expect(unrecordedS({ pauses: [], autoPauses: [], gaps: [g(10, 40), g(60, 70)] })).toBe(40);
    expect(unrecordedS({ pauses: [{ from: 20_000, to: 30_000 }], autoPauses: [{ from: 65_000, to: 90_000 }], gaps: [g(10, 40), g(60, 70)] })).toBe(25);
  });
});
