import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { autoOn, canDownload, downloadOf, type Entry, entries, mayAutoDownload, publish, setAutoOn, subscribe } from "./index-store";

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1";
const ANDROID = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36";
const blocked = () => { throw new DOMException("blocked", "SecurityError"); };

let kept: Map<string, string>;
let win: EventTarget & { matchMedia: () => { matches: boolean } };
const phone = (userAgent: string, more: object = {}) => vi.stubGlobal("navigator", { userAgent, maxTouchPoints: 5, serviceWorker: {}, locks: {}, ...more });

beforeEach(() => {
  kept = new Map();
  win = Object.assign(new EventTarget(), { matchMedia: () => ({ matches: false }) });
  vi.stubGlobal("window", win);
  vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v), removeItem: (k: string) => kept.delete(k) });
  vi.stubGlobal("indexedDB", {});
  vi.stubGlobal("caches", {});
  phone(ANDROID);
});
afterEach(() => vi.unstubAllGlobals());

const one: Entry = { osmId: 1, slug: "a-1", state: "downloading" };
const two: Entry = { osmId: 2, slug: "b-2", state: "ready", bytes: 3_100_000 };

describe("the quick index", () => {
  it("is empty until something is published, then holds it", () => {
    expect(entries()).toEqual([]);
    publish([one, two]);
    expect(entries()).toEqual([one, two]);
    expect(downloadOf("b-2")).toEqual(two);
    expect(downloadOf("c-3")).toBeUndefined();
  });

  it("gives the running download its percentage", () => {
    publish([one, two], { osmId: 1, percent: 40 });
    expect(downloadOf("a-1")).toEqual({ ...one, percent: 40 });
    expect(downloadOf("b-2")).toEqual(two);
  });

  it("keeps the percentage when another tab publishes without one, until that download stops", () => {
    publish([one, two], { osmId: 1, percent: 40 });
    publish([one, two, { osmId: 3, slug: "c-3", state: "waiting" }]);
    expect(downloadOf("a-1")?.percent).toBe(40);
    publish([{ ...one, state: "ready" }, two]);
    expect(downloadOf("a-1")).toEqual({ ...one, state: "ready" });
  });

  it("tells this tab and, through the storage event, the others", () => {
    const heard = vi.fn();
    const stop = subscribe(heard);
    publish([one]);
    expect(heard).toHaveBeenCalledTimes(1);
    win.dispatchEvent(Object.assign(new Event("storage"), { key: "ta-downloads" }));
    win.dispatchEvent(Object.assign(new Event("storage"), { key: "something-else" }));
    expect(heard).toHaveBeenCalledTimes(2);
    stop();
    publish([two]);
    expect(heard).toHaveBeenCalledTimes(2);
  });

  it("ignores what it can't read, one entry at a time", () => {
    kept.set("ta-downloads", "{");
    expect(entries()).toEqual([]);
    kept.set("ta-downloads", JSON.stringify({ all: [two, null, { osmId: "1" }, { ...one, state: "exploded" }] }));
    expect(entries()).toEqual([two]);
    kept.set("ta-downloads", "[]");
    expect(entries()).toEqual([]);
  });

  it("is empty, not an error, when storage is blocked", () => {
    vi.stubGlobal("localStorage", { getItem: blocked, setItem: blocked, removeItem: blocked });
    expect(() => publish([one])).not.toThrow();
    expect(entries()).toEqual([]);
    expect(() => setAutoOn(false)).not.toThrow();
    expect(autoOn()).toBe(true);
  });
});

describe("canDownload", () => {
  it("needs a service worker, a database, caches, locks and storage that can be written", () => {
    expect(canDownload()).toBe(true);
    for (const missing of ["serviceWorker", "locks"]) {
      phone(ANDROID, { [missing]: undefined });
      expect(canDownload()).toBe(false);
    }
    phone(ANDROID);
    for (const missing of ["indexedDB", "caches", "window"]) {
      const had = (globalThis as Record<string, unknown>)[missing];
      vi.stubGlobal(missing, undefined);
      expect(canDownload()).toBe(false);
      vi.stubGlobal(missing, had);
    }
    expect(canDownload()).toBe(true);
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: blocked, removeItem: () => {} });
    expect(canDownload()).toBe(false);
  });
});

describe("mayAutoDownload", () => {
  it("is on by default, for saving and starting", () => {
    expect(mayAutoDownload("save")).toBe(true);
    expect(mayAutoDownload("start")).toBe(true);
  });
  it("in an iPhone browser, only starting a trail downloads it", () => {
    phone(IPHONE);
    expect(mayAutoDownload("save")).toBe(false);
    expect(mayAutoDownload("start")).toBe(true);
  });
  it("is off with the setting off, until it's on again", () => {
    setAutoOn(false);
    expect(autoOn()).toBe(false);
    expect(mayAutoDownload("save")).toBe(false);
    expect(mayAutoDownload("start")).toBe(false);
    setAutoOn(true);
    expect(mayAutoDownload("save")).toBe(true);
  });
  it("is off with Data Saver", () => {
    phone(ANDROID, { connection: { saveData: true } });
    expect(mayAutoDownload("save")).toBe(false);
    expect(mayAutoDownload("start")).toBe(false);
  });
  it("is off where downloads can't work", () => {
    phone(ANDROID, { serviceWorker: undefined });
    expect(mayAutoDownload("start")).toBe(false);
  });
});
