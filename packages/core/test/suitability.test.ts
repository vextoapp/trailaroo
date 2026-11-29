import { describe, expect, it } from "vitest";
import { routeTagTags } from "../src/suitability";

describe("routeTagTags", () => {
  it("takes the dog rule from the route relation", () => {
    expect(routeTagTags({ dog: "leashed" }, [])).toEqual([{ tag: "dogs-leashed", evidence: { kind: "route-tag", key: "dog", value: "leashed" } }]);
  });
  it("marks dogs not allowed on part of the route when any way says no (mixed dog tags)", () => {
    expect(routeTagTags({}, [{ dog: "yes" }, { dog: "no" }, {}])).toEqual([
      { tag: "dogs-not-allowed", evidence: { kind: "route-tag", key: "dog", value: "no", part: true } },
    ]);
  });
  it("allows dogs only when every way says so", () => {
    expect(routeTagTags({}, [{ dog: "yes" }, { dog: "yes" }])).toEqual([{ tag: "dogs-allowed", evidence: { kind: "route-tag", key: "dog", value: "yes" } }]);
    expect(routeTagTags({}, [{ dog: "yes" }, { dog: "leashed" }])).toEqual([{ tag: "dogs-leashed", evidence: { kind: "route-tag", key: "dog", value: "leashed" } }]);
    expect(routeTagTags({}, [{ dog: "yes" }, {}])).toEqual([]);
  });
  it("tags wheelchair and kid-friendly from wheelchair=yes, not limited", () => {
    const ev = { kind: "route-tag", key: "wheelchair", value: "yes" };
    expect(routeTagTags({ wheelchair: "yes" }, [])).toEqual([{ tag: "wheelchair", evidence: ev }, { tag: "kid-friendly", evidence: ev }]);
    expect(routeTagTags({ wheelchair: "limited" }, [])).toEqual([]);
    expect(routeTagTags({}, [{ wheelchair: "yes" }, { wheelchair: "yes" }]).map((t) => t.tag)).toEqual(["wheelchair", "kid-friendly"]);
  });
  it("tags kid-friendly from stroller=yes", () => {
    expect(routeTagTags({ stroller: "yes" }, [])).toEqual([{ tag: "kid-friendly", evidence: { kind: "route-tag", key: "stroller", value: "yes" } }]);
  });
  it("is empty without tags", () => expect(routeTagTags({}, [{}])).toEqual([]));
});

describe("routeTagTags with inherited object keys", () => {
  it("ignores dog=constructor on the route and falls back to the ways", () =>
    expect(routeTagTags({ dog: "constructor" }, [{ dog: "yes" }])).toEqual([{ tag: "dogs-allowed", evidence: { kind: "route-tag", key: "dog", value: "yes" } }]));
});
