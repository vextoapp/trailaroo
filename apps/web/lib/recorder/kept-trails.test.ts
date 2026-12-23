import { FOLLOW_TRAIL_KEY } from "@trailaroo/core/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type KeptTrail, keepTrail, keptTrail } from "./kept-trails";

const store = new Map<string, string>();
/** The most characters the phone can keep. */
let room = Infinity;
const trail = (slug: string, extra: Partial<KeptTrail> = {}): KeptTrail => ({ slug, name: slug.toUpperCase(), lines: [[[149, -35], [149.01, -35]]], lengthM: 900, start: [149, -35], stats: { routeType: "loop" }, ...extra });
const slugs = () => (JSON.parse(store.get(FOLLOW_TRAIL_KEY) ?? "[]") as KeptTrail[]).map((t) => t.slug);

beforeEach(() => {
  store.clear();
  room = Infinity;
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (v.length > room) throw new DOMException("full", "QuotaExceededError");
      store.set(k, v);
    },
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("kept trails", () => {
  it("keeps the last three, newest first, one for each trail", () => {
    for (const s of ["a", "b", "a", "c"]) keepTrail(trail(s));
    expect(slugs()).toEqual(["c", "a", "b"]);
    expect(keptTrail("b")).toEqual(trail("b"));
    keepTrail(trail("d"));
    expect(slugs()).toEqual(["d", "c", "a"]);
    expect(keptTrail("b")).toBeUndefined();
  });
  it("one bad entry doesn't lose the others", () => {
    store.set(FOLLOW_TRAIL_KEY, JSON.stringify([trail("a"), { slug: "bad", lines: "?" }, null, trail("b")]));
    expect(keptTrail("bad")).toBeUndefined();
    expect(keptTrail("b")).toEqual(trail("b"));
    keepTrail(trail("c"));
    expect(slugs()).toEqual(["c", "a", "b"]);
  });
  it("takes a value of another shape as nothing kept", () => {
    for (const v of [JSON.stringify(trail("a")), "not json", "null"]) {
      store.set(FOLLOW_TRAIL_KEY, v);
      expect(keptTrail("a")).toBeUndefined();
      keepTrail(trail("b"));
      expect(slugs()).toEqual(["b"]);
    }
  });
  it("with no room for all of them, keeps the newest", () => {
    keepTrail(trail("a"));
    keepTrail(trail("b"));
    room = JSON.stringify([trail("c")]).length + 5;
    keepTrail(trail("c"));
    expect(slugs()).toEqual(["c"]);
  });
});
