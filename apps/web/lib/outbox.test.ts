import { IDBFactory, IDBKeyRange, IDBObjectStore } from "fake-indexeddb";
import { describe, expect, it, vi } from "vitest";
import { backoffMs, createOutbox, dropRecordingWrites, MAX_AGE_MS, MAX_SERVER_ERRORS, type OutboxEvent } from "./outbox";

type Call = { path: string; key: string | null };
/** A fake API: answers each request with the next status in `script` (or throws for "offline"), then stays offline. */
type Step = number | "offline" | { status: number; error: string };
function fakeApi(script: Step[]) {
  const calls: Call[] = [];
  const fetch = (async (path: string, init?: RequestInit) => {
    calls.push({ path, key: new Headers(init?.headers).get("Idempotency-Key") });
    const next = script.shift() ?? "offline";
    if (next === "offline") throw new TypeError("Failed to fetch");
    if (typeof next === "object") return new Response(JSON.stringify({ error: next.error }), { status: next.status });
    return new Response(JSON.stringify(next < 300 ? { id: calls.length } : { error: `code_${next}` }), { status: next });
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}
let n = 0;
const make = (script: Step[], now = () => Date.now()) => {
  const api = fakeApi(script);
  const box = createOutbox({ dexie: { indexedDB: new IDBFactory(), IDBKeyRange }, fetch: api.fetch, now, name: `t${n++}`, autoFlush: false });
  const events: OutboxEvent[] = [];
  box.subscribe((e) => events.push(e));
  return { box, api, events };
};
/** As `make`, but the first request waits: `started` resolves once it's on its way, `release` lets it be answered. */
const makeHeld = (script: Step[]) => {
  const api = fakeApi(script);
  let start = () => {};
  let release = () => {};
  const started = new Promise<void>((resolve) => {
    start = resolve;
  });
  const answer = new Promise<void>((resolve) => {
    release = resolve;
  });
  const fetch = (async (...a: Parameters<typeof globalThis.fetch>) => {
    start();
    await answer;
    return api.fetch(...a);
  }) as typeof globalThis.fetch;
  const box = createOutbox({ dexie: { indexedDB: new IDBFactory(), IDBKeyRange }, fetch, name: `t${n++}`, autoFlush: false });
  return { box, api, started, release: () => release() };
};
const settle = (box: ReturnType<typeof createOutbox>) => box.flush();

describe("outbox", () => {
  it("sends a write once, with its idempotency key, and removes it", async () => {
    const { box, api, events } = make([201]);
    const key = await box.enqueue({ method: "POST", path: "/v1/x", body: { a: 1 } });
    await settle(box);
    expect(api.calls).toEqual([{ path: "/v1/x", key }]);
    expect(await box.entries()).toEqual([]);
    expect(events).toContainEqual({ type: "sent", key, status: 201, body: { id: 1 } });
  });

  it("keeps writes made offline, in order, and sends each exactly once when back online with the same key", async () => {
    const { box, api } = make(["offline", "offline", 201, 201]);
    const a = await box.enqueue({ method: "POST", path: "/v1/a" });
    await settle(box);
    const b = await box.enqueue({ method: "POST", path: "/v1/b" });
    await settle(box);
    expect((await box.entries()).map((e) => e.key)).toEqual([a, b]);
    await box.flush(); // back online
    expect((await box.entries()).map((e) => e.key)).toEqual([]);
    expect(api.calls.map((c) => c.key)).toEqual([a, a, a, b]);
  });

  it("drops waiting recording writes (deletes too) on sign-out, and keeps every other write", async () => {
    const { box } = make([]);
    await box.enqueue({ method: "POST", path: "/v1/activities", body: {} });
    await box.enqueue({ method: "POST", path: "/v1/activities/a/points", body: {} });
    await box.enqueue({ method: "PATCH", path: "/v1/activities/a", body: { endedAt: 1, name: "" } });
    await box.enqueue({ method: "DELETE", path: "/v1/activities/b" });
    await box.enqueue({ method: "POST", path: "/v1/trails/x/reviews", body: {} });
    await dropRecordingWrites(box);
    expect((await box.entries()).map((e) => `${e.method} ${e.path}`)).toEqual(["POST /v1/trails/x/reviews"]);
  });

  it("keeps an edit of a hike that's only in the account (no copy on the phone to send it again)", async () => {
    const { box } = make([]);
    await box.enqueue({ method: "PATCH", path: "/v1/activities/c", body: { name: "Renamed", activity: "hiking", note: "" } });
    await box.enqueue({ method: "PATCH", path: "/v1/activities/d", body: { gapRepairs: [{ from: 1, repair: "trail" }] } });
    await dropRecordingWrites(box);
    expect((await box.entries()).map((e) => `${e.method} ${e.path}`)).toEqual(["PATCH /v1/activities/c", "PATCH /v1/activities/d"]);
  });

  it("keeps a write and asks for sign-in on 401", async () => {
    const { box, events } = make([401]);
    await box.enqueue({ method: "POST", path: "/v1/x" });
    await settle(box);
    expect(events).toContainEqual({ type: "sign-in-needed" });
    expect((await box.entries())[0]?.state).toBe("queued");
  });

  it("marks a refused write failed with the API's reason and moves on", async () => {
    const { box, events } = make([400, 201]);
    const bad = await box.enqueue({ method: "POST", path: "/v1/bad" });
    await settle(box);
    await box.enqueue({ method: "POST", path: "/v1/good" });
    await settle(box);
    expect(events).toContainEqual({ type: "failed", key: bad, status: 400, error: "code_400" });
    expect((await box.entries()).map((e) => [e.key, e.state])).toEqual([[bad, "failed"]]);
  });

  it("marks an entry failed after repeated server errors, so the writes behind it still go", async () => {
    const { box, api, events } = make([...Array<number>(MAX_SERVER_ERRORS).fill(500), 201]);
    const bad = await box.enqueue({ method: "POST", path: "/v1/bad" });
    const good = await box.enqueue({ method: "POST", path: "/v1/good" });
    for (let i = 0; i < MAX_SERVER_ERRORS; i++) await box.flush();
    expect(events).toContainEqual({ type: "failed", key: bad, status: 500, error: "server_error" });
    expect(api.calls.at(-1)?.key).toBe(good);
    expect((await box.entries()).map((e) => e.key)).toEqual([bad]);
  });

  it("sends a write added while a flush is running in the same flush", async () => {
    const { box, api } = make([201, 201]);
    const a = await box.enqueue({ method: "POST", path: "/v1/a" });
    const running = box.flush();
    const b = await box.enqueue({ method: "POST", path: "/v1/b" });
    void box.flush();
    await running;
    expect(api.calls.map((c) => c.key)).toEqual([a, b]);
  });

  it("sends what waits when it comes back online while a send is still failing", async () => {
    const { box, api, started, release } = makeHeld(["offline", 201, 201]);
    const a = await box.enqueue({ method: "POST", path: "/v1/a" });
    const b = await box.enqueue({ method: "POST", path: "/v1/b" });
    const running = box.flush();
    await started;
    void box.flush(); // the "online" event, before the first send has failed
    release();
    await running;
    expect(api.calls.map((c) => c.key)).toEqual([a, a, b]);
    expect(await box.entries()).toEqual([]);
  });

  it("tries only once more for flushes asked for while a send is failing, if it's still offline", async () => {
    const { box, api, started, release } = makeHeld([]);
    await box.enqueue({ method: "POST", path: "/v1/a" });
    const running = box.flush();
    await started;
    for (let i = 0; i < 5; i++) void box.flush();
    release();
    await running;
    expect(api.calls).toHaveLength(2);
  });

  it.each([401, 429, 503])("doesn't try again at once after a %i, even if a flush was asked for meanwhile", async (status) => {
    const { box, api, started, release } = makeHeld([status, 201]);
    await box.enqueue({ method: "POST", path: "/v1/a" });
    const running = box.flush();
    await started;
    void box.flush();
    release();
    await running;
    expect(api.calls).toHaveLength(1);
  });

  it("retries a 409 only while the same write is still running; other 409s are final", async () => {
    const { box, events } = make([{ status: 409, error: "in_progress" }, { status: 409, error: "already_decided" }, 201]);
    const a = await box.enqueue({ method: "POST", path: "/v1/a" });
    await settle(box);
    expect((await box.entries())[0]).toMatchObject({ key: a, state: "queued", attempts: 1 });
    await box.flush();
    expect(events).toContainEqual({ type: "failed", key: a, status: 409, error: "already_decided" });
    const b = await box.enqueue({ method: "POST", path: "/v1/b" });
    await settle(box);
    expect(events).toContainEqual(expect.objectContaining({ type: "sent", key: b }));
  });

  it("sends a write made for one account only while that account is signed in, and lets the others go meanwhile", async () => {
    const who = { id: "account-b" as string | undefined };
    const api = fakeApi([200, 200]);
    const box = createOutbox({ dexie: { indexedDB: new IDBFactory(), IDBKeyRange }, fetch: api.fetch, name: `t${n++}`, autoFlush: false, account: async () => who.id });
    const edit = await box.enqueue({ method: "PATCH", path: "/v1/activities/a", body: { name: "Mine" }, owner: "account-a" });
    const other = await box.enqueue({ method: "POST", path: "/v1/x", owner: "account-b" });
    await box.flush(); // B is signed in: A's edit waits, and isn't refused for being sent under B
    expect(api.calls.map((c) => c.key)).toEqual([other]);
    who.id = undefined; // signed out (or offline): it still waits
    await box.flush();
    expect(api.calls).toHaveLength(1);
    who.id = "account-a";
    await box.flush();
    expect(api.calls.map((c) => c.key)).toEqual([other, edit]);
    expect(await box.entries()).toEqual([]);
  });

  it.each([["the server asks to wait", 503], ["signal drops", "offline"]] as const)("cancels a deletion of an account when another signs in during the sending and %s", async (_what, answer) => {
    const api = fakeApi([answer, 201, 200]);
    const who = ["account-a"]; // as the sending starts; then B, whose own write goes first
    const box = createOutbox({ dexie: { indexedDB: new IDBFactory(), IDBKeyRange }, fetch: api.fetch, name: `t${n++}`, autoFlush: false, account: async () => who.shift() ?? "account-b" });
    await box.enqueue({ method: "PUT", path: "/v1/b", owner: "account-b" });
    await box.enqueue({ method: "DELETE", path: "/v1/me", owner: "account-a" });
    await box.flush();
    expect((await box.entries()).map((e) => [e.path, e.state])).toEqual([["/v1/b", "queued"], ["/v1/me", "failed"]]);
    who.push(...Array<string>(10).fill("account-a")); // A is back before it's tried again
    await box.flush();
    expect(api.calls.map((c) => c.path)).toEqual(["/v1/b"]);
  });

  it("doesn't take a refusal as final when the session changed while the write was on its way", async () => {
    let epoch = "1";
    const api = fakeApi([{ status: 404, error: "not_found" }, 200]);
    const send = api.fetch;
    const fetch = (async (...a: Parameters<typeof globalThis.fetch>) => {
      const res = await send(...a);
      if (api.calls.length === 1) epoch = "2"; // another tab signed in as someone else meanwhile
      return res;
    }) as typeof globalThis.fetch;
    const box = createOutbox({ dexie: { indexedDB: new IDBFactory(), IDBKeyRange }, fetch, name: `t${n++}`, autoFlush: false, account: async () => "account-a", epoch: () => epoch });
    const events: OutboxEvent[] = [];
    box.subscribe((e) => events.push(e));
    const key = await box.enqueue({ method: "DELETE", path: "/v1/activities/a", owner: "account-a" });
    await box.flush();
    expect(events.filter((e) => e.type === "failed")).toEqual([]);
    expect((await box.entries()).map((e) => e.state)).toEqual(["queued"]);
    await box.flush();
    expect(events).toContainEqual(expect.objectContaining({ type: "sent", key }));
  });

  it("backs off 5 s, doubling, up to 5 minutes", () => {
    expect([1, 2, 3, 10].map(backoffMs)).toEqual([5000, 10_000, 20_000, 300_000]);
  });

  it("keeps writes on 429 and 5xx to try later", async () => {
    const { box } = make([429, 503]);
    await box.enqueue({ method: "POST", path: "/v1/x" });
    await settle(box);
    await box.flush();
    const [entry] = await box.entries();
    expect(entry?.state).toBe("queued");
    expect(entry?.attempts).toBe(2);
  });

  it("never replays a write older than 6 days; Send again makes a new key", async () => {
    let t = 1_000_000;
    const { box, api, events } = make(["offline"], () => t);
    const old = await box.enqueue({ method: "POST", path: "/v1/x" });
    await settle(box);
    t += MAX_AGE_MS + 1;
    await box.flush();
    expect(events).toContainEqual({ type: "expired", key: old });
    expect(api.calls).toHaveLength(1);
    const fresh = await box.retry(old);
    await settle(box);
    expect(fresh).not.toBe(old);
    expect(api.calls.at(-1)?.key).toBe(fresh);
  });

  it("doesn't send a write discarded while the one before it was on its way", async () => {
    const { box, api, started, release } = makeHeld([200, 200]);
    await box.enqueue({ method: "POST", path: "/v1/first" });
    const second = await box.enqueue({ method: "POST", path: "/v1/second" });
    const done = box.flush();
    await started;
    await box.discard(second);
    release();
    await done;
    expect(api.calls.map((c) => c.path)).toEqual(["/v1/first"]);
  });

  it("keeps the old write when its replacement can't be saved", async () => {
    const { box } = make([400]);
    const old = await box.enqueue({ method: "POST", path: "/v1/x" });
    await settle(box);
    const add = vi.spyOn(IDBObjectStore.prototype, "add").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    await expect(box.retry(old)).rejects.toThrow();
    add.mockRestore();
    expect((await box.entries()).map((e) => e.key)).toEqual([old]);
  });
});

it("says the account was deleted as soon as the API does, even if the rest of the answer never comes", async () => {
  const deleted = vi.fn<() => void>();
  const fetch = async () => new Response(new ReadableStream(), { status: 200 });
  const box = createOutbox({ dexie: { indexedDB: new IDBFactory(), IDBKeyRange }, fetch, name: `t${n++}`, autoFlush: false, onAccountDeleted: deleted });
  await box.enqueue({ method: "DELETE", path: "/v1/me" });
  void box.flush();
  await vi.waitFor(() => expect(deleted).toHaveBeenCalledOnce());
});
