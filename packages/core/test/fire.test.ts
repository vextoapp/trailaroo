import { describe, expect, it } from "vitest";
import { districtsFor, districtsForCouncil, FIRE_DISTRICT_COUNCILS, FIRE_DISTRICTS, parseFireFeed, sameDistricts } from "../src/fire";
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

describe("parseFireFeed", () => {
  const xml = `<?xml version="1.0"?><FireDangerMap>
    <District><Name>Far Western</Name><RegionNumber>21</RegionNumber><Councils>Bourke; Cobar</Councils></District>
    <District><Name>ACT</Name><RegionNumber>8</RegionNumber></District>
    <District><Name>Test &amp; Co</Name><Councils>Smith &amp; Jones</Councils></District>
  </FireDangerMap>`;
  it("reads districts and their councils, decoding entities", () =>
    expect(parseFireFeed(xml)).toEqual({ "Far Western": ["Bourke", "Cobar"], ACT: [], "Test & Co": ["Smith & Jones"] }));
  it("returns undefined for a page that isn't the feed", () => expect(parseFireFeed("<html><body>Down for maintenance</body></html>")).toBeUndefined());
});

describe("sameDistricts", () => {
  it("ignores the order of districts and councils", () =>
    expect(sameDistricts({ A: ["x", "y"], B: [] }, { B: [], A: ["y", "x"] })).toBe(true));
  it("sees a moved council", () => expect(sameDistricts({ A: ["x"], B: ["y"] }, { A: ["x", "y"], B: [] })).toBe(false));
  it("sees a new district", () => expect(sameDistricts({ A: [] }, { A: [], B: [] })).toBe(false));
});

describe("districtsForCouncil with inherited object keys", () => {
  it("doesn't match constructor or toString", () => {
    expect(districtsForCouncil("constructor")).toEqual([]);
    expect(districtsForCouncil("toString")).toEqual([]);
  });
});
