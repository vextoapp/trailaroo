import { describe, expect, it } from "vitest";
import { nearbyTrails, similarTrails } from "../src/related";
import type { Family, Trail } from "../src/trail";

let seq = 0;
// 0.01 degrees of latitude is about 1.11 km.
const KM_LAT = 1 / 111.2;

function make(slug: string, o: { kmNorth?: number; family?: Family; lengthM?: number; gainM?: number | null } = {}): Trail {
  const lat = -35 + (o.kmNorth ?? 0) * KM_LAT;
  return {
    id: `01900000-0000-7000-8000-${String(++seq).padStart(12, "0")}`,
    slug,
    osmId: 1,
    name: slug,
    family: o.family ?? "foot",
    lengthM: o.lengthM ?? 5000,
    start: [149, lat],
    bbox: [149, lat, 149.01, lat + 0.01],
    lines: [[[149, lat], [149.01, lat + 0.01]]],
    ...(o.gainM === null || o.gainM === undefined
      ? {}
      : { stats: { gainM: o.gainM, lossM: o.gainM, minM: 0, maxM: o.gainM, routeType: "loop" as const, profile: [0, o.gainM] } }),
  };
}

describe("nearbyTrails", () => {
  const me = make("me");
  it("keeps 9 km, drops 11 km, closest first, never itself", () => {
    const result = nearbyTrails(me, [me, make("far", { kmNorth: 11 }), make("b", { kmNorth: 9 }), make("a", { kmNorth: 2 })]);
    expect(result.map((t) => t.slug)).toEqual(["a", "b"]);
  });
  it("returns at most 4", () => {
    const all = [me, ...[1, 2, 3, 4, 5, 6].map((k) => make(`t${k}`, { kmNorth: k }))];
    expect(nearbyTrails(me, all).map((t) => t.slug)).toEqual(["t1", "t2", "t3", "t4"]);
  });
});

describe("similarTrails", () => {
  const me = make("me", { gainM: 300 });
  it("keeps same family within 30% length and climb", () => {
    const ok = make("ok", { kmNorth: 50, lengthM: 6000, gainM: 350 });
    expect(similarTrails(me, [me, ok], []).map((t) => t.slug)).toEqual(["ok"]);
  });
  it("drops the other family, excluded trails and trails 150 km away", () => {
    const bike = make("bike", { family: "bike", gainM: 300 });
    const excluded = make("excluded", { gainM: 300 });
    const far = make("far", { kmNorth: 150, gainM: 300 });
    expect(similarTrails(me, [me, bike, excluded, far], [excluded])).toEqual([]);
  });
  it("drops lengths and climbs outside 30%", () => {
    const long = make("long", { lengthM: 7000, gainM: 300 });
    const steep = make("steep", { gainM: 500 });
    expect(similarTrails(me, [me, long, steep], [])).toEqual([]);
  });
  it("treats climbs of 40 m and 120 m as similar (100 m floor)", () => {
    const flat = make("flat", { gainM: 40 });
    const other = make("other", { gainM: 120 });
    expect(similarTrails(flat, [flat, other], []).map((t) => t.slug)).toEqual(["other"]);
  });
  it("ignores trails without stats, either side", () => {
    const bare = make("bare");
    expect(similarTrails(me, [me, bare], [])).toEqual([]);
    expect(similarTrails(bare, [bare, me], [])).toEqual([]);
  });
  it("ranks the closest match first and caps at 4", () => {
    const close = make("close", { lengthM: 5100, gainM: 305 });
    const loose = make("loose", { lengthM: 6000, gainM: 380 });
    const more = [1, 2, 3, 4].map((i) => make(`m${i}`, { lengthM: 5500, gainM: 330 }));
    const result = similarTrails(me, [me, loose, ...more, close], []);
    expect(result).toHaveLength(4);
    expect(result[0]?.slug).toBe("close");
  });
});
