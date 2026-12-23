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
  describe("held sideways", () => {
    const D = ACTIVE_REGION.declinationDeg;
    /** The first heading passed on for a reading, with the screen turned `angle` degrees counter-clockwise. */
    const heading = (angle: number, reading: object, type = "deviceorientationabsolute") => {
      vi.stubGlobal("screen", { orientation: { angle } });
      const on = vi.fn();
      const stop = watchHeading(on);
      win.dispatchEvent(Object.assign(new Event(type), { absolute: true, ...reading }));
      stop();
      return on.mock.calls[0]?.[0] as number;
    };
    it("gives the heading of the edge that's at the top, a quarter turn from the phone's own top when flat", () => {
      const flat = { alpha: 0, beta: 0, gamma: 0 };
      expect(heading(0, flat)).toBeCloseTo(D);
      expect(heading(90, flat)).toBeCloseTo(90 + D);
      expect(heading(180, flat)).toBeCloseTo(180 + D);
      expect(heading(270, flat)).toBeCloseTo(270 + D);
      expect(heading(90, { alpha: 0, beta: null, gamma: null })).toBeCloseTo(90 + D);
    });
    it("counts how the phone is tilted (W3C Device Orientation, A.2)", () => {
      expect(heading(90, { alpha: 0, beta: 60, gamma: 45 })).toBeCloseTo(49.1 + D, 1);
      expect(heading(270, { alpha: 0, beta: 60, gamma: 45 })).toBeCloseTo(229.1 + D, 1);
      expect(heading(90, { alpha: 30, beta: 60, gamma: 45 })).toBeCloseTo(19.1 + D, 1);
      // Not turned, the tilt changes nothing.
      expect(heading(0, { alpha: 0, beta: 60, gamma: 45 })).toBeCloseTo(D);
    });
    it("is right past vertical too, where the phone's own top points the other way", () => {
      // Turned face down about its right edge, which still points east.
      expect(heading(90, { alpha: 0, beta: 180, gamma: 0 })).toBeCloseTo(90 + D);
    });
    it("does the same from an iPhone's own compass heading", () => {
      expect(heading(90, { alpha: 0, beta: 60, gamma: 45, webkitCompassHeading: 100 }, "deviceorientation")).toBeCloseTo(149.1 + D, 1);
      expect(heading(90, { webkitCompassHeading: 100 }, "deviceorientation")).toBeCloseTo(190 + D);
    });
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
