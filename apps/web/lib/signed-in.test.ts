import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("./lighthouse", () => ({ identifyMember: async () => {} }));

describe("the session marker when the browser won't keep it", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });
  const blocked = () => {
    throw new Error("SecurityError");
  };

  it("with storage fully blocked, is different in every tab, so a hike waiting for one tab's session never shows or goes in another's", async () => {
    vi.stubGlobal("localStorage", { getItem: blocked, setItem: blocked, removeItem: blocked });
    const tabA = await import("./signed-in");
    vi.resetModules();
    const tabB = await import("./signed-in");
    const [a, b] = [tabA.sessionEpoch(), tabB.sessionEpoch()];
    expect(a).not.toBe(b);
    expect([a, b]).not.toContain("0");
    const { inLogbook } = await import("./recorder/hike");
    const pending = {
      id: "h", activity: "hiking", state: "finished", startedAt: 0, endedAt: 1, pauses: [], autoPauses: [], gaps: [], nextSeq: 0, batterySaver: false,
      autoPauseOn: false, offRouteOn: false, ownerPending: a, upload: { created: false, sentSeq: 0, finishQueued: false, saved: false },
    } as const;
    expect(inLogbook({ ...pending, pauses: [], autoPauses: [], gaps: [] }, "account-b", b)).toBe(false);
  });

  it("hides a hike waiting for its owner once the marker can't be written, though storage still reads", async () => {
    const kept = new Map([["ta-session", "session-a"]]);
    vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: blocked, removeItem: () => {} });
    vi.stubGlobal("document", { cookie: "" });
    vi.stubGlobal("location", { protocol: "http:" });
    vi.stubGlobal("window", { dispatchEvent: () => true });
    const tab = await import("./signed-in");
    const { inLogbook } = await import("./recorder/hike");
    const pending = {
      id: "h", activity: "hiking", state: "finished", startedAt: 0, endedAt: 1, pauses: [], autoPauses: [], gaps: [], nextSeq: 0, batterySaver: false,
      autoPauseOn: false, offRouteOn: false, ownerPending: "session-a", upload: { created: false, sentSeq: 0, finishQueued: false, saved: false },
    } as const;
    const hike = { ...pending, pauses: [], autoPauses: [], gaps: [] };
    expect(inLogbook(hike, undefined)).toBe(true); // its own session, still followed
    tab.markSignedIn(true); // B signs in here; the write fails, so the marker still reads "session-a"
    expect(tab.sessionEpoch()).toBe("session-a");
    expect(inLogbook(hike, undefined)).toBe(false);
  });
});
