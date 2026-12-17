import { describe, expect, it } from "vitest";
import { hoursLeft } from "./battery";

const MIN = 60_000;

describe("hoursLeft", () => {
  it("says nothing before 10 minutes of readings", () => {
    expect(hoursLeft([{ t: 0, level: 0.8 }, { t: 9 * MIN, level: 0.79 }])).toBeNull();
  });
  it("says nothing when the battery hasn't fallen", () => {
    expect(hoursLeft([{ t: 0, level: 0.8 }, { t: 30 * MIN, level: 0.8 }])).toBeNull();
  });
  it("projects the fall so far", () => {
    // 10 points in 1 hour, 50 points left: 5 hours.
    expect(hoursLeft([{ t: 0, level: 0.6 }, { t: 60 * MIN, level: 0.5 }])).toBeCloseTo(5);
  });
});
