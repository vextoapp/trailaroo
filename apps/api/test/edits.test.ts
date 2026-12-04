import { apiReviewListSchema, apiTrailSchema } from "@trailaroo/core/api";
import { trailFile } from "@trailaroo/core/trails";
import { conditionReports, eq, moderationActions, reviews, user } from "@trailaroo/db";
import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { browser, signIn, testApi } from "./helpers";

let api: Awaited<ReturnType<typeof testApi>>;
const slug = trailFile.trails[3]?.slug ?? "";
let trusted = "";
let newbie = "";
beforeAll(async () => {
  api = await testApi({ STAFF_EMAILS: "editor@example.com" });
  trusted = await signIn(api, "editor@example.com", "192.0.2.90");
  newbie = await signIn(api, "fresh@example.com", "192.0.2.91");
}, 60_000);
afterAll(() => api.database.close());

const post = (cookie: string, path: string, body: object) => api.app.request(path, { method: "POST", headers: browser({ cookie, "Idempotency-Key": uuidv7() }), body: JSON.stringify(body) });
const trail = async () => apiTrailSchema.parse(await (await api.app.request(`/v1/trails/${slug}`)).json());
const reporters = async (n: number) => Promise.all(Array.from({ length: n }, (_, i) => signIn(api, `rep${i}-${Math.random().toString(36).slice(2, 6)}@example.com`, `198.18.0.${i + 1}`)));

describe("suggest an edit", () => {
  it("puts a trusted member's description live at once, credited, with the old one kept", async () => {
    const res = await post(trusted, `/v1/trails/${slug}/suggestions`, { field: "description", value: "A gentle loop past the old dairy, best in spring." });
    expect(await res.json()).toMatchObject({ state: "live" });
    expect(await trail()).toMatchObject({ description: "A gentle loop past the old dairy, best in spring.", descriptionBy: ["editor"] });
  });

  it("holds a new member's suggestion for a moderator and changes nothing yet", async () => {
    const before = (await trail()).description;
    const res = await post(newbie, `/v1/trails/${slug}/suggestions`, { field: "description", value: "Something else entirely." });
    expect(await res.json()).toMatchObject({ state: "pending" });
    expect((await trail()).description).toBe(before);
    expect(await (await post(newbie, `/v1/trails/${slug}/suggestions`, { field: "name", value: "New name" })).json()).toMatchObject({ state: "pending" });
  });
});

describe("reports", () => {
  it("hides a review after reports from 3 different people, not 3 from one, and logs it", async () => {
    const posted = await post(trusted, `/v1/trails/${slug}/reviews`, { rating: 2, body: "Reported soon", hikedOn: "2026-07-01" });
    const { id } = (await posted.json()) as { id: string };
    const [a, b, c] = await reporters(3);
    expect(await (await post(a ?? "", "/v1/reports", { targetType: "review", targetId: id, reason: "spam" })).json()).toMatchObject({ outcome: "queued" });
    expect((await post(a ?? "", "/v1/reports", { targetType: "review", targetId: id, reason: "abuse" })).status).toBe(409);
    expect(await (await post(b ?? "", "/v1/reports", { targetType: "review", targetId: id, reason: "spam" })).json()).toMatchObject({ outcome: "queued" });
    expect(await (await post(c ?? "", "/v1/reports", { targetType: "review", targetId: id, reason: "spam" })).json()).toMatchObject({ outcome: "hidden" });
    const [row] = await api.database.db.select({ s: reviews.moderationState }).from(reviews).where(eq(reviews.id, id));
    expect(row?.s).toBe("hidden");
    const list = apiReviewListSchema.parse(await (await api.app.request(`/v1/trails/${slug}/reviews`)).json());
    expect(list.reviews.map((r) => r.id)).not.toContain(id);
    const log = await api.database.db.select().from(moderationActions).where(eq(moderationActions.targetId, id));
    expect(log).toMatchObject([{ action: "hide", by: "system" }]);
  });

  it("keeps a reported closure visible, marked disputed", async () => {
    const r = await post(newbie, `/v1/trails/${slug}/conditions`, { type: "closed" });
    const { id } = (await r.json()) as { id: string };
    for (const cookie of await reporters(3)) await post(cookie, "/v1/reports", { targetType: "condition", targetId: id, reason: "wrong_info" });
    const [row] = await api.database.db.select({ s: conditionReports.moderationState, d: conditionReports.disputed }).from(conditionReports).where(eq(conditionReports.id, id));
    expect(row).toEqual({ s: "live", d: true });
  });

  it("takes back a community description after 3 reports", async () => {
    const res = await post(trusted, `/v1/trails/${slug}/suggestions`, { field: "description", value: "Spam description to be reported." });
    const { id } = (await res.json()) as { id: string };
    for (const cookie of await reporters(3)) await post(cookie, "/v1/reports", { targetType: "description", targetId: id, reason: "spam" });
    expect((await trail()).description).not.toBe("Spam description to be reported.");
  });

  it("queues a report about a trail or a person without hiding anything", async () => {
    const [[a], editor] = [await reporters(1), await api.database.db.select({ id: user.id }).from(user).where(eq(user.email, "editor@example.com"))];
    expect(await (await post(a ?? "", "/v1/reports", { targetType: "trail", targetId: slug, reason: "closed", note: "Bridge out" })).json()).toMatchObject({ outcome: "queued" });
    expect(await (await post(a ?? "", "/v1/reports", { targetType: "user", targetId: editor[0]?.id ?? "", reason: "abuse" })).json()).toMatchObject({ outcome: "queued" });
  });
});
