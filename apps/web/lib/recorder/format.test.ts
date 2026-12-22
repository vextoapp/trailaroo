import { describe, expect, it } from "vitest";
import { clock, dayText, durationText, paceText, speedText, timeText } from "./format";

describe("record formats", () => {
  it("writes a clock", () => {
    expect(clock(0)).toBe("0:00");
    expect(clock(72 * 60 + 5)).toBe("1:12:05");
    expect(clock(59.9)).toBe("0:59");
    expect(clock(-3)).toBe("0:00");
  });
  it("writes pace and speed, or a dash", () => {
    expect(paceText(948)).toBe("15:48");
    expect(paceText(null)).toBe("–");
    expect(paceText(6000)).toBe("100:00");
    expect(speedText(360)).toBe("10.0");
    expect(speedText(null)).toBe("–");
  });
  it("writes a recorded time to the minute", () => {
    expect(durationText(40)).toBe("40\u00a0s");
    expect(durationText(41 * 60 + 20)).toBe("41\u00a0min");
    expect(durationText(2 * 3600 + 48 * 60)).toBe("2\u00a0h 48\u00a0min");
    expect(durationText(3600)).toBe("1\u00a0h");
  });
  it("writes the day and the time of day", () => {
    const at = Date.UTC(2026, 10, 22, 23, 34); // 10:34 am on Monday 23 November in Sydney
    expect(dayText(at, "Australia/Sydney")).toBe("Mon 23 Nov");
    expect(timeText(at, "Australia/Sydney")).toBe("10:34 am");
  });
});
