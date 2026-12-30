import { aiUsage, eq, idempotencyKeys, reputationEvents, sql, user } from "@trailaroo/db";
import { Hono } from "hono";
import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type AppEnv, requireUser, sessionMiddleware } from "../src/auth/session";
import type { Screener } from "../src/moderation/ai";
import { ruleReasons } from "../src/moderation/rules";
import { screenPost } from "../src/moderation/screen";
import { idempotent } from "../src/writes/idempotency";
import { PER_HOUR, rateLimit } from "../src/writes/rate-limit";
import { refreshTrust } from "../src/writes/trust";
import { signIn, testApi } from "./helpers";

let api: Awaited<ReturnType<typeof testApi>>;
let app: Hono<AppEnv>;
let created = 0;
beforeAll(async () => {
  api = await testApi();
  app = new Hono<AppEnv>();
  app.use(sessionMiddleware(api.auth));
  app.post("/t", idempotent(api.database.db), rateLimit(api.database.db, "review"), (c) => {
    created++;
    return c.json({ n: created }, 201);
  });
  app.delete("/mine", requireUser, idempotent(api.database.db), (c) => {
    created++;
    return c.json({ ok: true }, 200);
  });
  let flaky = 0;
  app.post("/later", idempotent(api.database.db), (c) => (++flaky === 1 ? c.json({ error: "too_many_requests" }, 429) : c.json({ ok: true }, 201)));
  app.post("/boom", idempotent(api.database.db), () => {
    throw new Error("boom");
  });
  app.onError((_e, c) => c.json({ error: "server_error" }, 500));
}, 60_000);
afterAll(() => api.database.close());

const post = (cookie: string, key?: string, path = "/t") => app.request(path, { method: "POST", headers: { cookie, ...(key ? { "Idempotency-Key": key } : {}) } });
const userId = async (email: string) => (await api.database.db.select({ id: user.id }).from(user).where(eq(user.email, email)))[0]?.id ?? "";

describe("idempotent writes", () => {
  it("runs a key once and replays the same answer", async () => {
    const cookie = await signIn(api, "idem@example.com", "198.51.100.10");
    const key = uuidv7();
    const first = await post(cookie, key);
    const again = await post(cookie, key);
    expect(first.status).toBe(201);
    expect(again.status).toBe(201);
    expect(await again.json()).toEqual(await first.json());
    expect(again.headers.get("idempotent-replay")).toBe("true");
  });

  it("runs only one of two identical requests sent at once", async () => {
    const cookie = await signIn(api, "race@example.com", "198.51.100.11");
    const before = created;
    const key = uuidv7();
    const [a, b] = await Promise.all([post(cookie, key), post(cookie, key)]);
    expect(created - before).toBe(1);
    expect([a.status, b.status].sort()).toEqual(expect.arrayContaining([201]));
  });

  it("refuses a write meant for another account, and doesn't run it", async () => {
    const cookie = await signIn(api, "meant@example.com", "198.51.100.13");
    const id = await userId("meant@example.com");
    const before = created;
    const del = (account?: string) => app.request("/mine", { method: "DELETE", headers: { cookie, "Idempotency-Key": uuidv7(), ...(account ? { "X-Account-Id": account } : {}) } });
    const wrong = await del("someone-else");
    expect(wrong.status).toBe(409);
    expect(await wrong.json()).toEqual({ error: "wrong_account" });
    expect(created).toBe(before);
    expect((await del(id)).status).toBe(200);
    expect((await del()).status).toBe(200); // a request that names no account: as before
  });

  it("needs a UUID key and a session", async () => {
    const cookie = await signIn(api, "nokey@example.com", "198.51.100.12");
    expect((await post(cookie)).status).toBe(400);
    expect((await post(cookie, "not-a-uuid")).status).toBe(400);
    expect((await post("", uuidv7())).status).toBe(401);
  });

  it("forgets the key when the server fails, so a retry can run", async () => {
    const cookie = await signIn(api, "boom@example.com", "198.51.100.13");
    const key = uuidv7();
    expect((await post(cookie, key, "/boom")).status).toBe(500);
    expect((await post(cookie, key, "/boom")).status).toBe(500); // ran again, not replayed
  });
});

describe("idempotent writes: recovery", () => {
  it("never stores a 429, so the same key runs again later", async () => {
    const cookie = await signIn(api, "later@example.com", "198.51.100.16");
    const key = uuidv7();
    expect((await post(cookie, key, "/later")).status).toBe(429);
    expect((await post(cookie, key, "/later")).status).toBe(201);
  });

  it("takes over a claim whose request died more than a minute ago", async () => {
    const cookie = await signIn(api, "crash@example.com", "198.51.100.17");
    const key = uuidv7();
    const id = (await api.database.db.select({ id: user.id }).from(user).where(eq(user.email, "crash@example.com")))[0]?.id ?? "";
    await api.database.db.insert(idempotencyKeys).values({ key, userId: id, method: "POST", path: "/t", status: 0, createdAt: sql`now() - interval '2 minutes'` });
    expect((await post(cookie, key)).status).toBe(201);
  });
});

describe("rate limits", () => {
  it("holds under parallel requests: exactly the limit get through", async () => {
    const cookie = await signIn(api, "flood@example.com", "198.51.100.18");
    const allowed = Math.ceil(PER_HOUR.review / 2);
    const results = await Promise.all(Array.from({ length: allowed + 3 }, () => post(cookie, uuidv7())));
    expect(results.filter((r) => r.status === 201)).toHaveLength(allowed);
  });

  it("lets a New member write half the hourly limit, then answers 429 with Retry-After", async () => {
    const cookie = await signIn(api, "busy@example.com", "198.51.100.14");
    const allowed = Math.ceil(PER_HOUR.review / 2);
    for (let i = 0; i < allowed; i++) expect((await post(cookie, uuidv7())).status).toBe(201);
    const over = await post(cookie, uuidv7());
    expect(over.status).toBe(429);
    expect(over.headers.get("retry-after")).toBe("3600");
  });
});

describe("trust levels", () => {
  it("lifts a verified 7-day-old account with 3 approved contributions to Member", async () => {
    await signIn(api, "grow@example.com", "198.51.100.15");
    const id = await userId("grow@example.com");
    const db = api.database.db;
    for (let i = 0; i < 3; i++) await db.insert(reputationEvents).values({ id: uuidv7(), userId: id, kind: "approved", ref: { type: "review", id: uuidv7() } });
    expect(await refreshTrust(db, id)).toBe(0); // brand new
    expect(await refreshTrust(db, id, new Date(Date.now() + 8 * 86_400_000))).toBe(1);
    expect((await db.select({ t: user.trustLevel }).from(user).where(eq(user.id, id)))[0]?.t).toBe(1);
  });
});

describe("screening", () => {
  const member = { trustLevel: 1, role: "member" as const, approved: 5 };
  const newbie = { trustLevel: 0, role: "member" as const, approved: 0 };
  const ok: Screener = async () => ({ verdict: "ok", reasons: [], altText: "A kangaroo by the path", costUsd: 0.001 });

  it("catches links, spam phrases, phone numbers and emails without AI", () => {
    expect(ruleReasons("Great walk! www.cheap-boots.shop")).toContain("spam");
    expect(ruleReasons("Call me on 0412 345 678")).toContain("private_info");
    expect(ruleReasons("Muddy after rain, views were great")).toEqual([]);
  });

  it("publishes a Member's clean post and returns the AI's alt text", async () => {
    const r = await screenPost({ db: api.database.db, screener: ok, capUsd: 5 }, { kind: "photo", imageWebpBase64: "AA" }, member);
    expect(r).toEqual({ state: "live", reasons: [], altText: "A kangaroo by the path" });
  });

  it("holds every New member's post, and anything the AI flags", async () => {
    expect((await screenPost({ db: api.database.db, screener: ok, capUsd: 5 }, { kind: "review", text: "Lovely" }, newbie)).state).toBe("pending");
    const flag: Screener = async () => ({ verdict: "flag", reasons: ["abuse"], costUsd: 0.001 });
    expect(await screenPost({ db: api.database.db, screener: flag, capUsd: 5 }, { kind: "review", text: "x" }, member)).toMatchObject({ state: "pending", reasons: ["abuse"] });
  });

  it("fails closed when the AI errors", async () => {
    const broken: Screener = async () => ({ verdict: "error", reasons: [], costUsd: 0 });
    expect(await screenPost({ db: api.database.db, screener: broken, capUsd: 5 }, { kind: "review", text: "Nice" }, member)).toMatchObject({ state: "pending", reasons: ["ai_unavailable"] });
  });

  it("stops calling the AI once the month's cap is spent; Members still publish, New members wait", async () => {
    const db = api.database.db;
    const now = () => new Date("2027-01-15T00:00:00Z");
    await db.insert(aiUsage).values({ month: "2027-01", usd: 5 }).onConflictDoNothing();
    const spy = vi.fn(ok);
    expect((await screenPost({ db, screener: spy, capUsd: 5, now }, { kind: "review", text: "Nice" }, member)).state).toBe("live");
    expect((await screenPost({ db, screener: spy, capUsd: 5, now }, { kind: "review", text: "Nice" }, newbie)).state).toBe("pending");
    expect(spy).not.toHaveBeenCalled();
  });

  it("never spends past the cap when posts are screened in parallel", async () => {
    const db = api.database.db;
    const now = () => new Date("2027-03-01T00:00:00Z");
    const spy = vi.fn(ok);
    await Promise.all(Array.from({ length: 5 }, () => screenPost({ db, screener: spy, capUsd: 0.004, now }, { kind: "review", text: "Nice" }, member)));
    expect(spy).toHaveBeenCalledTimes(2); // 2 × the 0.002 estimate fits under 0.004
  });

  it("lets a New member's condition report go live, and stops holding after 3 approved posts", async () => {
    const deps = { db: api.database.db, screener: ok, capUsd: 5 };
    expect((await screenPost(deps, { kind: "condition", text: "Muddy near the top" }, newbie)).state).toBe("live");
    expect((await screenPost(deps, { kind: "review", text: "Lovely" }, { ...newbie, approved: 3 })).state).toBe("live");
  });

  it("never publishes a photo unchecked: with no AI it waits for a person, even from a Member (stewards excepted)", async () => {
    expect(await screenPost({ db: api.database.db, capUsd: 5 }, { kind: "photo", imageWebpBase64: "AA" }, member)).toMatchObject({ state: "pending", reasons: ["ai_unavailable"] });
    expect((await screenPost({ db: api.database.db, capUsd: 5 }, { kind: "photo", imageWebpBase64: "AA" }, { ...member, role: "steward" })).state).toBe("live");
  });

  it("adds each call's cost to the month's spend", async () => {
    const db = api.database.db;
    const now = () => new Date("2027-02-01T00:00:00Z");
    await screenPost({ db, screener: ok, capUsd: 5, now }, { kind: "review", text: "Nice" }, member);
    await screenPost({ db, screener: ok, capUsd: 5, now }, { kind: "review", text: "Nice" }, member);
    const [row] = await db.select().from(aiUsage).where(eq(aiUsage.month, "2027-02"));
    expect(row?.calls).toBe(2);
    expect(row?.usd).toBeCloseTo(0.002, 6);
  });
});
