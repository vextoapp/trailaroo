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

    it("is the phone's own time for it, so ones that come late in a bunch keep the seconds between them", () => {
      expect(times([{ now: 101_200, taken: 101_000 }, { now: 106_000, taken: 102_000 }, { now: 106_000, taken: 103_000 }, { now: 106_000, taken: 104_000 }]))
        .toEqual([101_000, 102_000, 103_000, 104_000]);
    });

    it("is when it came, for one kept from before the watch began", () => {
      expect(times([{ now: 100_300, taken: 40_000 }, { now: 101_200, taken: 101_000 }])).toEqual([100_300, 101_000]);
    });

    it("is when it came, if the phone's time for it is ahead, out of order or missing", () => {
      expect(times([{ now: 101_000, taken: 105_000 }, { now: 102_000, taken: 100_500 }, { now: 103_000, taken: Number.NaN }])).toEqual([101_000, 102_000, 103_000]);
    });
  });
});
