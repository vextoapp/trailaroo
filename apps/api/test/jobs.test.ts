import { apiReviewListSchema } from "@trailaroo/core/api";
import { trailFile } from "@trailaroo/core/trails";
import { aiUsage, editSuggestions, eq, idempotencyKeys, photos, reputationEvents, reviewSummaries, reviews, trails, user } from "@trailaroo/db";
import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkCitations, runSummaries, type Summariser, type SummaryInput, type SummaryOutput } from "../src/jobs/summaries";
import { runSweeps } from "../src/jobs/sweeps";
import { pendingKey } from "../src/photos/process";
import { disabledStore } from "../src/photos/storage";
import { testApi } from "./helpers";

let api: Awaited<ReturnType<typeof testApi>>;
const db = () => api.database.db;
beforeAll(async () => {
  api = await testApi();
}, 60_000);
afterAll(() => api.database.close());

const DAY = 86_400_000;
async function person(overrides: Partial<typeof user.$inferInsert> = {}) {
  const id = uuidv7();
  await db().insert(user).values({ id, name: "Hiker", email: `${id}@example.com`, handle: `h${id.slice(-10)}`, emailVerified: true, ...overrides });
  return id;
}
async function trailId(i: number) {
  const [t] = await db().select({ id: trails.id }).from(trails).where(eq(trails.slug, trailFile.trails[i]?.slug ?? ""));
  return t?.id ?? "";
}
/** n live reviews with text, one person, a different hike date each. */
async function seedReviews(trail: string, n: number, start = 1) {
  const author = await person();
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const id = uuidv7();
    ids.push(id);
    await db().insert(reviews).values({ id, trailId: trail, userId: author, rating: 4, body: `Review ${start + i}: steep last climb, great views.`, hikedOn: `2026-0${1 + Math.floor((start + i) / 28)}-${String(((start + i) % 28) + 1).padStart(2, "0")}`, moderationState: "live" });
  }
  return ids;
}
/** A fake summariser: records what it was asked, answers with `answer`. */
function fake(answer: (input: SummaryInput) => SummaryOutput | undefined) {
  const calls: SummaryInput[] = [];
  const summariser: Summariser = async (input) => {
    calls.push(input);
    return { output: answer(input), costUsd: 0.001 };
  };
  return { summariser, calls };
}
const good = () => ({ sentences: [{ text: "Hikers praise the views.", sources: [1, 2] }, { text: "Several mention a steep last climb.", sources: [3] }] });

describe("AI review summaries", () => {
  it("doesn't summarise a trail with 9 reviews", async () => {
    const t = await trailId(10);
    await seedReviews(t, 9);
    const { summariser, calls } = fake(good);
    await runSummaries({ db: db(), summariser, capUsd: 5 });
    expect(calls.filter((c) => c.trailName === trailFile.trails[10]?.name)).toHaveLength(0);
  });

  it("writes one at 10 reviews, shows it with numbered sources, and doesn't call again with nothing new", async () => {
    const t = await trailId(11);
    await seedReviews(t, 10);
    const { summariser, calls } = fake(good);
    const run = await runSummaries({ db: db(), summariser, capUsd: 5 });
    expect(run.written).toBeGreaterThanOrEqual(1);
    expect(calls.find((c) => c.trailName === trailFile.trails[11]?.name)?.reviews).toHaveLength(10);
    const list = apiReviewListSchema.parse(await (await api.app.request(`/v1/trails/${trailFile.trails[11]?.slug}/reviews`)).json());
    expect(list.aiSummary).toMatchObject({ reviewCount: 10, sentences: [{ text: "Hikers praise the views.", sources: [1, 2] }, { sources: [3] }] });
    expect(list.aiSummary?.sources).toHaveLength(3);
    expect(list.aiSummary?.sources[0]?.excerpt).toMatch(/^Review \d+:/);

    const again = fake(good);
    await runSummaries({ db: db(), summariser: again.summariser, capUsd: 5 });
    expect(again.calls.find((c) => c.trailName === trailFile.trails[11]?.name)).toBeUndefined();
  });

  it("never saves a summary that cites a review it wasn't given", async () => {
    const t = await trailId(12);
    await seedReviews(t, 10, 40);
    const { summariser } = fake(() => ({ sentences: [{ text: "Made up.", sources: [99] }] }));
    const run = await runSummaries({ db: db(), summariser, capUsd: 5 });
    expect(run.rejected).toBeGreaterThanOrEqual(1);
    expect(await db().select().from(reviewSummaries).where(eq(reviewSummaries.trailId, t))).toEqual([]);
  });

  it("makes no call once the month's AI cap is spent", async () => {
    const t = await trailId(13);
    await seedReviews(t, 10, 80);
    await db().insert(aiUsage).values({ month: new Date().toISOString().slice(0, 7), usd: 5 }).onConflictDoUpdate({ target: aiUsage.month, set: { usd: 5 } });
    const { summariser, calls } = fake(good);
    const run = await runSummaries({ db: db(), summariser, capUsd: 5 });
    expect(calls).toHaveLength(0);
    expect(run.capReached).toBe(true);
    await db().update(aiUsage).set({ usd: 0 });
  });

  it("hides the summary when a review it cites is removed", async () => {
    const slug = trailFile.trails[14]?.slug ?? "";
    const ids = await seedReviews(await trailId(14), 11, 120);
    await runSummaries({ db: db(), summariser: fake(good).summariser, capUsd: 5 });
    const read = async () => apiReviewListSchema.parse(await (await api.app.request(`/v1/trails/${slug}/reviews`)).json()).aiSummary;
    expect(await read()).not.toBeNull();
    // The model saw the newest first, so source 1 is the last review seeded.
    await db().update(reviews).set({ moderationState: "removed" }).where(eq(reviews.id, ids.at(-1) ?? ""));
    expect(await read()).toBeNull();
    // The next run sees the count changed and writes a fresh one from the reviews still live.
    await runSummaries({ db: db(), summariser: fake(good).summariser, capUsd: 5 });
    expect(await read()).toMatchObject({ reviewCount: 10 });
  });

  it("records which model wrote the summary", async () => {
    const t = await trailId(15);
    await seedReviews(t, 10, 200);
    const summariser: Summariser = async () => ({ output: good(), costUsd: 0, model: "@cf/test-model" });
    await runSummaries({ db: db(), summariser, capUsd: 5 });
    const [row] = await db().select({ model: reviewSummaries.model }).from(reviewSummaries).where(eq(reviewSummaries.trailId, t));
    expect(row?.model).toBe("@cf/test-model");
  });

  it("checks citations: 1–3 sentences, each with a source it was given", () => {
    const ids = ["a", "b"];
    expect(checkCitations({ sentences: [{ text: "Ok.", sources: [2, 2, 1] }] }, ids)).toEqual([{ text: "Ok.", sources: ["b", "a"] }]);
    expect(checkCitations({ sentences: [{ text: "No source.", sources: [] }] }, ids)).toBeUndefined();
    expect(checkCitations({ sentences: [{ text: "Zero.", sources: [0] }] }, ids)).toBeUndefined();
    expect(checkCitations({ sentences: [] }, ids)).toBeUndefined();
    expect(checkCitations({ sentences: Array.from({ length: 4 }, () => ({ text: "x", sources: [1] })) }, ids)).toBeUndefined();
  });
});

describe("nightly sweep", () => {
  it("clears old keys, unposted photos, deleted accounts and closed review windows, and lifts trust by age", async () => {
    const now = new Date();
    const keeper = await person();
    const oldKey = uuidv7();
    const newKey = uuidv7();
    await db().insert(idempotencyKeys).values([
      { key: oldKey, userId: keeper, method: "POST", path: "/x", status: 201, createdAt: new Date(now.getTime() - 8 * DAY) },
      { key: newKey, userId: keeper, method: "POST", path: "/x", status: 201 },
    ]);

    const orphan = uuidv7();
    await db().insert(photos).values({ id: orphan, ownerId: keeper, width: 1, height: 1, placeholder: "", altText: "x", createdAt: new Date(now.getTime() - 25 * 3_600_000) });
    await api.store.put("private", pendingKey(orphan, 960), new Uint8Array([1]), "image/webp");

    const leaver = await person({ deletedAt: new Date(now.getTime() - 31 * DAY) });
    const recent = await person({ deletedAt: new Date(now.getTime() - 2 * DAY) });

    const veteran = await person({ createdAt: new Date(now.getTime() - 8 * DAY) });
    for (let i = 0; i < 3; i++) await db().insert(reputationEvents).values({ id: uuidv7(), userId: veteran, kind: "approved", ref: { type: "review", id: uuidv7() } });

    const suggestion = uuidv7();
    await db().insert(editSuggestions).values({ id: suggestion, trailId: await trailId(15), userId: keeper, field: "description", value: "x", state: "live", reviewWindowEndsAt: new Date(now.getTime() - 1000) });

    const run = await runSweeps({ db: db(), store: api.store });
    const keys = (await db().select({ key: idempotencyKeys.key }).from(idempotencyKeys)).map((k) => k.key);
    expect(keys).toContain(newKey);
    expect(keys).not.toContain(oldKey);
    expect((await db().select({ d: photos.deletedAt }).from(photos).where(eq(photos.id, orphan)))[0]?.d).not.toBeNull();
    expect(await api.store.get("private", pendingKey(orphan, 960))).toBeUndefined();
    const ids = (await db().select({ id: user.id }).from(user)).map((u) => u.id);
    expect(ids).not.toContain(leaver);
    expect(ids).toContain(recent);
    expect((await db().select({ l: user.trustLevel }).from(user).where(eq(user.id, veteran)))[0]?.l).toBe(1);
    expect((await db().select({ s: editSuggestions.state }).from(editSuggestions).where(eq(editSuggestions.id, suggestion)))[0]?.s).toBe("accepted");
    expect(run.accounts).toBeGreaterThanOrEqual(1);

    // Safe to run twice.
    await expect(runSweeps({ db: db(), store: api.store })).resolves.toMatchObject({ accounts: 0, windowsClosed: 0 });
  });

  it("leaves photos and deleted accounts alone when it can't delete files", async () => {
    const leaver = await person({ deletedAt: new Date(Date.now() - 40 * DAY) });
    const run = await runSweeps({ db: db(), store: disabledStore });
    expect(run).toMatchObject({ photosSkipped: true, accounts: 0 });
    expect((await db().select({ id: user.id }).from(user).where(eq(user.id, leaver))).length).toBe(1);
    await runSweeps({ db: db(), store: api.store });
  });

  it("recounts a trail's rating when a deleted account's reviews go", async () => {
    const slug = trailFile.trails[16]?.slug ?? "";
    const t = await trailId(16);
    const fan = await person();
    const critic = await person({ deletedAt: new Date(Date.now() - 31 * DAY) });
    await db().insert(reviews).values([
      { id: uuidv7(), trailId: t, userId: fan, rating: 5, hikedOn: "2026-03-01", moderationState: "live" },
      { id: uuidv7(), trailId: t, userId: critic, rating: 1, hikedOn: "2026-03-02", moderationState: "live" },
    ]);
    await runSweeps({ db: db(), store: api.store });
    const [row] = await db().select({ rating: trails.ratingAvg, n: trails.ratingCount }).from(trails).where(eq(trails.slug, slug));
    expect(row).toMatchObject({ rating: 5, n: 1 });
  });
});
