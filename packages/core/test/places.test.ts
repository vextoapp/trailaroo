import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { distanceM } from "../src/geo";
import { dedupePlaces, type Place, placeFileSchema, placeKind } from "../src/places";

describe("placeKind", () => {
  it.each([
    [{ place: "city", name: "Canberra" }, "place"],
    [{ place: "suburb", name: "Braddon" }, "place"],
    [{ place: "village", name: "Tharwa" }, "place"],
    [{ place: "hamlet", name: "Somewhere" }, undefined],
    [{ natural: "peak", name: "Mount Ainslie" }, "peak"],
    [{ natural: "peak" }, undefined],
    [{ natural: "water", water: "lake", name: "Lake Burley Griffin" }, "lake"],
    [{ natural: "water", water: "reservoir", name: "Corin Reservoir" }, "lake"],
    [{ natural: "water", water: "pond", name: "Duck Pond" }, undefined],
    [{ waterway: "waterfall", name: "Gibraltar Falls" }, "waterfall"],
    [{ tourism: "viewpoint", name: "Echo Point" }, "lookout"],
  ])("%j → %s", (tags, kind) => expect(placeKind(tags)).toBe(kind));
});

describe("placeFileSchema", () => {
  it("accepts parks with a bbox and others without", () => {
    const file = { builtAt: "2026-11-29", licence: "ODbL-1.0", places: [["Namadgi National Park", "park", 148.9, -35.6, [148.7, -35.9, 149.1, -35.3]], ["Mount Ainslie", "peak", 149.16, -35.27]] };
    expect(placeFileSchema.parse(file)).toEqual(file);
  });
  it("rejects an unknown kind", () => {
    expect(placeFileSchema.safeParse({ builtAt: "2026-11-29", licence: "ODbL-1.0", places: [["X", "shop", 1, 2]] }).success).toBe(false);
  });
});

describe("dedupePlaces", () => {
  it("drops the same name and kind within 1 km, keeping the first", () => {
    const places: Place[] = [["Mount Ainslie", "peak", 149.157, -35.27], ["Mount Ainslie", "peak", 149.158, -35.271], ["Mount Ainslie", "place", 149.158, -35.271], ["Mount Ainslie", "peak", 149.3, -35.27]];
    expect(dedupePlaces(places)).toEqual([places[0], places[2], places[3]]);
  });
});

describe("places.json", () => {
  const file = placeFileSchema.parse(JSON.parse(readFileSync(new URL("../data/places.json", import.meta.url), "utf8")));
  it("has Canberra and Namadgi National Park", () => {
    expect(file.places.some(([n, k]) => n === "Canberra" && k === "place")).toBe(true);
    expect(file.places.some(([n, k]) => n === "Namadgi National Park" && k === "park")).toBe(true);
  });
  it("has no duplicate name and kind within 1 km", () => {
    const seen = new Map<string, Place[]>();
    for (const p of file.places) {
      const key = `${p[0]}|${p[1]}`;
      const same = seen.get(key) ?? [];
      expect(same.some((q) => distanceM([q[2], q[3]], [p[2], p[3]]) < 1000)).toBe(false);
      seen.set(key, [...same, p]);
    }
  });
});
