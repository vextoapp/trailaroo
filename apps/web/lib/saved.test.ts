import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./lighthouse", () => ({ identifyMember: async () => {}, track: () => {} }));

describe("whose saved trails they are, when the session marker can't be written", () => {
  beforeEach(() => {
    vi.resetModules();
    const kept = new Map([["ta-session", "session-a"]]);
    vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, removeItem: () => {}, setItem: () => { throw new Error("QuotaExceededError"); } });
    vi.stubGlobal("document", { cookie: "ta_signed_in=1" });
    vi.stubGlobal("location", { protocol: "http:" });
    vi.stubGlobal("window", new EventTarget());
  });
  afterEach(() => vi.unstubAllGlobals());

  it("forgets the last person's when someone else signs in, in this tab or in another", async () => {
    const { isSaved, setSaved } = await import("./saved");
    const here = await import("./signed-in");
    setSaved("a-walk", true);
    expect(isSaved("a-walk")).toBe(true);
    here.markSignedIn(true);
    expect(here.sessionEpoch()).toBe("session-a"); // so it can't tell
    expect(isSaved("a-walk")).toBe(false);

    setSaved("b-walk", true);
    const mine = window;
    vi.resetModules();
    vi.stubGlobal("window", new EventTarget()); // the other tab's own
    const other = await import("./signed-in");
    other.markSignedIn(true);
    expect(isSaved("b-walk")).toBe(true); // nothing has told this tab yet
    vi.stubGlobal("window", mine);
    await vi.waitFor(() => expect(isSaved("b-walk")).toBe(false));
  });
});

describe("a trail's own change", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("stands until it's taken back, and then it's as it was", async () => {
    vi.resetModules();
    const { isSaved, savedHere, savedThere, setSaved } = await import("./saved");
    expect([isSaved("a-walk"), savedHere("a-walk"), savedThere("a-walk")]).toEqual([false, undefined, undefined]);
    setSaved("a-walk", true);
    expect([isSaved("a-walk"), savedHere("a-walk"), savedThere("a-walk")]).toEqual([true, true, undefined]);
    setSaved("a-walk", undefined);
    expect([isSaved("a-walk"), savedHere("a-walk")]).toEqual([false, undefined]);
  });
});
