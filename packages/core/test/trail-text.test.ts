import { describe, expect, it } from "vitest";
import type { Place } from "../src/places";
import type { Trail } from "../src/trail";
import { describeTrail, evidenceText, nearestTown, routeInWords, untaggedNote } from "../src/trail-text";

const base: Trail = {
  id: "01900000-0000-7000-8000-000000000000",
  slug: "a-1",
  osmId: 1,
  name: "A",
  family: "foot",
  lengthM: 2400,
  start: [149.1234567, -35.2812345],
  bbox: [149, -36, 150, -35],
  lines: [[[149, -35], [149.01, -35.01]]],
};

// 25 steps of 96 m, so windows are 192 m. Only steps 12 to 14 climb: 25 m over 192 m is 13%, from 1152 m to 1344 m.
const profile = Array.from({ length: 26 }, (_, i) => (i < 14 ? 600 : 625));

const full: Trail = {
  ...base,
  park: "Namadgi National Park",
  stats: { gainM: 260, lossM: 260, minM: 600, maxM: 625, routeType: "loop", profile },
  surface: [["gravel", 0, 1500], ["dirt", 1500, 2400]],
  sights: [
    { kind: "waterfall", name: "Bridal Falls", at: [149, -35], distM: 10, atM: 1800, osm: "n2" },
    { kind: "peak", name: "Mt Ainslie", at: [149, -35], distM: 10, atM: 200, osm: "n1" },
  ],
};
const town = { name: "Tharwa", distM: 12300 };

describe("describeTrail", () => {
  it("writes the five sentences in order", () => {
    expect(describeTrail(full, town)).toBe(
      "A loop walk of 2.4 km in Namadgi National Park, climbing 260 m. Mostly gravel. " +
        "The steepest stretch is up to 13%, around 1.2 km along. " +
        "It passes Mt Ainslie and Bridal Falls. The nearest town is Tharwa, 12 km away.",
    );
  });
  it("is one clean sentence with no data", () => {
    const s = describeTrail(base);
    expect(s).toBe("A walk of 2.4 km.");
    expect(s).not.toMatch(/undefined|\{/);
  });
  it("calls bike routes rides and drops the park when there is none", () => {
    const s = describeTrail({ ...full, family: "bike", park: undefined, surface: undefined, sights: undefined });
    expect(s.startsWith("A loop ride of 2.4 km, climbing 260 m.")).toBe(true);
  });
});

describe("describeTrail fixes", () => {
  const stats = full.stats as NonNullable<Trail["stats"]>;
  it("leaves out the climb when it rounds to 0 m", () => {
    expect(describeTrail({ ...base, stats: { ...stats, gainM: 0 } })).toContain("A loop walk of 2.4 km.");
    expect(describeTrail({ ...base, stats: { ...stats, gainM: 0.4 } })).not.toContain("climbing");
    expect(describeTrail({ ...base, stats: { ...stats, gainM: 1 } })).toContain("climbing 1 m");
  });
  it("words a steep descent neutrally", () => {
    const down = profile.map((e) => 1225 - e);
    const s = describeTrail({ ...base, stats: { ...stats, profile: down } });
    expect(s).toContain("The steepest stretch is up to 13%, around 1.2 km along.");
    expect(s).not.toContain("climbs");
  });
  it("names the top 3 ranked sights, in route order", () => {
    const sight = (name: string, atM: number, osm: string) => ({ kind: "peak" as const, name, at: [149, -35] as [number, number], distM: 5, atM, osm });
    const s = describeTrail({ ...base, sights: [sight("D", 900, "n4"), sight("A", 1000, "n1"), sight("B", 100, "n2"), sight("C", 50, "n3")] });
    expect(s).toContain("It passes B, D and A.");
  });
});

describe("nearestTown", () => {
  const places: Place[] = [
    ["Mt Ainslie", "peak", 149.1234, -35.2813],
    ["Namadgi", "park", 149.1234, -35.2813],
    ["Far Town", "place", 150.5, -35.28],
    ["Tharwa", "place", 149.0, -35.5],
    ["Nearer", "place", 149.13, -35.29],
  ];
  it("picks the nearest place within 50 km and ignores other kinds", () => {
    expect(nearestTown(base.start, places)?.name).toBe("Nearer");
    expect(nearestTown(base.start, places.slice(0, 3))).toBeUndefined();
  });
});

describe("routeInWords", () => {
  const trail: Trail = {
    ...full,
    pois: [{ kind: "parking", at: [149, -35], atM: 300, osm: "n9" }, { kind: "viewpoint", at: [149, -35], atM: 200, osm: "n1" }],
  };
  it("orders sights and POIs by distance, with the start first and a loop end", () => {
    const lines = routeInWords(trail);
    expect(lines[0]).toBe("Start: -35.2812, 149.1235");
    expect(lines.indexOf("Peak: Mt Ainslie, at 200 m")).toBeLessThan(lines.indexOf("Parking at 300 m"));
    expect(lines.filter((l) => l.includes("Viewpoint"))).toEqual([]); // same osm as the peak: shown once, as the sight
    expect(lines).toContain("Steep from 1.2 km to 1.3 km, up to 13%");
    expect(lines.at(-1)).toBe("Back at the start");
  });
  it("reports each steep stretch's own top grade, not a neighbour's shared boundary", () => {
    const profile = Array.from({ length: 120 }, (_, i) => [0, 12, 42][i] ?? 42);
    const l = routeInWords({ ...base, lengthM: 11_960, stats: { gainM: 42, lossM: 0, minM: 0, maxM: 42, routeType: "one-way", profile } });
    expect(l.filter((x) => x.includes("Steep from"))).toEqual(["Steep from 0 m to 100 m, up to 12%", "Steep from 100 m to 200 m, up to 30%"]);
  });
  it("ends a one-way route with its length", () => {
    const l = routeInWords({ ...base, stats: { gainM: 0, lossM: 0, minM: 600, maxM: 600, routeType: "one-way", profile: [600, 600] } });
    expect(l.at(-1)).toBe("End of the mapped route at 2.4 km");
  });
});

describe("evidenceText", () => {
  it("covers each evidence kind", () => {
    expect(evidenceText({ tag: "dogs-allowed", evidence: { kind: "route-tag", key: "dog", value: "yes" } }, 2400)).toBe("Tagged on the route in OpenStreetMap");
    expect(evidenceText({ tag: "dogs-not-allowed", evidence: { kind: "route-tag", key: "dog", value: "no", part: true } }, 2400)).toBe("Tagged on part of the route in OpenStreetMap");
    expect(evidenceText({ tag: "views", evidence: { kind: "nearby", feature: "tourism=viewpoint", distM: 120, atM: 1500, osm: "n1" } }, 2400)).toBe("Mapped in OpenStreetMap 120 m from the route, at 1.5 km");
    expect(evidenceText({ tag: "forest", evidence: { kind: "inside", feature: "natural=wood", share: 0.5 } }, 2400)).toBe("The route passes through mapped woodland for 1.2 km");
    expect(evidenceText({ tag: "forest", evidence: { kind: "inside", feature: "landuse=scrub_land", share: 0.5 } }, 2400)).toBe("The route passes through mapped landuse=scrub land for 1.2 km");
  });
});

describe("untaggedNote", () => {
  const dog = { tag: "dogs-allowed", evidence: { kind: "route-tag", key: "dog", value: "yes" } } as const;
  it("names what is untagged", () => {
    expect(untaggedNote([dog])).toBe("Kid-friendly and wheelchair access aren't tagged for this trail, so we don't say either way.");
  });
  it("is singular for a single missing item", () => {
    const e = { kind: "route-tag", key: "x", value: "yes" } as const;
    expect(untaggedNote([dog, { tag: "kid-friendly", evidence: e }])).toBe("Wheelchair access isn't tagged for this trail, so we don't say either way.");
  });
  it("is undefined when all three are tagged", () => {
    const e = { kind: "route-tag", key: "x", value: "yes" } as const;
    expect(untaggedNote([dog, { tag: "kid-friendly", evidence: e }, { tag: "wheelchair", evidence: e }])).toBeUndefined();
  });
});
