import { describe, expect, it } from "vitest";
import { clock, paceText, speedText } from "./format";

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
});
