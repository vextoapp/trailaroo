import { afterEach, describe, expect, it, vi } from "vitest";
import { browserLocation, type LocationError } from "./location";

type Success = (p: unknown) => void;
type Failure = (e: unknown) => void;

function stubGeolocation() {
  const cb: { ok?: Success; fail?: Failure } = {};
  const clearWatch = vi.fn();
  const watchPosition = vi.fn((ok: Success, fail: Failure) => {
    cb.ok = ok;
    cb.fail = fail;
    return 7;
  });
  vi.stubGlobal("navigator", { geolocation: { watchPosition, clearWatch } });
  return { cb, clearWatch, watchPosition };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("browserLocation.watch", () => {
  it("turns NaN speed, heading and altitude into null and passes real numbers through unrounded", () => {
    const { cb } = stubGeolocation();
    const fixes: unknown[] = [];
    browserLocation.watch((f) => fixes.push(f), () => {});
    const coords = { longitude: 149.123456789, latitude: -35.287654321, accuracy: 4.5 };
    cb.ok?.({ coords: { ...coords, altitude: Number.NaN, speed: Number.NaN, heading: Number.NaN } });
    cb.ok?.({ coords: { ...coords, altitude: 575.25, speed: 1.4, heading: 90 } });
    cb.ok?.({ coords: { ...coords, altitude: null, speed: null, heading: null } });
    expect(fixes).toMatchObject([
      { lon: 149.123456789, lat: -35.287654321, accuracy: 4.5, ele: null, speed: null, heading: null },
      { ele: 575.25, speed: 1.4, heading: 90 },
      { ele: null, speed: null, heading: null },
    ]);
  });

  it("ignores a timeout, reports other errors, and stops on unsubscribe", () => {
    const { cb, clearWatch } = stubGeolocation();
    const errors: LocationError[] = [];
    const stop = browserLocation.watch(() => {}, (e) => errors.push(e));
    const err = (code: number) => ({ code, PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 });
    cb.fail?.(err(3));
    cb.fail?.(err(1));
    expect(errors.map((e) => e.reason)).toEqual(["denied"]);
    stop();
    expect(clearWatch).toHaveBeenCalledWith(7);
  });

  describe("when each position was taken", () => {
    /** The times given to positions that arrive at `now` and say they were taken at `taken`, for a watch begun at 100 s. */
    function times(arrivals: { now: number; taken: number }[]) {
      vi.useFakeTimers({ now: 100_000 });
      const { cb } = stubGeolocation();
      const got: number[] = [];
      browserLocation.watch((f) => got.push(f.t), () => {});
      for (const { now, taken } of arrivals) {
        vi.setSystemTime(now);
        cb.ok?.({ timestamp: taken, coords: { longitude: 149.1, latitude: -35.3, accuracy: 5, altitude: null, speed: null, heading: null } });
      }
      return got;
    }

    /** One on time, then a second apart but handed over together 10 s later. `ahead`: how far the phone's clock is ahead of GPS. */
    const bunch = (ahead: number, delay = 200) => [
      { now: 101_000 + delay, taken: 101_000 - ahead },
      ...[102_000, 103_000, 104_000].map((t) => ({ now: 111_000 + delay, taken: t - ahead })),
    ];

    it.each([
      ["the phone's clock is right", 0, 200],
      ["its clock is 10 minutes fast", 600_000, 200],
      ["its clock is 1.5 s fast", 1500, 200],
      ["its clock is 3 s slow", -3000, 200],
      ["positions always take 1.2 s to come", 0, 1200],
    ])("keeps the seconds between ones that come late in a bunch, when %s", (_when, ahead, delay) => {
      expect(times(bunch(ahead, delay))).toEqual([101_000, 102_000, 103_000, 104_000].map((t) => t + delay));
    });

    it("is when it came, for one kept from before the watch began, and the next ones aren't held back by it", () => {
      expect(times([{ now: 100_300, taken: 40_000 }, { now: 101_200, taken: 101_000 }, { now: 102_200, taken: 102_000 }])).toEqual([100_300, 101_200, 102_200]);
    });

    it("is when it came, if the phone's time for it is missing", () => {
      expect(times([{ now: 101_000, taken: 100_900 }, { now: 102_000, taken: Number.NaN }])).toEqual([101_000, 102_000]);
    });

    // A time that isn't later than the last one's is how the recorder knows to drop a position.
    it.each([
      ["repeated", [101_000, 102_000, 102_000, 103_000, 104_000], [101_000, 102_000, 102_000, 103_000, 104_000]],
      ["repeated from before the bunch", [101_000, 101_000, 102_000, 103_000], [101_000, 101_000, 102_000, 103_000]],
      ["out of order", [101_000, 102_000, 103_000, 102_500, 104_000], [101_000, 102_000, 103_000, 103_000, 104_000]],
    ])("costs only that position when one in a late bunch is %s", (_what, taken, expected) => {
      expect(times(taken.map((t, i) => ({ now: i ? 130_000 : 101_000, taken: t })))).toEqual(expected);
    });

    it("is when it came, on a phone that keeps giving the same time", () => {
      expect(times([1, 2, 3, 4, 5].map((i) => ({ now: 100_000 + i * 1000, taken: 50_000 })))).toEqual([101_000, 101_000, 103_000, 104_000, 105_000]);
    });
  });
});
