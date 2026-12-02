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
const made = async (r: Response) => apiConditionSchema.parse(await r.json());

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

  it("clears at once for a steward; others need 3 different 'Gone now' votes", async () => {
    const a = await made(await post(newbie, { type: "overgrown" }));
    expect(await (await vote(steward, a.id, "gone")).json()).toEqual({ cleared: true });
    const b = await made(await post(newbie, { type: "snow" }));
    expect(await (await vote(other, b.id, "gone")).json()).toEqual({ cleared: false });
    expect(await (await vote(other, b.id, "gone")).json()).toEqual({ cleared: false }); // the same person twice counts once
    const third = await signIn(api, "third@example.com", "192.0.2.83");
    const fourth = await signIn(api, "fourth@example.com", "192.0.2.84");
    expect(await (await vote(third, b.id, "gone")).json()).toEqual({ cleared: false });
    expect(await (await vote(fourth, b.id, "gone")).json()).toEqual({ cleared: true });
    expect((await list()).map((x) => x.id)).not.toContain(b.id);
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
    expect((await post(newbie, { type: "unicorns" })).status).toBe(400);
    expect((await post("", { type: "muddy" })).status).toBe(401);
  });

  it("drops reports from deleted accounts", async () => {
    const r = await made(await post(other, { type: "markers-missing" }));
    await api.database.db.update(user).set({ deletedAt: new Date() }).where(eq(user.email, "second@example.com"));
    expect((await list()).map((x) => x.id)).not.toContain(r.id);
  });
});
