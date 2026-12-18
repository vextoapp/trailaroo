import { afterEach, describe, expect, it, vi } from "vitest";
import { forgetAccount, lastAccount, signedInAccount } from "./account";
import { markSignedIn, sessionShared } from "./signed-in";

vi.mock("./lighthouse", () => ({ identifyMember: async () => {} }));

describe("signedInAccount", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    forgetAccount();
  });
  /** A browser with the sign-in cookie, and localStorage shared by "every tab" (one map). */
  const browserish = (cookie = "ta_signed_in=1") => {
    const doc = { cookie };
    const kept = new Map<string, string>();
    vi.stubGlobal("document", doc);
    vi.stubGlobal("location", { protocol: "http:" });
    vi.stubGlobal("window", { dispatchEvent: () => true });
    vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v), removeItem: (k: string) => kept.delete(k) });
    return { doc, kept };
  };
  /** A fetch whose answers the test hands over one at a time. */
  const held = () => {
    const waiting: ((r: Response) => void)[] = [];
    const fetch = vi.fn(() => new Promise<Response>((resolve) => waiting.push(resolve)));
    vi.stubGlobal("fetch", fetch);
    return { fetch, answer: async (r: Response) => {
      await vi.waitFor(() => expect(waiting.length).toBeGreaterThan(0));
      waiting.shift()?.(r);
    } };
  };

  it("asks the API once per sign-in", async () => {
    browserish();
    const fetch = vi.fn(async () => Response.json({ id: "account-a", name: "Alex" }));
    vi.stubGlobal("fetch", fetch);
    expect(await signedInAccount()).toBe("account-a");
    expect(await signedInAccount()).toBe("account-a");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  describe("when the session can't be followed across tabs (storage blocked)", () => {
    const blockStorage = () => {
      const blocked = () => {
        throw new Error("SecurityError");
      };
      vi.stubGlobal("localStorage", { getItem: blocked, setItem: blocked, removeItem: blocked });
    };

    it("takes no account from an answer delayed across a sign-in in another tab: the account is unknown", async () => {
      browserish();
      blockStorage();
      const { fetch, answer } = held();
      const asking = signedInAccount();
      // Another tab signs in as B while A's answer is on its way; this tab can't hear of it.
      await answer(Response.json({ id: "account-a" })).catch(() => {});
      expect(await asking).toBeUndefined();
      expect(await signedInAccount()).toBeUndefined();
      expect(fetch).not.toHaveBeenCalled(); // nothing is asked, so no answer about anyone can be used
      expect(lastAccount()).toBeUndefined();
    });

    it("a delayed 401 from the old session can't sign out the new one", async () => {
      const { doc } = browserish();
      blockStorage();
      const { fetch } = held();
      expect(await signedInAccount()).toBeUndefined();
      expect(fetch).not.toHaveBeenCalled();
      expect(doc.cookie).toBe("ta_signed_in=1"); // still signed in: no 401 was ever asked for
    });
  });

  describe("when the marker can't be written though storage reads (another tab signed in as B)", () => {
    /** Reads work, writes fail: the signing-in tab says so on the BroadcastChannel; this test plays that tab. */
    afterEach(() => {
      browserish();
      markSignedIn(true); // a write that works here trusts the marker again
    });
    const otherTabCouldNotWrite = async () => {
      const tab = new BroadcastChannel("ta-session");
      tab.postMessage("unshared");
      tab.close();
      await vi.waitFor(() => expect(sessionShared()).toBe(false));
    };

    it("drops A's answer that arrives after it, and takes the account as unknown", async () => {
      browserish();
      const { answer } = held();
      const asking = signedInAccount();
      await otherTabCouldNotWrite();
      await answer(Response.json({ id: "account-a" }));
      expect(await asking).toBeUndefined();
      expect(lastAccount()).toBeUndefined();
    });

    it("a delayed 401 for A doesn't clear B's signed-in hint", async () => {
      const { doc } = browserish();
      const { answer } = held();
      const asking = signedInAccount();
      await otherTabCouldNotWrite();
      await answer(Response.json({ error: "sign_in_required" }, { status: 401 }));
      expect(await asking).toBeUndefined();
      expect(doc.cookie).toBe("ta_signed_in=1");
    });

    it("the tab whose write failed tells the others", async () => {
      browserish();
      const kept = new Map<string, string>();
      vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: () => { throw new Error("QuotaExceededError"); }, removeItem: () => {} });
      const heard: unknown[] = [];
      const other = new BroadcastChannel("ta-session");
      other.onmessage = (e) => heard.push(e.data);
      markSignedIn(true);
      await vi.waitFor(() => expect(heard).toEqual(["unshared"]));
      other.close();
      expect(sessionShared()).toBe(false);
    });
  });

  it("asks again once the session changes in any tab", async () => {
    const { doc } = browserish();
    const fetch = vi.fn(async () => Response.json({ id: fetch.mock.calls.length === 1 ? "account-a" : "account-b" }));
    vi.stubGlobal("fetch", fetch);
    expect(await signedInAccount()).toBe("account-a");
    markSignedIn(true); // another tab signed in as B: the shared storage says so
    doc.cookie = "ta_signed_in=1";
    expect(await signedInAccount()).toBe("account-b");
  });

  it("drops an answer that arrives after the session changed, and asks about the new one", async () => {
    const { doc } = browserish();
    const { answer } = held();
    const asking = signedInAccount();
    markSignedIn(true); // B signs in while A's answer is on its way
    doc.cookie = "ta_signed_in=1";
    await answer(Response.json({ id: "account-a" }));
    await answer(Response.json({ id: "account-b" }));
    expect(await asking).toBe("account-b");
    expect(lastAccount()).toBe("account-b");
  });

  it("doesn't sign out a newer session for a 401 that answered an older one", async () => {
    const { doc } = browserish();
    const { answer } = held();
    const asking = signedInAccount();
    markSignedIn(true);
    doc.cookie = "ta_signed_in=1";
    await answer(Response.json({ error: "sign_in_required" }, { status: 401 }));
    await answer(Response.json({ id: "account-b" }));
    expect(await asking).toBe("account-b");
    expect(doc.cookie).toBe("ta_signed_in=1");
  });

  it("asks at most once while the session has expired", async () => {
    browserish();
    const fetch = vi.fn(async () => Response.json({ error: "sign_in_required" }, { status: 401 }));
    vi.stubGlobal("fetch", fetch);
    for (let i = 0; i < 5; i++) expect(await signedInAccount()).toBeUndefined();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("forgets the last account when the API says the session ended", async () => {
    const { kept } = browserish();
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ id: "account-a" })));
    await signedInAccount();
    expect(lastAccount()).toBe("account-a");
    forgetAccount();
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "sign_in_required" }, { status: 401 })));
    expect(await signedInAccount()).toBeUndefined();
    expect(kept.has("ta-logbook-account")).toBe(false);
    expect(lastAccount()).toBeUndefined();
  });

  it("keeps the last account only for the session it was seen in", async () => {
    const { doc } = browserish();
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ id: "account-a" })));
    await signedInAccount();
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("offline"))));
    expect(lastAccount()).toBe("account-a"); // offline, same session: still A
    markSignedIn(true); // a new sign-in (another account, maybe)
    doc.cookie = "ta_signed_in=1";
    expect(lastAccount()).toBeUndefined();
  });

  it("doesn't take an answer that isn't an account", async () => {
    browserish();
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ id: 42 })));
    expect(await signedInAccount()).toBeUndefined();
  });
});
