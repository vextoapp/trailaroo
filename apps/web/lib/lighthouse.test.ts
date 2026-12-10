import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { identifyMember } from "./lighthouse";
import { setSaved } from "./saved";

const calls: unknown[][] = [];
const store = new Map<string, string>();

beforeEach(() => {
  calls.length = 0;
  store.clear();
  vi.stubGlobal("window", { lighthouse: { track: (...a: unknown[]) => calls.push(["track", ...a]), identify: (...a: unknown[]) => calls.push(["identify", ...a]) } });
  vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) });
});
afterEach(() => vi.unstubAllGlobals());

describe("trail_saved", () => {
  it("counts a trail once when it's saved, not again when it's added to another list", () => {
    setSaved("mt-ainslie", true);
    setSaved("mt-ainslie", true);
    expect(calls).toEqual([["track", "trail_saved", undefined]]);
  });

  it("counts again after it was unsaved and saved again", () => {
    setSaved("red-hill", true);
    setSaved("red-hill", false);
    setSaved("red-hill", true);
    expect(calls.length).toBe(2);
  });
});

describe("identifyMember", () => {
  it("asks the API once, then identifies from the stored copy", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ id: "u1", joined: "2026-12-01", name: "Alex" })));
    vi.stubGlobal("fetch", fetch);
    await identifyMember(true);
    await identifyMember(true);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(calls).toEqual([["identify", "u1", "2026-12-01"], ["identify", "u1", "2026-12-01"]]);
    expect(store.get("lighthouse-member")).toBe('{"id":"u1","joined":"2026-12-01"}');
  });

  it("drops an answer that arrives after sign-out", async () => {
    let answer: (r: Response) => void = () => {};
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((r) => (answer = r))));
    const pending = identifyMember(true);
    await identifyMember(false);
    answer(new Response(JSON.stringify({ id: "u1", joined: "2026-12-01" })));
    await pending;
    expect(calls).toEqual([]);
    expect(store.size).toBe(0);
  });
  it("forgets the member on sign-out", async () => {
    store.set("lighthouse-member", '{"id":"u1","joined":"2026-12-01"}');
    await identifyMember(false);
    expect(store.size).toBe(0);
    expect(calls).toEqual([]);
  });
});
