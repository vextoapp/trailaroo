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

afterEach(() => vi.unstubAllGlobals());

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
});
