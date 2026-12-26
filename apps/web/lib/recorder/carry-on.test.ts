import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lighthouse", () => ({ identifyMember: async () => {} }));

/** The app's own recorder, uploader and outbox, in a stand-in browser: signed in, with one hike edit of account A's waiting. */
describe("uploads once the signal returns", () => {
  /** What the API answers to "who is signed in?": an account id, a status, or no answer at all. */
  let me: string | number | "no answer";
  let asked: number;
  let sent: string[];
  let doc: EventTarget & { cookie: string; hidden: boolean };
  let nav: { onLine: boolean };
  let kept: Map<string, string>;
  /** While set, "who is signed in?" waits for it before failing. */
  let hold: Promise<void> | undefined;
  /** What the API answers to a write. */
  let writeStatus: number;
  const online = () => window.dispatchEvent(new Event("online"));
  /** Lets pending work (the phone's database, answers) finish, without moving the clock. */
  const idle = async () => {
    for (let i = 0; i < 100; i++) await new Promise((r) => setImmediate(r));
  };
  const wait = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms);
    await idle();
  };

  beforeEach(async () => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    me = "no answer";
    asked = 0;
    sent = [];
    doc = Object.assign(new EventTarget(), { cookie: "ta_signed_in=1", hidden: false });
    nav = { onLine: false };
    kept = new Map<string, string>();
    hold = undefined;
    writeStatus = 200;
    vi.stubGlobal("window", new EventTarget());
    vi.stubGlobal("document", doc);
    vi.stubGlobal("navigator", nav);
    vi.stubGlobal("location", { protocol: "http:" });
    vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v), removeItem: (k: string) => kept.delete(k) });
    vi.stubGlobal("fetch", async (path: string) => {
      if (path === "/v1/me") {
        asked++;
        if (hold) {
          await hold;
          throw new TypeError("Failed to fetch");
        }
        if (me === "no answer") throw new TypeError("Failed to fetch");
        return typeof me === "number" ? Response.json({ error: "x" }, { status: me }) : Response.json({ id: me });
      }
      sent.push(path);
      return Response.json({}, { status: writeStatus });
    });
    const { recorder } = await import("./recorder");
    const { outbox } = await import("../outbox");
    for (const e of await outbox().entries()) await outbox().discard(e.key); // the last test's
    recorder();
    await outbox().enqueue({ method: "PATCH", path: "/v1/activities/a", body: { name: "Mine" }, owner: "account-a" });
    await idle();
    asked = 0;
    sent = [];
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("asks who is signed in again when that failed just as the signal returned, then uploads", async () => {
    nav.onLine = true;
    online(); // the browser says so a moment before requests get through
    await idle();
    expect(sent).toEqual([]);
    me = "account-a";
    await wait(5000);
    expect(sent).toEqual(["/v1/activities/a"]);
    await wait(10 * 60_000);
    expect(asked).toBe(2); // answered: not asked again
  });

  it("waits longer each time while there's no answer", async () => {
    nav.onLine = true;
    online();
    await idle();
    await wait(5000);
    expect(asked).toBe(2);
    await wait(5000);
    expect(asked).toBe(2);
    await wait(5000);
    expect(asked).toBe(3);
    await wait(19_000);
    expect(asked).toBe(3);
    await wait(1000);
    expect(asked).toBe(4); // 20 s
    await wait(40_000 + 80_000 + 160_000);
    expect(asked).toBe(7);
    await wait(299_000);
    expect(asked).toBe(7);
    await wait(1000);
    expect(asked).toBe(8); // never longer than 5 minutes
  });

  it("doesn't ask while the phone knows it's offline", async () => {
    await wait(10 * 60_000);
    expect(asked).toBe(0);
  });

  it("doesn't ask if the phone has gone offline again by then, and does once it's back", async () => {
    nav.onLine = true;
    online();
    await idle();
    nav.onLine = false;
    await wait(10 * 60_000);
    expect(asked).toBe(1);
    nav.onLine = true;
    me = "account-a";
    online();
    await idle();
    expect(sent).toEqual(["/v1/activities/a"]);
  });

  it("ignores an older question that fails after a newer one was answered", async () => {
    nav.onLine = true;
    let fail = () => {};
    hold = new Promise((resolve) => {
      fail = resolve;
    });
    online();
    await idle();
    hold = undefined;
    me = "account-a";
    online();
    await idle();
    fail();
    await idle();
    await wait(10 * 60_000);
    expect(asked).toBe(2);
    expect(sent).toEqual(["/v1/activities/a"]);
  });

  it("doesn't send a waiting review by itself once another tab has signed in as someone else", async () => {
    const { outbox } = await import("../outbox");
    nav.onLine = true;
    online();
    await idle();
    writeStatus = 401; // so the review still waits when the session changes
    await outbox().enqueue({ method: "POST", path: "/v1/trails/x/reviews", body: {} });
    await outbox().flush();
    sent = [];
    writeStatus = 200;
    kept.set("ta-session", "another tab's");
    me = "account-b";
    await wait(10 * 60_000);
    expect(sent).toEqual([]);
  });

  it("doesn't send a write the server asked to wait with, while there's still no answer", async () => {
    const { outbox } = await import("../outbox");
    nav.onLine = true;
    // Known from earlier in this session, so its writes go out though the API can't say who it is now.
    kept.set("ta-session", "s");
    kept.set("ta-logbook-account", JSON.stringify({ epoch: "s", id: "account-a" }));
    writeStatus = 429;
    for (let i = 0; i < 3; i++) {
      await outbox().enqueue({ method: "PUT", path: "/v1/me/favourites/x" });
      await outbox().flush();
    }
    expect(sent.length).toBeGreaterThan(0);
    await wait(5000); // its own first wait is over: the next is much longer than the recorder's
    asked = 0;
    online();
    await idle();
    sent = [];
    await wait(5000); // the recorder asks again
    expect(asked).toBe(2);
    expect(sent).toEqual([]);
  });

  it("never uploads it under another account that is signed in by then", async () => {
    nav.onLine = true;
    online();
    await idle();
    me = "account-b";
    await wait(10 * 60_000);
    expect(asked).toBe(2);
    expect(sent).toEqual([]);
  });

  it("stops asking when the API says the session ended", async () => {
    nav.onLine = true;
    online();
    await idle();
    me = 401;
    await wait(10 * 60_000);
    expect(asked).toBe(2);
    expect(sent).toEqual([]);
  });
});
