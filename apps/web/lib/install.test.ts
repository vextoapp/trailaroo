import { afterEach, describe, expect, it, vi } from "vitest";
import { isIosBrowser } from "./install";

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1";
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15";
const ANDROID = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36";

function on(userAgent: string, o: { touch?: number; standalone?: boolean; displayMode?: boolean } = {}) {
  vi.stubGlobal("window", { matchMedia: (query: string) => ({ matches: query === "(display-mode: standalone)" && (o.displayMode ?? false) }) });
  vi.stubGlobal("navigator", { userAgent, maxTouchPoints: o.touch ?? 0, standalone: o.standalone });
  return isIosBrowser();
}
afterEach(() => vi.unstubAllGlobals());

describe("isIosBrowser", () => {
  it("is true in a browser on an iPhone, and on an iPad that says it's a Mac", () => {
    expect(on(IPHONE, { touch: 5 })).toBe(true);
    expect(on(MAC, { touch: 5 })).toBe(true);
  });
  it("is false in the installed app", () => {
    expect(on(IPHONE, { touch: 5, standalone: true })).toBe(false);
    expect(on(IPHONE, { touch: 5, displayMode: true })).toBe(false);
  });
  it("is false on a Mac, on Android and on the server", () => {
    expect(on(MAC)).toBe(false);
    expect(on(ANDROID, { touch: 5 })).toBe(false);
    vi.unstubAllGlobals();
    expect(isIosBrowser()).toBe(false);
  });
});
