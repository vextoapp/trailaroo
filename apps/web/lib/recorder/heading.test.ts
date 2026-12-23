import { ACTIVE_REGION } from "@trailaroo/core/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { watchHeading } from "./heading";

let win: EventTarget;
/** A reading of `deg` clockwise from magnetic north, as Chrome gives it. */
const turn = (deg: number) => win.dispatchEvent(Object.assign(new Event("deviceorientationabsolute"), { absolute: true, alpha: (360 - deg) % 360 }));
beforeEach(() => {
  vi.useFakeTimers();
  win = new EventTarget();
  vi.stubGlobal("window", win);
  vi.stubGlobal("screen", {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("watchHeading", () => {
  it("gives the heading from true north: the phone's compass points to magnetic north, east of it here", () => {
    const on = vi.fn();
    watchHeading(on);
    turn(100);
    expect(on.mock.lastCall?.[0]).toBeCloseTo(100 + ACTIVE_REGION.declinationDeg);
    win.dispatchEvent(Object.assign(new Event("deviceorientation"), { webkitCompassHeading: 355 }));
    vi.advanceTimersByTime(500);
    expect(on.mock.lastCall?.[0]).toBeCloseTo(355 + ACTIVE_REGION.declinationDeg - 360);
  });
  it("passes on at most two a second, and always the last one", () => {
    const on = vi.fn();
    const stop = watchHeading(on);
    for (let i = 0; i < 60; i++) {
      turn(i * 5);
      vi.advanceTimersByTime(1000 / 60);
    }
    expect(on.mock.calls.length).toBeLessThanOrEqual(2);
    vi.advanceTimersByTime(500);
    expect(on.mock.lastCall?.[0]).toBeCloseTo(295 + ACTIVE_REGION.declinationDeg);
    turn(100);
    stop();
    const n = on.mock.calls.length;
    vi.advanceTimersByTime(1000);
    expect(on).toHaveBeenCalledTimes(n);
  });
});
