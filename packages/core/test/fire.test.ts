import { describe, expect, it } from "vitest";
import { districtsFor, districtsForCouncil, FIRE_DISTRICT_COUNCILS, FIRE_DISTRICTS } from "../src/fire";
import type { Position } from "../src/geo";

const square = (x: number, y: number): Position[][][] => [[[[x, y], [x + 1, y], [x + 1, y + 1], [x, y + 1], [x, y]]]];
const districts = [
  { name: "A", polygons: square(0, 0) },
  { name: "B", polygons: square(1, 0) },
];

describe("districtsFor", () => {
  it("finds the district a route is in", () => expect(districtsFor([[0.5, 0.5], [0.6, 0.5]], districts)).toEqual(["A"]));
  it("keeps both when a trail crosses a district border", () => expect(districtsFor([[1.5, 0.5], [0.5, 0.5], [0.6, 0.5]], districts)).toEqual(["A", "B"]));
  it("is empty outside every district", () => expect(districtsFor([[5, 5]], districts)).toEqual([]));
});

describe("FIRE_DISTRICTS", () => {
  it("names the districts as the RFS feed does, plus the ACT", () => {
    expect(FIRE_DISTRICTS).toHaveLength(21);
    expect(FIRE_DISTRICTS).toContain("ACT");
    expect(FIRE_DISTRICTS).toContain("Greater Sydney Region");
    expect(FIRE_DISTRICTS).toContain("Illawarra/Shoalhaven");
  });
  it("puts each council in at most one district", () => {
    const all = Object.values(FIRE_DISTRICT_COUNCILS).flat();
    expect(new Set(all).size).toBe(all.length);
  });
});

describe("districtsForCouncil", () => {
  it.each([
    ["Blue Mountains City Council", ["Greater Sydney Region"]],
    ["The Council of the Shire of Hornsby", ["Greater Sydney Region"]],
    ["The Council of the Municipality of Kiama", ["Illawarra/Shoalhaven"]],
    ["City of Canada Bay Council", ["Greater Sydney Region"]],
    ["Council of the City of Ryde", ["Greater Sydney Region"]],
    ["Queanbeyan-Palerang Regional Council", ["Southern Ranges"]],
    ["Snowy Monaro Regional Council", ["Monaro Alpine"]],
    ["Nambucca Valley Council", ["North Coast"]],
    ["Unincorporated Far West Area", ["Far Western"]],
    // Split between two districts in the feed: keep both, so the app shows the worse rating.
    ["Murrumbidgee Council", ["Northern Riverina", "Southern Riverina"]],
    ["Alpine Shire", []], // Victoria
  ])("%s → %j", (name, expected) => expect(districtsForCouncil(name)).toEqual(expected));
});
