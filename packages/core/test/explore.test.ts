import { describe, expect, it } from "vitest";
import {
  activeCount,
  chipsWithData,
  type ExploreTrail,
  type Filters,
  filterParams,
  matches,
  NO_FILTERS,
  parseFilters,
  sortTrails,
} from "../src/explore";
import { exploreTrail } from "../src/explore-trail";
import { distanceM, type Position } from "../src/geo";
import { firstSeenMs, type Trail } from "../src/trail";

const from: Position = [149.13, -35.28];

const trail = (over: Partial<Trail> = {}): Trail => ({
  id: "0193b0c2-8000-7000-8000-000000000000",
  slug: "t-1",
  osmId: 1,
  name: "Test Walk",
  family: "foot",
  lengthM: 1000,
  start: from,
  bbox: [149, -35.3, 149.2, -35.2],
  lines: [[from, [149.14, -35.28]]],
  ...over,
});

const et = (over: Partial<ExploreTrail> = {}): ExploreTrail => ({
  slug: "a",
  name: "A",
  family: "foot",
  lengthM: 5000,
  tags: [],
  surfaces: [],
  start: from,
  bbox: [149, -35.3, 149.2, -35.2],
  firstSeenMs: 0,
  ...over,
});

/** A start this many km east of `from`. */
const east = (km: number): Position => {
  const p: Position = [from[0] + km / 91, from[1]];
  return p;
};

describe("firstSeenMs", () => {
  it("reads the UUIDv7 timestamp", () => expect(firstSeenMs("0193b0c2-8000-7000-8000-000000000000")).toBe(0x0193b0c28000));
});

describe("exploreTrail", () => {
  it("keeps the surface covering at least half the route", () => {
    expect(exploreTrail(trail({ surface: [["gravel", 0, 600], ["dirt", 600, 1000]] })).surfaces).toEqual(["gravel"]);
  });
  it("keeps both surfaces when each covers exactly half", () => {
    expect(exploreTrail(trail({ surface: [["sealed", 0, 500], ["gravel", 500, 1000]] })).surfaces).toEqual(["sealed", "gravel"]);
  });
  it("has no surface when none covers half, or when it's unknown", () => {
    expect(exploreTrail(trail({ surface: [["gravel", 0, 400], ["dirt", 400, 700], ["unknown", 700, 1000]] })).surfaces).toEqual([]);
    expect(exploreTrail(trail({ surface: [["unknown", 0, 1000]] })).surfaces).toEqual([]);
  });
  it("keeps tag names, time, route type and first-seen time", () => {
    const out = exploreTrail(
      trail({ tags: [{ tag: "waterfall", evidence: { kind: "nearby", feature: "waterfall", distM: 80, atM: 300, osm: "n1" } }], stats: { gainM: 120, lossM: 120, minM: 500, maxM: 620, routeType: "loop", profile: [500, 620] } }),
      { difficulty: "easy", timeS: 1800 },
    );
    expect(out).toMatchObject({ tags: ["waterfall"], timeS: 1800, routeType: "loop", gainM: 120, difficulty: "easy", firstSeenMs: 0x0193b0c28000 });
  });
});

describe("matches", () => {
  const f = (over: Partial<Filters>): Filters => ({ ...NO_FILTERS, ...over });
  it("matches everything with no filters", () => expect(matches(et(), NO_FILTERS, from)).toBe(true));
  it("never matches a time band without a time", () => {
    expect(matches(et(), f({ time: "under1" }), from)).toBe(false);
    expect(matches(et({ timeS: 3000 }), f({ time: "under1" }), from)).toBe(true);
    expect(matches(et({ timeS: 3600 }), f({ time: "1to3" }), from)).toBe(true);
    expect(matches(et({ timeS: 10801 }), f({ time: "over3" }), from)).toBe(true);
  });
  it("never matches a route type without stats", () => {
    expect(matches(et(), f({ route: "loop" }), from)).toBe(false);
    expect(matches(et({ routeType: "loop" }), f({ route: "loop" }), from)).toBe(true);
  });
  it("needs every feature", () => {
    expect(matches(et({ tags: ["waterfall"] }), f({ feat: ["waterfall", "views"] }), from)).toBe(false);
    expect(matches(et({ tags: ["waterfall", "views"] }), f({ feat: ["waterfall", "views"] }), from)).toBe(true);
  });
  it("matches dogs only where tagged as allowed", () => {
    const dogs = f({ suit: ["dogs"] });
    expect(matches(et({ tags: ["dogs-leashed"] }), dogs, from)).toBe(true);
    expect(matches(et({ tags: ["dogs-allowed"] }), dogs, from)).toBe(true);
    expect(matches(et({ tags: ["dogs-not-allowed"] }), dogs, from)).toBe(false);
    expect(matches(et(), dogs, from)).toBe(false);
  });
  it("matches any chosen surface", () => {
    expect(matches(et({ surfaces: ["gravel"] }), f({ surf: ["sealed", "gravel"] }), from)).toBe(true);
    expect(matches(et({ surfaces: ["dirt"] }), f({ surf: ["sealed", "gravel"] }), from)).toBe(false);
    expect(matches(et(), f({ surf: ["sealed"] }), from)).toBe(false);
  });
  it("keeps starts within the chosen distance", () => {
    expect(distanceM(from, east(9))).toBeLessThan(10_000);
    expect(matches(et({ start: east(9) }), f({ within: 10 }), from)).toBe(true);
    expect(matches(et({ start: east(11) }), f({ within: 10 }), from)).toBe(false);
  });
  it("applies the length, climb, family and difficulty filters", () => {
    expect(matches(et({ lengthM: 4000 }), f({ len: "short" }), from)).toBe(true);
    expect(matches(et({ lengthM: 4000 }), f({ len: "long" }), from)).toBe(false);
    expect(matches(et(), f({ climb: "low" }), from)).toBe(false); // no climb data
    expect(matches(et({ gainM: 350 }), f({ climb: "high" }), from)).toBe(true);
    expect(matches(et({ family: "bike" }), f({ fam: "foot" }), from)).toBe(false);
    expect(matches(et({ difficulty: "hard" }), f({ diff: "hard" }), from)).toBe(true);
  });
  it("hides closed trails only when asked and only those core lists as closed", () => {
    const closed = new Set(["a"]);
    expect(matches(et({ slug: "a" }), NO_FILTERS, from, closed)).toBe(true);
    expect(matches(et({ slug: "a" }), f({ hideClosed: true }), from, closed)).toBe(false);
    expect(matches(et({ slug: "b" }), f({ hideClosed: true }), from, closed)).toBe(true);
  });
  it("hides nothing for closures while they aren't known (the chip is off then, and Explore says why)", () => {
    expect(matches(et({ slug: "a" }), f({ hideClosed: true }), from)).toBe(true);
  });
});

describe("parseFilters and filterParams", () => {
  it("ignores unknown values and round-trips", () => {
    const { filters, sort } = parseFilters(new URLSearchParams("feat=waterfall,bogus&within=7&time=1to3&sort=newest&len=short"));
    expect(filters).toEqual({ ...NO_FILTERS, feat: ["waterfall"], time: "1to3", len: "short" });
    expect(sort).toBe("newest");
    expect(parseFilters(filterParams(filters, "newest"))).toEqual({ filters, sort: "newest" });
  });
  it("leaves out the default sort and empty lists", () => {
    expect(filterParams(NO_FILTERS, "closest").toString()).toBe("");
    expect(filterParams({ ...NO_FILTERS, feat: ["views", "lake"] }, "closest").toString()).toBe("feat=views%2Clake");
  });
  it("ignores values repeated or of the wrong shape", () => {
    expect(parseFilters(new URLSearchParams("fam=foot&fam=bike&within=25.0&diff=EASY")).filters).toEqual({ ...NO_FILTERS, fam: "foot", within: 25 });
  });
  it("keeps Hide fully closed trails as open=1", () => {
    const hide = { ...NO_FILTERS, hideClosed: true };
    expect(filterParams(hide, "closest").toString()).toBe("open=1");
    expect(parseFilters(new URLSearchParams("open=1")).filters).toEqual(hide);
    expect(parseFilters(new URLSearchParams("open=yes")).filters).toEqual(NO_FILTERS);
  });
  it("ignores an unknown sort", () => expect(parseFilters(new URLSearchParams("sort=rating")).sort).toBeUndefined());
});

describe("sortTrails", () => {
  const a = et({ slug: "a", firstSeenMs: 1, gainM: 50, start: east(5) });
  const b = et({ slug: "b", firstSeenMs: 3, start: east(1) });
  const c = et({ slug: "c", firstSeenMs: 2, gainM: 400, start: east(9) });
  const slugs = (l: ExploreTrail[]) => l.map((x) => x.slug);
  it("sorts newest first", () => expect(slugs(sortTrails([a, b, c], "newest", from))).toEqual(["b", "c", "a"]));
  it("puts trails without climb data last", () => {
    expect(slugs(sortTrails([a, b, c], "steepest", from))).toEqual(["c", "a", "b"]);
    expect(slugs(sortTrails([a, b, c], "flattest", from))).toEqual(["a", "c", "b"]);
  });
  it("sorts by relevance, then closest", () => {
    expect(slugs(sortTrails([a, b, c], "relevant", from, new Map([["a", 2], ["b", 1], ["c", 2]])))).toEqual(["a", "c", "b"]);
  });
  it("sorts closest from the chosen place", () => expect(slugs(sortTrails([a, b, c], "closest", east(9)))).toEqual(["c", "a", "b"]));
});

describe("chipsWithData and activeCount", () => {
  it("offers only chips some trail matches", () => {
    expect(chipsWithData([et({ tags: ["views"] })])).toEqual({ feat: ["views"], suit: [], surf: [], rated: false });
    expect(chipsWithData([et({ tags: ["dogs-leashed", "kid-friendly"], surfaces: ["dirt"] })])).toEqual({ feat: [], suit: ["dogs", "kids"], surf: ["dirt"], rated: false });
    expect(chipsWithData([et({ tags: ["wildlife"], rating: { avg: 4, count: 3 } })])).toMatchObject({ feat: ["wildlife"], rated: true });
  });
  it("counts the chips chosen in the filters sheet", () => {
    expect(activeCount(NO_FILTERS)).toBe(0);
    expect(activeCount({ ...NO_FILTERS, len: "short", feat: ["views", "lake"], within: 25 })).toBe(3);
    expect(activeCount({ ...NO_FILTERS, hideClosed: true })).toBe(1);
  });
});
