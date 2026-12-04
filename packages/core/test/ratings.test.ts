import { describe, expect, it } from "vitest";
import { type ExploreTrail, matches, NO_FILTERS, parseFilters, sortTrails } from "../src/explore";
import { bayesian, communityTags } from "../src/ratings";

const base: ExploreTrail = { slug: "a", name: "A", family: "foot", lengthM: 1000, tags: [], surfaces: [], start: [149, -35], bbox: [149, -35, 149, -35], firstSeenMs: 0 };
const trail = (slug: string, rating?: { avg: number; count: number }): ExploreTrail => ({ ...base, slug, rating });

describe("bayesian", () => {
  it("ranks one 5-star review below 200 reviews averaging 4.6", () => {
    expect(bayesian(5, 1)).toBeLessThan(bayesian(4.6, 200) ?? 0);
  });
  it("gives unrated trails no score", () => {
    expect(bayesian(null, 0)).toBeUndefined();
  });
});

describe("communityTags", () => {
  it("counts a tag once per reviewer and only from 3 reviewers up", () => {
    expect(communityTags([["wildlife", "wildlife"], ["wildlife"], ["views"], ["views"]])).toEqual([]);
    expect(communityTags([["wildlife"], ["wildlife", "views"], ["wildlife"]])).toEqual([{ tag: "wildlife", count: 3 }]);
  });
});

describe("Explore ratings", () => {
  const list = [trail("none"), trail("one-five", { avg: 5, count: 1 }), trail("many", { avg: 4.6, count: 200 }), trail("lots-low", { avg: 3.9, count: 500 })];
  it("sorts Highest rated by the weighted rating, unrated last", () => {
    expect(sortTrails(list, "rated", [149, -35]).map((t) => t.slug)).toEqual(["many", "one-five", "lots-low", "none"]);
  });
  it("sorts Most reviewed by count", () => {
    expect(sortTrails(list, "reviewed", [149, -35]).map((t) => t.slug)).toEqual(["lots-low", "many", "one-five", "none"]);
  });
  it("filters by minimum rating and never matches unrated trails", () => {
    const f = { ...NO_FILTERS, rating: 4 as const };
    expect(list.filter((t) => matches(t, f, [149, -35])).map((t) => t.slug)).toEqual(["one-five", "many"]);
  });
  it("reads the rating filter and new sorts from a link, ignoring bad values", () => {
    expect(parseFilters(new URLSearchParams("rating=4.5&sort=rated"))).toMatchObject({ filters: { rating: 4.5 }, sort: "rated" });
    expect(parseFilters(new URLSearchParams("rating=2")).filters.rating).toBeUndefined();
  });
  it("uses rating to break ties in search relevance", () => {
    const scores = new Map([["one-five", 1], ["many", 1]]);
    expect(sortTrails([trail("one-five", { avg: 5, count: 1 }), trail("many", { avg: 4.6, count: 200 })], "relevant", [149, -35], scores)[0]?.slug).toBe("many");
  });
});
