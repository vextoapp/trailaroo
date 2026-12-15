import { apiConditionListSchema, apiConditionSchema } from "@trailaroo/core/api";
import { trailFile } from "@trailaroo/core/trails";
import { conditionReports, eq, sql, user } from "@trailaroo/db";
import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { browser, signIn, testApi } from "./helpers";

let api: Awaited<ReturnType<typeof testApi>>;
const trail = trailFile.trails.find((t) => t.pois?.some((p) => p.kind === "water"));
if (!trail) throw new Error("no trail with a water point");
const water = trail.pois?.find((p) => p.kind === "water")?.osm ?? "";
/** A unique note per report. Letters only: random digits can look like a phone number, which holds the report. */
let notes = 0;
const note = () => "abcdefghijklmnopqrstuvwxyz"[notes++];
let newbie = "";
let other = "";
let steward = "";
beforeAll(async () => {
  api = await testApi({ STAFF_EMAILS: "ranger@example.com" });
  newbie = await signIn(api, "first@example.com", "192.0.2.80");
  other = await signIn(api, "second@example.com", "192.0.2.81");
  steward = await signIn(api, "ranger@example.com", "192.0.2.82");
}, 60_000);
afterAll(() => api.database.close());

const post = (cookie: string, body: object) =>
  api.app.request(`/v1/trails/${trail.slug}/conditions`, { method: "POST", headers: browser({ cookie, "Idempotency-Key": uuidv7() }), body: JSON.stringify(body) });
const vote = (cookie: string, id: string, v: "still" | "gone") => api.app.request(`/v1/conditions/${id}/${v}`, { method: "POST", headers: browser({ cookie, "Idempotency-Key": uuidv7() }) });
const list = async () => apiConditionListSchema.parse(await (await api.app.request(`/v1/trails/${trail.slug}/conditions`)).json());
/** The report from a 2xx answer; any other answer fails with its status and body, so a rare CI failure says what happened. */
const made = async (r: Response) => {
  const body: unknown = await r.json();
  if (!r.ok) throw new Error(`expected a report, got ${r.status}: ${JSON.stringify(body)}`);
  return apiConditionSchema.parse(body);
};

describe("condition reports", () => {
  it("shows a New member's closure at once, marked unconfirmed, with no expiry", async () => {
    const r = await made(await post(newbie, { type: "closed", note: "Gate locked at the car park" }));
    expect(r).toMatchObject({ type: "closed", unconfirmed: true, expiresAt: null, state: "live", author: "first" });
    expect((await list()).map((x) => x.id)).toContain(r.id);
  });

  it("never shows an expired report, even before the sweep runs", async () => {
    const r = await made(await post(newbie, { type: "muddy" }));
    await api.database.db.update(conditionReports).set({ expiresAt: sql`now() - interval '1 minute'` }).where(eq(conditionReports.id, r.id));
    expect((await list()).map((x) => x.id)).not.toContain(r.id);
  });

  it("a trusted confirmation removes 'unconfirmed'; the author can't confirm their own", async () => {
    const r = await made(await post(newbie, { type: "fallen-tree" }));
    expect((await vote(newbie, r.id, "still")).status).toBe(400);
    const after = await made(await vote(steward, r.id, "still"));
    expect(after).toMatchObject({ unconfirmed: false, confirmations: 1 });
  });

  it("clears at once for a steward; other Members need 3 different 'Gone now' votes; new accounts don't count", async () => {
    const a = await made(await post(newbie, { type: "overgrown" }));
    expect(await (await vote(steward, a.id, "gone")).json()).toEqual({ cleared: true });
    const b = await made(await post(newbie, { type: "snow" }));
    const voters = [other, await signIn(api, "third@example.com", "192.0.2.83"), await signIn(api, "fourth@example.com", "192.0.2.84")];
    for (const v of voters) expect(await (await vote(v, b.id, "gone")).json()).toEqual({ cleared: false }); // all New: not counted
    await api.database.db.update(user).set({ trustLevel: 1 }).where(sql`${user.email} in ('second@example.com', 'third@example.com', 'fourth@example.com')`);
    const c2 = await made(await post(newbie, { type: "markers-missing" }));
    expect(await (await vote(voters[0] ?? "", c2.id, "gone")).json()).toEqual({ cleared: false });
    expect(await (await vote(voters[0] ?? "", c2.id, "gone")).json()).toEqual({ cleared: false }); // the same person twice counts once
    expect(await (await vote(voters[1] ?? "", c2.id, "gone")).json()).toEqual({ cleared: false });
    expect(await (await vote(voters[2] ?? "", c2.id, "gone")).json()).toEqual({ cleared: true });
    expect((await list()).map((x) => x.id)).not.toContain(c2.id);
  });

  it("never clears a safety report by votes: it's marked disputed for a steward instead", async () => {
    const r = await made(await post(newbie, { type: "flooded", note: `creek ${note()}` }));
    for (const v of [other]) expect(await (await vote(v, r.id, "gone")).json()).toEqual({ cleared: false });
    expect((await list()).find((x) => x.id === r.id)).toMatchObject({ disputed: true });
  });

  it("marks a Member's closure unconfirmed; only Trusted members and stewards post closures as confirmed", async () => {
    const memberClosure = await made(await post(other, { type: "closed", note: `member ${note()}` }));
    expect(memberClosure.unconfirmed).toBe(true);
    const stewardClosure = await made(await post(steward, { type: "closed" }));
    expect(stewardClosure.unconfirmed).toBe(false);
  });

  it("allows one current report per person, trail and type", async () => {
    const fresh = await signIn(api, "once@example.com", "192.0.2.85");
    expect((await post(fresh, { type: "wildlife-hazard" })).status).toBe(201);
    expect((await post(fresh, { type: "wildlife-hazard" })).status).toBe(409);
  });

  it("ignores 'Still there' from new accounts, and never extends a report past twice its life", async () => {
    const r = await made(await post(steward, { type: "muddy", note: `mud ${note()}` }));
    const brandNew = await signIn(api, "sock@example.com", "192.0.2.86");
    expect(await made(await vote(brandNew, r.id, "still"))).toMatchObject({ confirmations: 0 });
    await api.database.db.update(conditionReports).set({ createdAt: sql`now() - interval '5 days 23 hours'` }).where(eq(conditionReports.id, r.id));
    const after = await made(await vote(other, r.id, "still")); // other is a Member now
    const life = (new Date(after.expiresAt ?? 0).getTime() - Date.now()) / 3_600_000;
    expect(life).toBeLessThan(2); // capped at 6 days from creation, not 3 days from now
  });

  it("pins water reports to one of the trail's water points, for 7 days", async () => {
    expect((await post(newbie, { type: "tank-empty" })).status).toBe(400);
    expect((await post(newbie, { type: "tank-empty", waterPoi: "n1" })).status).toBe(400);
    const r = await made(await post(newbie, { type: "tank-empty", waterPoi: water }));
    expect(r.kind).toBe("water");
    expect(r.waterPoi).toBe(water);
    const days = (new Date(r.expiresAt ?? 0).getTime() - new Date(r.createdAt).getTime()) / 86_400_000;
    expect(Math.round(days)).toBe(7);
  });

  it("refuses unknown types and needs a session", async () => {
    const fresh = await signIn(api, "types@example.com", "192.0.2.87");
    expect((await post(fresh, { type: "unicorns" })).status).toBe(400);
    expect((await post("", { type: "muddy" })).status).toBe(401);
  });

  it("drops reports from deleted accounts", async () => {
    const r = await made(await post(other, { type: "overgrown", note: "deleted soon" }));
    await api.database.db.update(user).set({ deletedAt: new Date() }).where(eq(user.email, "second@example.com"));
    expect((await list()).map((x) => x.id)).not.toContain(r.id);
  });
});
