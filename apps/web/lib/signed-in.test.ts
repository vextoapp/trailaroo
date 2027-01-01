import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./lighthouse", () => ({ identifyMember: async () => {} }));

describe("naming the account when signing in", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("knows the account at once, and keeps the session while it's the same account", async () => {
    const kept = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v), removeItem: (k: string) => kept.delete(k) });
    vi.stubGlobal("document", { cookie: "ta_signed_in=1" });
    vi.stubGlobal("location", { protocol: "http:" });
    vi.stubGlobal("window", { dispatchEvent: () => true });
    const { markSignedIn, sessionEpoch } = await import("./signed-in");
    const { lastAccount } = await import("./account");
    markSignedIn(true, "account-a");
    expect(lastAccount()).toBe("account-a");
    const first = sessionEpoch();
    markSignedIn(true, "account-a"); // opening You again
    expect(sessionEpoch()).toBe(first);
    markSignedIn(true, "account-b");
    expect(sessionEpoch()).not.toBe(first);
    expect(lastAccount()).toBe("account-b");
    markSignedIn(true);
    expect(lastAccount()).toBeUndefined();
  });
});

describe("naming the account from an answer that took a while", () => {
  let kept: Map<string, string>;
  const load = async () => ({ ...(await import("./signed-in")), ...(await import("./account")) });
  beforeEach(() => {
    vi.resetModules();
    kept = new Map();
    vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v), removeItem: (k: string) => kept.delete(k) });
    vi.stubGlobal("document", { cookie: "ta_signed_in=1" });
    vi.stubGlobal("location", { protocol: "http:" });
    vi.stubGlobal("window", new EventTarget());
  });
  afterEach(() => vi.unstubAllGlobals());

  it("keeps the session when it's first named, so what was written in it is still theirs", async () => {
    const s = await load();
    s.markSignedIn(true);
    const epoch = s.sessionEpoch();
    s.nameAccount(epoch, "account-a");
    expect(s.sessionEpoch()).toBe(epoch);
    expect(s.lastAccount()).toBe("account-a");
  });
  it("starts a new session when the account isn't the one known for it", async () => {
    const s = await load();
    s.markSignedIn(true, "account-a");
    const epoch = s.sessionEpoch();
    s.nameAccount(epoch, "account-b");
    expect(s.sessionEpoch()).not.toBe(epoch);
    expect(s.lastAccount()).toBe("account-b");
  });
  it("has the cookie in place before other tabs hear of a sign-in or a sign-out, since they look at it then", async () => {
    const s = await load();
    const heard: string[] = [];
    vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, removeItem: (k: string) => kept.delete(k), setItem: (k: string, v: string) => { if (k === "ta-session") heard.push(document.cookie.split(";")[0] ?? ""); kept.set(k, v); } });
    s.markSignedIn(false);
    s.markSignedIn(true, "account-a");
    expect(heard).toEqual(["ta_signed_in=", "ta_signed_in=1"]);
  });
  it("ignores it when someone else has signed in since", async () => {
    const s = await load();
    s.markSignedIn(true);
    const asked = s.sessionEpoch();
    s.markSignedIn(true, "account-b");
    s.nameAccount(asked, "account-a");
    expect(s.lastAccount()).toBe("account-b");
  });
  it("names no one when the marker couldn't follow a sign-in since", async () => {
    const s = await load();
    s.markSignedIn(true);
    const asked = s.sessionEpoch();
    let full = true;
    vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, removeItem: (k: string) => kept.delete(k), setItem: (k: string, v: string) => { if (full) throw new Error("QuotaExceededError"); kept.set(k, v); } });
    s.markSignedIn(true, "account-b"); // not kept
    full = false;
    expect(s.sessionEpoch()).toBe(asked);
    s.nameAccount(asked, "account-a");
    expect(s.lastAccount()).toBeUndefined();
  });
  it("doesn't sign anyone back in after a sign-out the marker couldn't follow", async () => {
    const s = await load();
    s.markSignedIn(true, "account-a");
    const asked = s.sessionEpoch();
    vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, removeItem: (k: string) => kept.delete(k), setItem: () => { throw new Error("QuotaExceededError"); } });
    s.markSignedIn(false);
    expect(s.sessionEpoch()).toBe(asked); // the marker didn't change, so it can't tell the answer is old
    s.nameAccount(asked, "account-a");
    expect(s.isSignedIn()).toBe(false);
  });
});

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

  it("still changes for this tab at a sign-in that names the account", async () => {
    vi.stubGlobal("localStorage", { getItem: blocked, setItem: blocked, removeItem: blocked });
    vi.stubGlobal("document", { cookie: "ta_signed_in=1" });
    vi.stubGlobal("location", { protocol: "http:" });
    vi.stubGlobal("window", { dispatchEvent: () => true });
    const { markSignedIn, sessionEpoch, sessionShared } = await import("./signed-in");
    const before = sessionEpoch();
    markSignedIn(true, "account-b");
    expect(sessionEpoch()).not.toBe(before);
    expect(sessionShared()).toBe(false);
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
