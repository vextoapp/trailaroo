import { apiContributionsSchema, apiModLogSchema, apiModQueueSchema, apiTrailSchema } from "@trailaroo/core/api";
import { trailFile } from "@trailaroo/core/trails";
import { and, conditionReports, eq, moderationActions, reports, reputationEvents, reviews, sql, user } from "@trailaroo/db";
import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pendingKey, variantKey } from "../src/photos/process";
import { releasePhoto, withdrawPhoto } from "../src/photos/routes";
import { browser, signIn, testApi } from "./helpers";

let api: Awaited<ReturnType<typeof testApi>>;
const slug = trailFile.trails[4]?.slug ?? "";
let sam = ""; // staff
let jo = ""; // staff
let member = "";
let author = "";
let ip = 10;
const fresh = (name: string) => signIn(api, `${name}-${Math.random().toString(36).slice(2, 7)}@example.com`, `198.51.100.${ip++}`);
beforeAll(async () => {
  api = await testApi({ STAFF_EMAILS: "sam@example.com,jo@example.com" });
  sam = await signIn(api, "sam@example.com", "192.0.2.50");
  jo = await signIn(api, "jo@example.com", "192.0.2.51");
  member = await fresh("member");
  author = await fresh("author");
}, 60_000);
afterAll(() => api.database.close());

const post = (cookie: string, path: string, body: object) => api.app.request(path, { method: "POST", headers: browser({ cookie, "Idempotency-Key": uuidv7() }), body: JSON.stringify(body) });
const get = (cookie: string, path: string) => api.app.request(path, { headers: browser({ cookie }) });
const queue = async (cookie: string, tab = "held") => apiModQueueSchema.parse(await (await get(cookie, `/v1/moderation/queue?tab=${tab}`)).json());
let day = 1;
const review = async (cookie: string, body = "Lovely walk with views over the valley.") => {
  const res = await post(cookie, `/v1/trails/${slug}/reviews`, { rating: 4, body, hikedOn: `2026-0${1 + Math.floor(day / 28)}-${String((day++ % 28) + 1).padStart(2, "0")}` });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
};
const stateOf = async (id: string) => (await api.database.db.select({ s: reviews.moderationState }).from(reviews).where(eq(reviews.id, id)))[0]?.s;

describe("who may moderate", () => {
  it("refuses the queue to members and signed-out people", async () => {
    expect((await get(member, "/v1/moderation/queue")).status).toBe(403);
    expect((await api.app.request("/v1/moderation/queue")).status).toBe(401);
    expect((await post(member, "/v1/moderation/review/00000000-0000-7000-8000-000000000000", { action: "approve" })).status).toBe(403);
  });

  it("refuses a decision made as another moderator", async () => {
    const id = await review(await fresh("whom"), "Decided by whom?");
    const headers = browser({ cookie: sam, "Idempotency-Key": uuidv7(), "X-Account-Id": "someone-else" });
    for (const path of [`/v1/moderation/review/${id}`, `/v1/appeals/${id}/decide`]) {
      const res = await api.app.request(path, { method: "POST", headers, body: JSON.stringify({ action: "approve" }) });
      expect([res.status, await res.json()]).toEqual([409, { error: "wrong_account" }]);
    }
    expect(await stateOf(id)).toBe("pending");
  });

  it("won't let a moderator decide on their own post", async () => {
    const id = await review(sam, "My own review as staff.");
    expect((await post(sam, `/v1/moderation/review/${id}`, { action: "remove", reason: "spam" })).status).toBe(403);
  });
});

describe("held posts", () => {
  it("shows a new member's review with why it waits, and approving puts it live and logs it", async () => {
    const id = await review(author);
    const held = await queue(sam);
    const item = held.items.find((i) => i.targetId === id);
    expect(item).toMatchObject({ targetType: "review", state: "pending", rating: 4, canAct: true });
    expect(item?.reasons).toContain("new_member");
    expect(held.counts.held).toBeGreaterThan(0);
    expect((await post(sam, `/v1/moderation/review/${id}`, { action: "approve" })).status).toBe(200);
    expect(await stateOf(id)).toBe("live");
    const log = apiModLogSchema.parse(await (await get(jo, "/v1/moderation/log")).json());
    expect(log[0]).toMatchObject({ action: "approve", moderator: "sam", targetType: "review", trail: { slug } });
  });

  it("needs a reason to remove, and logs the moderator and reason", async () => {
    const id = await review(author, "Remove me.");
    expect((await post(sam, `/v1/moderation/review/${id}`, { action: "remove" })).status).toBe(400);
    expect((await post(sam, `/v1/moderation/review/${id}`, { action: "remove", reason: "off_topic", note: "About another trail" })).status).toBe(200);
    expect(await stateOf(id)).toBe("removed");
    const [row] = await api.database.db.select().from(moderationActions).where(eq(moderationActions.targetId, id));
    const [samRow] = await api.database.db.select({ id: user.id }).from(user).where(eq(user.email, "sam@example.com"));
    expect(row).toMatchObject({ action: "remove", reason: "off_topic", note: "About another trail", moderatorId: samRow?.id, by: "moderator" });
  });

  it("lifts a 7-day-old verified account to Member the moment its 3rd contribution is approved", async () => {
    const newbie = await fresh("newbie");
    const ids = [await review(newbie, "First."), await review(newbie, "Second."), await review(newbie, "Third.")];
    const [me] = await api.database.db.select({ id: user.id }).from(user).where(sql`${user.id} = (select user_id from reviews where id = ${ids[0]})`);
    await api.database.db.update(user).set({ createdAt: new Date(Date.now() - 8 * 86_400_000) }).where(eq(user.id, me?.id ?? ""));
    const level = async () => (await api.database.db.select({ l: user.trustLevel }).from(user).where(eq(user.id, me?.id ?? "")))[0]?.l;
    for (const id of ids.slice(0, 2)) await post(jo, `/v1/moderation/review/${id}`, { action: "approve" });
    expect(await level()).toBe(0);
    await post(jo, `/v1/moderation/review/${ids[2]}`, { action: "approve" });
    expect(await level()).toBe(1);
    // Approving again never counts twice.
    await post(jo, `/v1/moderation/review/${ids[2]}`, { action: "approve" });
    expect(await level()).toBe(1);
  });

  it("lists an unconfirmed closure for confirming, and confirming takes the mark off", async () => {
    const res = await post(author, `/v1/trails/${slug}/conditions`, { type: "closed", note: "Gate locked" });
    const { id } = (await res.json()) as { id: string };
    expect((await queue(jo)).items.find((i) => i.targetId === id)).toMatchObject({ targetType: "condition", kind: "closed" });
    expect((await post(jo, `/v1/moderation/condition/${id}`, { action: "confirm" })).status).toBe(200);
    const [row] = await api.database.db.select({ u: conditionReports.unconfirmed }).from(conditionReports).where(eq(conditionReports.id, id));
    expect(row?.u).toBe(false);
    expect((await queue(jo)).items.find((i) => i.targetId === id)).toBeUndefined();
  });
});

describe("reports and edits", () => {
  it("settles a report: dismissing puts a hidden review back", async () => {
    const id = await review(sam, "Reported but fine.");
    for (const c of [member, author, await fresh("r")]) await post(c, "/v1/reports", { targetType: "review", targetId: id, reason: "spam" });
    expect(await stateOf(id)).toBe("hidden");
    const item = (await queue(jo, "reported")).items.find((i) => i.targetId === id);
    expect(item?.reports).toHaveLength(3);
    await post(jo, `/v1/moderation/review/${id}`, { action: "approve" });
    expect(await stateOf(id)).toBe("live");
    expect((await queue(jo, "reported")).items.find((i) => i.targetId === id)).toBeUndefined();
  });

  it("accepting a name suggestion renames the trail", async () => {
    const res = await post(author, `/v1/trails/${slug}/suggestions`, { field: "name", value: "Renamed Loop Walk" });
    const { id } = (await res.json()) as { id: string };
    expect((await queue(sam, "edits")).items.find((i) => i.targetId === id)).toMatchObject({ kind: "name", text: "Renamed Loop Walk" });
    expect((await post(sam, `/v1/moderation/suggestion/${id}`, { action: "accept" })).status).toBe(200);
    const trail = apiTrailSchema.parse(await (await api.app.request(`/v1/trails/${slug}`)).json());
    expect(trail.name).toBe("Renamed Loop Walk");
    expect((await post(sam, `/v1/moderation/suggestion/${id}`, { action: "reject" })).status).toBe(409);
  });

  it("removing an accepted name takes it off the trail again", async () => {
    const res = await post(author, `/v1/trails/${slug}/suggestions`, { field: "name", value: "Rude Name Track" });
    const { id } = (await res.json()) as { id: string };
    await post(sam, `/v1/moderation/suggestion/${id}`, { action: "accept" });
    expect((await post(jo, `/v1/moderation/suggestion/${id}`, { action: "remove", reason: "abuse" })).status).toBe(200);
    // Back to the map data's name (as a removed description goes back to the map data's).
    expect(apiTrailSchema.parse(await (await api.app.request(`/v1/trails/${slug}`)).json()).name).toBe(trailFile.trails[4]?.name);
  });

  it("settles reports about things that don't exist, so they can't fill the tab", async () => {
    const ghost = "00000000-0000-7000-8000-00000000dead";
    await post(member, "/v1/reports", { targetType: "review", targetId: ghost, reason: "spam" });
    expect((await queue(sam, "reported")).items.find((i) => i.targetId === ghost)).toBeUndefined();
    const [r] = await api.database.db.select({ s: reports.state }).from(reports).where(eq(reports.targetId, ghost));
    expect(r?.s).toBe("dismissed");
  });
});

describe("photos", () => {
  it("keeps a withdrawn photo's copy, so restoring it publishes it again", async () => {
    const id = uuidv7();
    const bytes = new Uint8Array([1, 2, 3]);
    for (const w of [400, 960, 1600] as const) await api.store.put("private", pendingKey(id, w), bytes, "image/webp");
    await releasePhoto(api.database.db, api.store, id);
    await withdrawPhoto(api.database.db, api.store, id);
    expect(await api.store.get("public", variantKey(id, 960))).toBeUndefined();
    expect([...((await api.store.get("private", pendingKey(id, 960))) ?? [])]).toEqual([1, 2, 3]);
    await releasePhoto(api.database.db, api.store, id);
    expect([...((await api.store.get("public", variantKey(id, 960))) ?? [])]).toEqual([1, 2, 3]);
  });
});

describe("reported trails and people", () => {
  it("logs approving a reported trail page as dismissing its reports", async () => {
    await post(member, "/v1/reports", { targetType: "trail", targetId: slug, reason: "other", note: "Fine really" });
    expect((await post(sam, `/v1/moderation/trail/${slug}`, { action: "approve" })).status).toBe(200);
    const log = apiModLogSchema.parse(await (await get(sam, "/v1/moderation/log")).json());
    expect(log[0]).toMatchObject({ action: "dismiss_reports", targetType: "trail" });
  });
});

describe("reputation", () => {
  const upheld = async (id: string) =>
    (await api.database.db.select().from(reputationEvents).where(and(eq(reputationEvents.kind, "upheld_report"), sql`${reputationEvents.ref}->>'id' = ${id}`))).length;

  it("counts a removal against the author once, and approving it again restores it and lifts the penalty", async () => {
    const id = await review(author, "Twice removed.");
    expect((await post(sam, `/v1/moderation/review/${id}`, { action: "remove", reason: "spam" })).status).toBe(200);
    expect((await post(jo, `/v1/moderation/review/${id}`, { action: "remove", reason: "spam" })).status).toBe(409);
    expect(await upheld(id)).toBe(1);
    expect((await post(jo, `/v1/moderation/review/${id}`, { action: "approve" })).status).toBe(200);
    expect(await stateOf(id)).toBe("live");
    expect(await upheld(id)).toBe(0);
  });
});

describe("appeals", () => {
  it("lets the author appeal once; a different moderator decides when there is one", async () => {
    const id = await review(author, "Appeal this one.");
    await post(sam, `/v1/moderation/review/${id}`, { action: "remove", reason: "off_topic" });
    const mine = apiContributionsSchema.parse(await (await get(author, "/v1/me/contributions")).json());
    expect(mine.find((c) => c.targetId === id)).toMatchObject({ state: "removed", removedReason: "off_topic", canAppeal: true });
    expect((await post(member, "/v1/appeals", { targetType: "review", targetId: id, message: "Not mine" })).status).toBe(404);
    const res = await post(author, "/v1/appeals", { targetType: "review", targetId: id, message: "It is about this trail." });
    expect(res.status).toBe(201);
    const { id: appealId } = (await res.json()) as { id: string };
    expect((await post(author, "/v1/appeals", { targetType: "review", targetId: id, message: "Again" })).status).toBe(409);

    const forSam = (await queue(sam, "appeals")).items.find((i) => i.targetId === id);
    expect(forSam?.appeal).toMatchObject({ message: "It is about this trail.", removedBy: "sam", removedReason: "off_topic", canDecide: false });
    expect((await post(sam, `/v1/appeals/${appealId}/decide`, { decision: "restore" })).status).toBe(403);
    expect((await queue(jo, "appeals")).items.find((i) => i.targetId === id)?.appeal?.canDecide).toBe(true);
    expect((await post(jo, `/v1/appeals/${appealId}/decide`, { decision: "restore" })).status).toBe(200);
    expect(await stateOf(id)).toBe("live");
    const after = apiContributionsSchema.parse(await (await get(author, "/v1/me/contributions")).json());
    expect(after.find((c) => c.targetId === id)).toMatchObject({ state: "live", appeal: "restored", canAppeal: false });
  });

  it("won't take an appeal on something that wasn't removed", async () => {
    const id = await review(author, "Still waiting.");
    expect((await post(author, "/v1/appeals", { targetType: "review", targetId: id, message: "Why?" })).status).toBe(400);
  });
});

describe("staff", () => {
  it("can make someone a steward, who can then see the queue", async () => {
    const steward = await fresh("steward");
    const [u] = await api.database.db.select({ id: user.id }).from(user).orderBy(sql`${user.createdAt} desc`).limit(1);
    expect((await post(member, `/v1/users/${u?.id}/role`, { role: "steward" })).status).toBe(403);
    expect((await post(sam, `/v1/users/${u?.id}/role`, { role: "steward" })).status).toBe(200);
    expect((await get(steward, "/v1/moderation/queue")).status).toBe(200);
  });

  it("bans someone: signed out at once, and staff can't be banned", async () => {
    const bad = await fresh("bad");
    const [u] = await api.database.db.select({ id: user.id }).from(user).orderBy(sql`${user.createdAt} desc`).limit(1);
    expect((await get(bad, "/v1/me")).status).toBe(200);
    expect((await post(sam, `/v1/users/${u?.id}/ban`, { reason: "Spam account" })).status).toBe(200);
    expect((await get(bad, "/v1/me")).status).toBe(401);
    const [staff] = await api.database.db.select({ id: user.id }).from(user).where(eq(user.email, "jo@example.com"));
    expect((await post(sam, `/v1/users/${staff?.id}/ban`, { reason: "No" })).status).toBe(403);
  });
});
