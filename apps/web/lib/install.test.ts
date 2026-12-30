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

describe("onInstallable", () => {
  /** What Chrome sends when the app can be installed. */
  const offer = () => Object.assign(new Event("beforeinstallprompt", { cancelable: true }), { prompt: vi.fn(async () => ({ outcome: "accepted" })) });
  async function load() {
    vi.resetModules();
    const win = new EventTarget();
    vi.stubGlobal("window", win);
    return { win, ...(await import("./install")) };
  }

  it("holds an offer made before anyone asked, and keeps the browser's own from showing", async () => {
    const { win, onInstallable } = await load();
    const event = offer();
    win.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    const heard = vi.fn();
    onInstallable(heard);
    expect(heard).toHaveBeenCalledOnce();
    await heard.mock.calls[0]?.[0]();
    expect(event.prompt).toHaveBeenCalledOnce();
  });
  it("says so when the offer comes later, until it's told to stop", async () => {
    const { win, onInstallable } = await load();
    const heard = vi.fn();
    const stop = onInstallable(heard);
    expect(heard).not.toHaveBeenCalled();
    win.dispatchEvent(offer());
    expect(heard).toHaveBeenCalledOnce();
    stop();
    win.dispatchEvent(offer());
    expect(heard).toHaveBeenCalledOnce();
  });
  it("uses each offer once, and forgets it once the app is installed", async () => {
    const { win, onInstallable } = await load();
    const event = offer();
    const heard = vi.fn();
    win.dispatchEvent(event);
    onInstallable(heard)();
    const prompt = heard.mock.calls[0]?.[0];
    await prompt();
    await prompt();
    expect(event.prompt).toHaveBeenCalledOnce();
    win.dispatchEvent(offer());
    win.dispatchEvent(new Event("appinstalled"));
    const later = vi.fn();
    onInstallable(later);
    expect(later).not.toHaveBeenCalled();
  });
  it("takes the offer back from those who have it once the app is installed", async () => {
    const { win, onInstallable } = await load();
    const heard = vi.fn();
    onInstallable(heard);
    win.dispatchEvent(offer());
    win.dispatchEvent(new Event("appinstalled"));
    expect(heard).toHaveBeenCalledTimes(2);
    expect(heard.mock.calls[1]?.[0]).toBeUndefined();
  });
});
