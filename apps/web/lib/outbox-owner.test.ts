import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./lighthouse", () => ({ identifyMember: async () => {} }));
/** What clears the phone's downloads: `load` runs as its code is taken from the module, which happens only after an account is deleted. */
const clearing = vi.hoisted(() => ({ load: () => {}, clearMarked: vi.fn(async () => {}) }));
vi.mock("./downloads/downloader", () => ({
  get downloads() {
    clearing.load();
    return { clearMarked: clearing.clearMarked };
  },
}));

/** The app's own outbox in a stand-in browser that two people share, one after the other. */
describe("a write is only ever sent under the account it was written in", () => {
  /** The account the session cookie is for, or "no signal". */
  let session: string;
  let sent: { path: string; as: string }[];
  /** Runs just before the API reads the cookie of a write. */
  let beforeWrite: () => void;
  let kept: Map<string, string>;
  const idle = async () => {
    for (let i = 0; i < 100; i++) await new Promise((r) => setImmediate(r));
  };
  /** Someone signs in in another tab: the cookie and the shared session marker change, this tab only sees storage. */
  const signInElsewhere = (id: string) => {
    session = id;
    kept.set("ta-session", `session-of-${id}`);
    kept.delete("ta-logbook-account");
  };

  beforeEach(async () => {
    vi.resetModules();
    sent = [];
    beforeWrite = () => {};
    kept = new Map();
    vi.stubGlobal("window", new EventTarget());
    vi.stubGlobal("document", Object.assign(new EventTarget(), { cookie: "ta_signed_in=1" }));
    vi.stubGlobal("location", { protocol: "http:" });
    vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v), removeItem: (k: string) => kept.delete(k) });
    vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
      if (session === "no signal") throw new TypeError("Failed to fetch");
      if (path === "/v1/me" && !init?.method) return Response.json({ id: session });
      beforeWrite();
      // As the API does (apps/api/src/auth/session.ts > requireUser).
      const meant = new Headers(init?.headers).get("X-Account-Id");
      if (meant !== null && meant !== session) return Response.json({ error: "wrong_account" }, { status: 409 });
      sent.push({ path, as: session });
      return Response.json({});
    });
    signInElsewhere("account-a");
    const { outbox } = await import("./outbox");
    for (const e of await outbox().entries()) await outbox().discard(e.key); // the last test's
    await (await import("./account")).signedInAccount(); // A has been online in this session, so the phone knows who A is
    await idle();
    sent = []; // the last test's may have gone out as the outbox started
  });
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ["a review", "POST", "/v1/trails/x/reviews"],
    ["photo details", "PATCH", "/v1/photos/p"],
    ["a photo delete", "DELETE", "/v1/photos/p"],
    ["a favourite", "PUT", "/v1/me/favourites/x"],
    ["a list item", "PUT", "/v1/lists/l/items/x"],
  ] as const)("%s", async (_what, method, path) => {
    const { outbox } = await import("./outbox");
    session = "no signal";
    await outbox().enqueue({ method, path });
    await idle();

    signInElsewhere("account-b");
    window.dispatchEvent(new Event("online"));
    await idle();
    expect(sent).toEqual([]);
    expect(await outbox().entries()).toHaveLength(1); // kept, not lost

    signInElsewhere("account-a");
    window.dispatchEvent(new Event("online"));
    await idle();
    expect(sent).toEqual([{ path, as: "account-a" }]);
  });

  const online = async () => {
    window.dispatchEvent(new Event("online"));
    await idle();
  };
  const write = async (req: { method?: "POST" | "DELETE"; path?: string; session?: string } = {}) => {
    const { outbox } = await import("./outbox");
    return outbox().enqueue({ method: "POST", path: "/v1/trails/x/reviews", ...req });
  };
  const waiting = async () => (await (await import("./outbox")).outbox().entries()).map((e) => ({ owner: e.owner, state: e.state }));

  it("sends in the same session once the API says who it is, when that wasn't known at the time", async () => {
    signInElsewhere("no signal"); // a new session nobody has been named for
    await write();
    await idle();
    expect(await waiting()).toEqual([{ owner: undefined, state: "queued" }]);
    session = "account-a";
    vi.setSystemTime(Date.now() + 61_000); // the "who is it?" that failed isn't asked again for a minute
    await online();
    vi.useRealTimers();
    expect(sent).toEqual([{ path: "/v1/trails/x/reviews", as: "account-a" }]);
  });

  it("never guesses: written before anyone was named, it's held when the session changes", async () => {
    signInElsewhere("no signal");
    await write();
    await idle();
    signInElsewhere("account-b");
    await online();
    expect(sent).toEqual([]);
    expect(await waiting()).toEqual([{ owner: undefined, state: "queued" }]);
  });

  it("goes by the account last named for this session when the API can't say", async () => {
    vi.stubGlobal("navigator", { onLine: true });
    const { forgetAccount } = await import("./account");
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => (path === "/v1/me" && !init?.method ? new Response(null, { status: 503 }) : real(path, init)));
    forgetAccount();
    await write();
    await idle();
    expect(sent).toEqual([{ path: "/v1/trails/x/reviews", as: "account-a" }]);
  });

  it("keeps a write the API refuses as someone else's, and sends it when its owner is back", async () => {
    // B follows an emailed link in another tab: the cookie changes a moment before any page can say so.
    beforeWrite = () => {
      session = "account-b";
    };
    await write();
    await idle();
    expect(sent).toEqual([]);
    expect(await waiting()).toEqual([{ owner: "account-a", state: "queued" }]);
    beforeWrite = () => {};
    signInElsewhere("account-a");
    await online();
    expect(sent).toEqual([{ path: "/v1/trails/x/reviews", as: "account-a" }]);
  });

  it("doesn't sign anyone back in when a refusal arrives after a sign-out the marker couldn't follow", async () => {
    const { outbox } = await import("./outbox");
    const { isSignedIn } = await import("./signed-in");
    beforeWrite = () => {
      session = "account-b";
      document.cookie = ""; // signed out here, and the marker couldn't be written
    };
    await outbox().enqueue({ method: "POST", path: "/v1/trails/x/reviews" });
    await idle();
    expect(sent).toEqual([]);
    expect(isSignedIn()).toBe(false);
  });

  it("deletes the account the page showed, not whoever has signed in since", async () => {
    const { sendAndWait } = await import("./send");
    signInElsewhere("account-b");
    expect(await sendAndWait({ method: "DELETE", path: "/v1/me", owner: "account-a" })).toEqual({ ok: false, error: "wrong_account" });
    expect(sent).toEqual([]);
  });

  describe("a request to delete an account is cancelled, never sent later, once another account is signed in", () => {
    const cancelled = [{ owner: "account-a", state: "failed" }];
    const backAgain = async () => {
      signInElsewhere("account-a");
      await online();
      expect(sent).toEqual([]);
      expect(await waiting()).toEqual(cancelled); // kept, to tell its owner
    };
    it("while it waits for signal", async () => {
      const { outbox } = await import("./outbox");
      session = "no signal";
      await outbox().enqueue({ method: "DELETE", path: "/v1/me", owner: "account-a" });
      await idle();
      expect(await waiting()).toEqual([{ owner: "account-a", state: "queued" }]);
      signInElsewhere("account-b");
      await online();
      expect(await waiting()).toEqual(cancelled);
      await backAgain();
    });
    it("even if a write ahead of it can't be sent", async () => {
      const { outbox } = await import("./outbox");
      session = "no signal";
      const ahead = await outbox().enqueue({ method: "PUT", path: "/v1/me/favourites/x", owner: "account-b" });
      await outbox().enqueue({ method: "DELETE", path: "/v1/me", owner: "account-a" });
      await idle();
      signInElsewhere("account-b");
      beforeWrite = () => { throw new TypeError("Failed to fetch"); };
      await online();
      expect(await waiting()).toEqual([{ owner: "account-b", state: "queued" }, ...cancelled]);
      beforeWrite = () => {};
      await outbox().discard(ahead);
      await backAgain();
    });
    it("as it's sent, when only the API knows", async () => {
      const { sendAndWait } = await import("./send");
      const { sessionEpoch } = await import("./signed-in");
      const before = sessionEpoch();
      beforeWrite = () => { session = "account-b"; };
      expect(await sendAndWait({ method: "DELETE", path: "/v1/me", owner: "account-a" })).toEqual({ ok: false, error: "wrong_account" });
      await idle();
      expect(sessionEpoch()).not.toBe(before); // the other pages ask who is signed in
      beforeWrite = () => {};
      await backAgain();
    });
    it("as it's sent, when the session's marker changes with it", async () => {
      const { sendAndWait } = await import("./send");
      beforeWrite = () => signInElsewhere("account-b");
      expect(await sendAndWait({ method: "DELETE", path: "/v1/me", owner: "account-a" })).toEqual({ ok: false, error: "wrong_account" });
      beforeWrite = () => {};
      await backAgain();
    });
  });

  it("asked for twice with no signal, deleting an account is done once, and nobody is told it wasn't", async () => {
    const { outbox } = await import("./outbox");
    session = "no signal";
    const keys = [];
    for (let i = 0; i < 2; i++) keys.push(await outbox().enqueue({ method: "DELETE", path: "/v1/me", owner: "account-a" }));
    await idle();
    const done: string[] = [];
    outbox().subscribe((e) => e.type === "sent" && done.push(e.key));
    session = "account-a";
    await online();
    expect(sent).toEqual([{ path: "/v1/me", as: "account-a" }]);
    expect(done.sort()).toEqual(keys.sort());
    signInElsewhere("account-b");
    await online();
    expect(await waiting()).toEqual([]);
  });

  it("a request to delete an account still goes once there's signal, if nobody else signed in", async () => {
    const { outbox } = await import("./outbox");
    const before = session;
    session = "no signal";
    await outbox().enqueue({ method: "DELETE", path: "/v1/me", owner: "account-a" });
    await idle();
    session = before;
    await online();
    expect(sent).toEqual([{ path: "/v1/me", as: "account-a" }]);
  });

  describe("deleting the account marks the phone's downloads to be cleared", () => {
    const MARK = "ta-downloads-clear";
    const account = { method: "DELETE", path: "/v1/me", owner: "account-a" } as const;
    let markAtLoad: string | undefined;
    beforeEach(() => {
      clearing.clearMarked.mockReset().mockResolvedValue(undefined);
      markAtLoad = undefined;
      clearing.load = () => { markAtLoad = kept.get(MARK); };
    });

    it("when it's answered at once: marked before anything is loaded, then cleared", async () => {
      const { sendAndWait } = await import("./send");
      expect(await sendAndWait(account)).toMatchObject({ ok: true });
      await idle();
      expect(Number(kept.get(MARK))).toBeGreaterThan(Date.now() - 10_000);
      expect(markAtLoad).toBe(kept.get(MARK));
      expect(clearing.clearMarked).toHaveBeenCalledOnce();
    });

    it("when it's answered after the screen stopped waiting", async () => {
      const { sendAndWait } = await import("./send");
      session = "no signal";
      expect(await sendAndWait(account, 20)).toBe("queued");
      expect(kept.has(MARK)).toBe(false);
      session = "account-a";
      await online();
      expect(kept.has(MARK)).toBe(true);
      expect(clearing.clearMarked).toHaveBeenCalledOnce();
    });

    it("the mark stays when the code can't be loaded or the clearing fails", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      clearing.clearMarked.mockRejectedValue(new Error("storage failed"));
      const { sendAndWait } = await import("./send");
      expect(await sendAndWait(account)).toMatchObject({ ok: true });
      await idle();
      expect(kept.has(MARK)).toBe(true);
    });

    it("never when it's refused, fails or still waits, nor for any other write", async () => {
      const { sendAndWait } = await import("./send");
      const real = fetch;
      for (const status of [403, 409, 503]) {
        vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => (init?.method === "DELETE" ? Response.json({ error: "no" }, { status }) : real(path, init)));
        await sendAndWait(account, 20);
      }
      vi.stubGlobal("fetch", real);
      const { outbox } = await import("./outbox");
      for (const e of await outbox().entries()) await outbox().discard(e.key);
      expect(await sendAndWait({ method: "DELETE", path: "/v1/photos/p" })).toMatchObject({ ok: true });
      await idle();
      expect(kept.has(MARK)).toBe(false);
      expect(clearing.clearMarked).not.toHaveBeenCalled();
    });

    it("with storage blocked nothing is thrown, and the phone is still cleared", async () => {
      const { sendAndWait } = await import("./send");
      vi.stubGlobal("localStorage", { ...localStorage, setItem: () => { throw new DOMException("blocked", "SecurityError"); } });
      expect(await sendAndWait(account)).toMatchObject({ ok: true });
      await idle();
      expect(clearing.clearMarked).toHaveBeenCalledOnce();
    });
  });

  it("names the account a photo is for, so it can't be stored under another", async () => {
    const { uploadPhoto } = await import("./photo-upload");
    beforeWrite = () => {
      session = "account-b";
    };
    expect(await uploadPhoto(new File(["x"], "a.jpg", { type: "image/jpeg" }), "x", 1)).toEqual({ error: "failed" });
    expect(sent).toEqual([]);
  });

  describe("already waiting on the phone from before writes had an owner", () => {
    const old = async (createdAt: number, write: { method: string; path: string } = { method: "POST", path: "/v1/trails/x/reviews" }) => {
      const { default: Dexie } = await import("dexie");
      const db = new Dexie("trailaroo");
      db.version(1).stores({ outbox: "key, createdAt" });
      await db.table("outbox").add({ key: "old", ...write, createdAt, attempts: 0, state: "queued" });
      db.close();
    };

    it("sends one written since this sign-in", async () => {
      kept.set("ta-session", `${Date.now() - 1000}-x`);
      await old(Date.now());
      await online();
      expect(sent).toEqual([{ path: "/v1/trails/x/reviews", as: "account-a" }]);
    });

    it("never sends a request to delete an account by itself", async () => {
      kept.set("ta-session", `${Date.now() - 1000}-x`);
      await old(Date.now(), { method: "DELETE", path: "/v1/me" });
      await online();
      expect(sent).toEqual([]);
    });
    it("holds one written before it, until someone says it's theirs", async () => {
      kept.set("ta-session", `${Date.now()}-x`);
      await old(Date.now() - 1000);
      await online();
      expect(sent).toEqual([]);
      const { outbox } = await import("./outbox");
      await outbox().claim("old", "account-a");
      await idle();
      expect(sent).toEqual([{ path: "/v1/trails/x/reviews", as: "account-a" }]);
    });

    it("isn't discarded by a page that hasn't seen whose it is now", async () => {
      const { outbox } = await import("./outbox");
      session = "no signal";
      const key = await outbox().enqueue({ method: "POST", path: "/v1/trails/x/reviews", session: "an-earlier-session" });
      const [drawn] = await outbox().entries();
      await outbox().claim(key, "account-b");
      if (drawn) await outbox().discard(key, drawn);
      expect(await outbox().entries()).toMatchObject([{ key, owner: "account-b" }]);
      await outbox().discard(key, { owner: "account-b" });
      expect(await outbox().entries()).toEqual([]);
    });

    it("can't be claimed once it has an owner, even from a page that hasn't caught up", async () => {
      kept.set("ta-session", `${Date.now()}-x`);
      await old(Date.now() - 1000);
      const { outbox } = await import("./outbox");
      session = "no signal";
      await outbox().claim("old", "account-b");
      await outbox().claim("old", "account-a");
      expect((await outbox().entries()).map((e) => e.owner)).toEqual(["account-b"]);
    });
  });
});
