import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("./lighthouse", () => ({ identifyMember: async () => {} }));

describe("the session marker with storage fully blocked", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });
  const blocked = () => {
    throw new Error("SecurityError");
  };

  it("is different in every tab, so a hike waiting for one tab's session never shows or goes in another's", async () => {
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
});
