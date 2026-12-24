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
    const kept = new Map<string, string>();
    vi.stubGlobal("window", new EventTarget());
    vi.stubGlobal("document", doc);
    vi.stubGlobal("navigator", nav);
    vi.stubGlobal("location", { protocol: "http:" });
    vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v), removeItem: (k: string) => kept.delete(k) });
    vi.stubGlobal("fetch", async (path: string) => {
      if (path === "/v1/me") {
        asked++;
        if (me === "no answer") throw new TypeError("Failed to fetch");
        return typeof me === "number" ? Response.json({ error: "x" }, { status: me }) : Response.json({ id: me });
      }
      sent.push(path);
      return Response.json({});
    });
    const { recorder } = await import("./recorder");
    const { outbox } = await import("../outbox");
    for (const e of await outbox().entries()) await outbox().discard(e.key); // the last test's
    recorder();
    await outbox().enqueue({ method: "PATCH", path: "/v1/activities/a", body: { name: "Mine" }, owner: "account-a" });
    await idle();
    asked = 0;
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
  });

  it("doesn't ask while the phone knows it's offline", async () => {
    await wait(10 * 60_000);
    expect(asked).toBe(0);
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
