import { describe, expect, it } from "vitest";
import { featureTag, type MappedFeature, mergeTags, nearbyTags, parseFeatureLine, pickSights, poiKind, poisFor, type Sight, sightKind } from "../src/features";
import type { Position } from "../src/geo";
import type { TrailTag } from "../src/suitability";

const M = 1 / 111_195; // degrees of latitude per metre
const LON_M = 0.011 / 1002; // degrees of longitude per metre at -35°
const route: Position[][] = [[[149, -35], [149.011, -35]]]; // about 1 km east-west
const start = route[0]?.[0] as Position;
const point = (tags: Record<string, string>, east: number, north: number, osm = "n1"): MappedFeature => ({ tags, osm, geometry: { type: "point", at: [149 + east * LON_M, -35 + north * M] } });
const box = (tags: Record<string, string>, east0: number, east1: number, north0: number, north1: number, osm = "w1"): MappedFeature => {
  const [w, e, s, n] = [149 + east0 * LON_M, 149 + east1 * LON_M, -35 + north0 * M, -35 + north1 * M];
  return { tags, osm, geometry: { type: "area", polygons: [[[[w, s], [e, s], [e, n], [w, n], [w, s]]]] } };
};

describe("poiKind", () => {
  it.each([
    [{ amenity: "drinking_water" }, "water"],
    [{ man_made: "water_tap" }, "water"],
    [{ amenity: "toilets" }, "toilets"],
    [{ amenity: "parking" }, "parking"],
    [{ amenity: "shelter" }, "shelter"],
    [{ tourism: "viewpoint" }, "viewpoint"],
    [{ amenity: "bench" }, undefined],
  ])("%j → %s", (tags, kind) => expect(poiKind(tags)).toBe(kind));
});

describe("sightKind", () => {
  it("needs a name", () => {
    expect(sightKind({ natural: "peak" })).toBeUndefined();
    expect(sightKind({ natural: "peak", name: "Mount Ainslie" })).toBe("peak");
  });
  it.each([
    [{ waterway: "waterfall", name: "Gibraltar Falls" }, "waterfall"],
    [{ natural: "waterfall", name: "Ginninderra Falls" }, "waterfall"],
    [{ tourism: "viewpoint", name: "Pulpit Rock Lookout" }, "viewpoint"],
    [{ historic: "memorial", name: "Anzac Memorial" }, "historic"],
    [{ historic: "milestone", name: "Mile 12" }, undefined],
    [{ historic: "boundary_stone", name: "Stone" }, undefined],
    [{ natural: "cave_entrance", name: "Yarrangobilly Caves" }, "cave"],
  ])("%j → %s", (tags, kind) => expect(sightKind(tags)).toBe(kind));
});

describe("featureTag", () => {
  it.each([
    [{ tourism: "viewpoint" }, "views"],
    [{ waterway: "waterfall" }, "waterfall"],
    [{ waterway: "river" }, "river"],
    [{ waterway: "stream" }, undefined],
    [{ natural: "water", water: "lake" }, "lake"],
    [{ natural: "water", water: "reservoir" }, "lake"],
    [{ natural: "water", water: "pond" }, undefined],
    [{ natural: "beach" }, "beach"],
    [{ natural: "wood" }, "forest"],
    [{ landuse: "forest" }, "forest"],
    [{ historic: "ruins" }, "historic"],
    [{ historic: "milestone" }, undefined],
    [{ natural: "cave_entrance" }, "cave"],
  ])("%j → %s", (tags, tag) => expect(featureTag(tags)).toBe(tag));
});

describe("parseFeatureLine", () => {
  it("keeps names with commas, brackets and non-ASCII whole", () => {
    const name = "Mount Kosciuszko (Kunama Namadgi), 2,228 m — Ngarigo";
    const line = `\x1e${JSON.stringify({ type: "Feature", id: "n42", properties: { natural: "peak", name }, geometry: { type: "Point", coordinates: [148.26, -36.45] } })}`;
    expect(parseFeatureLine(line)).toEqual({ tags: { natural: "peak", name }, osm: "n42", geometry: { type: "point", at: [148.26, -36.45] } });
  });
  it("reads lines and areas", () => {
    const ls = JSON.stringify({ type: "Feature", id: "w7", properties: {}, geometry: { type: "LineString", coordinates: [[0, 0], [1, 1]] } });
    expect(parseFeatureLine(ls)?.geometry).toEqual({ type: "lines", lines: [[[0, 0], [1, 1]]] });
    const pg = JSON.stringify({ type: "Feature", id: "r9", properties: {}, geometry: { type: "Polygon", coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] } });
    expect(parseFeatureLine(pg)?.geometry).toEqual({ type: "area", polygons: [[[[0, 0], [1, 0], [1, 1], [0, 0]]]] });
  });
  it("turns osmium area ids back into way and relation ids", () => {
    const area = (id: string) => JSON.stringify({ type: "Feature", id, properties: {}, geometry: { type: "Polygon", coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] } });
    expect(parseFeatureLine(area("a6909976"))?.osm).toBe("w3454988");
    expect(parseFeatureLine(area("a6909977"))?.osm).toBe("r3454988");
  });
  it("skips blank lines", () => expect(parseFeatureLine("\x1e")).toBeUndefined());
});

describe("nearbyTags", () => {
  const ev = (tags: TrailTag[], tag: string) => tags.find((t) => t.tag === tag)?.evidence;
  it("tags a waterfall 80 m off the route with where it is", () => {
    const got = ev(nearbyTags(route, start, [point({ waterway: "waterfall" }, 300, 80, "n5")]), "waterfall");
    expect(got).toMatchObject({ kind: "nearby", feature: "waterway=waterfall", osm: "n5" });
    if (got?.kind !== "nearby") throw new Error("expected nearby");
    expect(Math.abs(got.distM - 80)).toBeLessThanOrEqual(2);
    expect(Math.abs(got.atM - 300)).toBeLessThanOrEqual(3);
  });
  it("ignores a waterfall 250 m off", () => expect(nearbyTags(route, start, [point({ waterway: "waterfall" }, 300, 250)])).toEqual([]));
  it("tags forest when 40% of the route is inside a wood, not 20%", () => {
    const got = ev(nearbyTags(route, start, [box({ natural: "wood" }, -10, 400, -50, 50)]), "forest");
    expect(got).toMatchObject({ kind: "inside", feature: "natural=wood" });
    if (got?.kind !== "inside") throw new Error("expected inside");
    expect(got.share).toBeGreaterThanOrEqual(0.3); // 100 m samples: 4 or 5 of 12
    expect(got.share).toBeLessThanOrEqual(0.45);
    expect(nearbyTags(route, start, [box({ natural: "wood" }, -10, 200, -50, 50)])).toEqual([]);
  });
  it("tags a lake 150 m off", () => {
    expect(ev(nearbyTags(route, start, [box({ natural: "water", water: "lake" }, 400, 600, 150, 400)]), "lake")).toMatchObject({ kind: "nearby", feature: "water=lake" });
  });
  it("tags kid-friendly from a playground near the start only", () => {
    expect(ev(nearbyTags(route, start, [point({ leisure: "playground" }, 0, 250)]), "kid-friendly")).toMatchObject({ kind: "nearby", feature: "leisure=playground", atM: 0 });
    expect(nearbyTags(route, start, [point({ leisure: "playground" }, 1000, 250)])).toEqual([]);
  });
  it("tags a river the route crosses even when the river's vertices are far away", () => {
    const river: MappedFeature = { tags: { waterway: "river" }, osm: "w9", geometry: { type: "lines", lines: [[[149 + 500 * LON_M, -35 + 400 * M], [149 + 500 * LON_M, -35 - 400 * M]]] } };
    expect(ev(nearbyTags(route, start, [river]), "river")).toMatchObject({ kind: "nearby", distM: 0, feature: "waterway=river" });
  });
  it("keeps the nearest evidence per tag", () => {
    const got = ev(nearbyTags(route, start, [point({ tourism: "viewpoint" }, 500, 150, "n1"), point({ tourism: "viewpoint" }, 600, 20, "n2")]), "views");
    expect(got).toMatchObject({ osm: "n2" });
  });
});

describe("mergeTags", () => {
  const dogs: TrailTag = { tag: "dogs-allowed", evidence: { kind: "route-tag", key: "dog", value: "yes" } };
  const wf: TrailTag = { tag: "waterfall", evidence: { kind: "nearby", feature: "waterway=waterfall", distM: 80, atM: 300, osm: "n5" } };
  it("keeps route tags and adds nearby ones", () => expect(mergeTags([dogs], [wf])).toEqual([dogs, wf]));
  it("prefers route-tag evidence for the same tag", () => {
    const kidsTagged: TrailTag = { tag: "kid-friendly", evidence: { kind: "route-tag", key: "stroller", value: "yes" } };
    const kidsNear: TrailTag = { tag: "kid-friendly", evidence: { kind: "nearby", feature: "leisure=playground", distM: 100, atM: 0, osm: "n3" } };
    expect(mergeTags([kidsTagged], [kidsNear])).toEqual([kidsTagged]);
  });
  it("drops old nearby tags from the first list, so re-running is stable", () => expect(mergeTags([dogs, wf], [])).toEqual([dogs]));
});

describe("poisFor", () => {
  it("lists POIs within 200 m in order along the route", () => {
    const pois = poisFor(route, [point({ amenity: "toilets" }, 800, 30, "n2"), point({ amenity: "parking", name: "Car park" }, 0, -40, "n1"), point({ amenity: "toilets" }, 500, 300, "n3")]);
    expect(pois.map((p) => [p.kind, p.osm, p.name])).toEqual([["parking", "n1", "Car park"], ["toilets", "n2", undefined]]);
  });
  it("keeps one of a kind within 50 m (a car park mapped as an area and as points)", () => {
    const pois = poisFor(route, [point({ amenity: "parking" }, 100, 10, "n1"), point({ amenity: "parking" }, 130, 10, "n2"), point({ amenity: "toilets" }, 120, 10, "n3"), point({ amenity: "parking" }, 300, 10, "n4")]);
    expect(pois.map((p) => p.osm)).toEqual(["n1", "n3", "n4"]);
  });
  it("places an area POI at its middle", () => {
    const [p] = poisFor(route, [box({ amenity: "parking" }, 100, 140, 20, 60, "w8")]);
    expect(p?.kind).toBe("parking");
    expect(p?.at[1]).toBeCloseTo(-35 + 40 * M, 6);
  });
});

describe("pickSights with a shared name", () => {
  it("keeps a peak and a lookout that share a name", () => {
    const s = (kind: Sight["kind"], distM: number): Sight => ({ kind, name: "Mount Kaputar", at: [150, -30], distM, atM: 0, osm: "n1" });
    expect(pickSights([s("viewpoint", 10), s("peak", 120)]).map((x) => x.kind)).toEqual(["peak", "viewpoint"]);
  });
});

describe("pickSights", () => {
  const sight = (name: string, kind: Sight["kind"], distM: number): Sight => ({ kind, name, at: [149, -35], distM, atM: 0, osm: "n1" });
  it("keeps at most 6 within 300 m, peaks and waterfalls first, one per name", () => {
    const got = pickSights([
      sight("Lookout A", "viewpoint", 50),
      sight("Peak", "peak", 250),
      sight("Falls", "waterfall", 120),
      sight("Ruin", "historic", 30),
      sight("Lookout B", "viewpoint", 60),
      sight("Lookout C", "viewpoint", 70),
      sight("Lookout A", "viewpoint", 20),
      sight("Cave", "cave", 280),
      sight("Too far", "peak", 350),
    ]);
    expect(got.map((s) => [s.name, s.distM])).toEqual([["Falls", 120], ["Peak", 250], ["Lookout A", 20], ["Ruin", 30], ["Lookout B", 60], ["Lookout C", 70]]);
  });
});

describe("nearbyTags (review fixes)", () => {
  const ev = (tags: TrailTag[], tag: string) => tags.find((t) => t.tag === tag)?.evidence;
  const east = (m: number): Position => [149 + m * LON_M, -35];
  it("measures distance along the route correctly past the second line", () => {
    const three: Position[][] = [[east(0), east(1000)], [east(1000), east(2000)], [east(2000), east(3000)]];
    const at = (n: number): Position => [149 + 2300 * LON_M, -35 + n * M];
    const river: MappedFeature = { tags: { waterway: "river" }, osm: "w9", geometry: { type: "lines", lines: [[at(-1000), at(1000)]] } };
    const got = ev(nearbyTags(three, three[0]?.[0] as Position, [river]), "river");
    if (got?.kind !== "nearby") throw new Error("expected nearby");
    expect(Math.abs(got.atM - 2300)).toBeLessThanOrEqual(100);
  });
  it("finds a lake whose shore runs alongside the route, far from any corner", () => {
    const got = ev(nearbyTags(route, start, [box({ natural: "water", water: "lake" }, -1000, 2000, 150, 1500)]), "lake");
    expect(got).toMatchObject({ kind: "nearby", feature: "water=lake" });
    if (got?.kind !== "nearby") throw new Error("expected nearby");
    expect(Math.abs(got.distM - 150)).toBeLessThanOrEqual(5);
  });
  it("weights forest by distance: three 1 m bits inside a wood don't make a 1 km trail a forest walk", () => {
    const bit = (m: number): Position[] => [[149.03 + m * LON_M, -35], [149.03 + (m + 1) * LON_M, -35]];
    const lines = [...route, bit(0), bit(10), bit(20)];
    expect(nearbyTags(lines, start, [box({ natural: "wood" }, 2600, 2800, -50, 50)])).toEqual([]);
  });
});
