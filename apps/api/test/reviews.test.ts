import { apiReviewListSchema, apiReviewSchema } from "@trailaroo/core/api";
import { trailFile } from "@trailaroo/core/trails";
import { eq, trails, user } from "@trailaroo/db";
import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { browser, signIn, testApi } from "./helpers";

let api: Awaited<ReturnType<typeof testApi>>;
const slug = trailFile.trails[0]?.slug ?? "";
const other = trailFile.trails[1]?.slug ?? "";
beforeAll(async () => {
  api = await testApi({ STAFF_EMAILS: "staff@example.com" });
}, 60_000);
afterAll(() => api.database.close());

const postReview = (cookie: string, body: object, s = slug, key = uuidv7()) =>
  api.app.request(`/v1/trails/${s}/reviews`, { method: "POST", headers: browser({ cookie, "Idempotency-Key": key }), body: JSON.stringify(body) });
const list = (q = "", cookie = "", s = slug) => api.app.request(`/v1/trails/${s}/reviews${q}`, { headers: cookie ? { cookie } : {} });
const listed = async (r: Response | Promise<Response>) => apiReviewListSchema.parse(await (await r).json());
const review = async (r: Response) => apiReviewSchema.parse(await r.json());
const trailRow = async (s = slug) => (await api.database.db.select().from(trails).where(eq(trails.slug, s)))[0];

describe("reviews", () => {
  let staff = "";
  beforeAll(async () => {
    staff = await signIn(api, "staff@example.com", "192.0.2.50");
  });

  it("holds a New member's review for a moderator; only its author sees it", async () => {
    const cookie = await signIn(api, "newbie@example.com", "192.0.2.51");
    const res = await postReview(cookie, { rating: 4, body: "Muddy near the top, great views." });
    expect(res.status).toBe(201);
    expect(await review(res)).toMatchObject({ rating: 4, state: "pending", author: { handle: "newbie" } });
    const mine = await listed(list("", cookie));
    expect(mine.mine).toHaveLength(1);
    expect(mine.reviews).toHaveLength(0);
    expect((await listed(list())).reviews).toHaveLength(0);
    expect((await trailRow())?.ratingCount).toBe(0);
  });

  it("publishes a staff review at once and updates the trail's rating in the same request", async () => {
    const res = await postReview(staff, { rating: 5, body: "Lovely walk with kangaroos", tags: ["wildlife", "views"] });
    expect(await review(res)).toMatchObject({ state: "live" });
    expect(await trailRow()).toMatchObject({ ratingAvg: 5, ratingCount: 1 });
    const body = await listed(list());
    expect(body.summary).toMatchObject({ avg: 5, count: 1, distribution: { "5": 1, "1": 0 } });
    expect(body.reviews[0]).toMatchObject({ rating: 5, author: { handle: "staff" } });
  });

  it("lists the trail in /v1/ratings for Explore's fresh ratings", async () => {
    const ratings = (await (await api.app.request("/v1/ratings")).json()) as { slug: string; avg: number; count: number }[];
    expect(ratings.find((r) => r.slug === slug)).toMatchObject({ avg: 5, count: 1 });
  });

  it("allows one review per person, trail and hike date", async () => {
    const res = await postReview(staff, { rating: 3 });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "already_reviewed" });
    expect((await postReview(staff, { rating: 3, hikedOn: "2026-11-01" })).status).toBe(201);
  });

  it("replays the same review for a repeated Idempotency-Key instead of erroring", async () => {
    const key = uuidv7();
    const a = await postReview(staff, { rating: 4, hikedOn: "2026-10-01" }, other, key);
    const b = await postReview(staff, { rating: 4, hikedOn: "2026-10-01" }, other, key);
    expect(b.status).toBe(201);
    expect((await review(b)).id).toBe((await review(a)).id);
  });

  it("finds reviews by words, stars and photos", async () => {
    expect((await listed(list("?q=kangaroo"))).reviews).toHaveLength(1);
    expect((await listed(list("?q=penguins"))).reviews).toHaveLength(0);
    expect((await listed(list("?stars=1,2"))).reviews).toHaveLength(0);
    expect((await listed(list("?withPhotos=1"))).reviews).toHaveLength(0);
    expect((await list("?stars=9")).status).toBe(400);
  });

  it("refuses bad input: a rating out of range, a future hike date, an unknown tag", async () => {
    expect((await postReview(staff, { rating: 6 })).status).toBe(400);
    expect((await postReview(staff, { rating: 4, hikedOn: "2999-01-01" })).status).toBe(400);
    expect((await postReview(staff, { rating: 4, tags: ["unicorns"] })).status).toBe(400);
  });

  it("accepts today's date in Australia even while UTC is still on yesterday", async () => {
    const sydneyToday = new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney" }).format(new Date());
    expect((await postReview(staff, { rating: 4, hikedOn: sydneyToday }, trailFile.trails[2]?.slug)).status).toBe(201);
  });

  it("needs a session to post, and 404s an unknown trail", async () => {
    expect((await postReview("", { rating: 4 })).status).toBe(401);
    expect((await postReview(staff, { rating: 4 }, "no-such-trail")).status).toBe(404);
  });

  it("takes a deleted review out of the rating", async () => {
    const cookie = await signIn(api, "leaver@example.com", "192.0.2.52");
    await api.database.db.update(user).set({ role: "staff" }).where(eq(user.email, "leaver@example.com"));
    const cookie2 = await signIn(api, "leaver@example.com", "192.0.2.53");
    expect(cookie).toBeTruthy();
    const r = await postReview(cookie2, { rating: 1, hikedOn: "2026-09-01" });
    expect(r.status).toBe(201);
    const { id } = await review(r);
    expect((await api.app.request(`/v1/reviews/${id}`, { method: "DELETE", headers: browser({ cookie: cookie2 }) })).status).toBe(200);
    expect((await trailRow())?.ratingCount).toBe(2);
  });
});
