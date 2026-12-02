import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { type ApiReview, apiErrorSchema, apiReviewListSchema, apiReviewSchema } from "@trailaroo/core/api";
import { DIFFICULTY_FELT, PARKING, REVIEW_CONDITIONS, REVIEW_TAGS } from "@trailaroo/core/ratings";
import { and, asc, count, type Db, desc, eq, isNull, reputationEvents, reviews, sql, trails, user } from "@trailaroo/db";
import { v7 as uuidv7 } from "uuid";
import { type AppEnv, requireUser } from "../auth/session";
import type { Screener } from "../moderation/ai";
import { screenPost } from "../moderation/screen";
import { idempotent } from "../writes/idempotency";
import { rateLimit } from "../writes/rate-limit";
import { approvedCount, refreshTrust } from "../writes/trust";
import { liveReview, recomputeTrail } from "./ratings";

export type CommunityDeps = { db: Db; screener?: Screener; capUsd: number };

const PAGE = 10;
const slugParam = z.object({ slug: z.string().regex(/^[a-z0-9-]+$/) });
const today = () => new Date().toISOString().slice(0, 10);
/** The latest date anywhere on Earth right now (UTC+14): a hike "today" in Sydney is often "tomorrow" in UTC. */
const latestToday = () => new Date(Date.now() + 14 * 3600_000).toISOString().slice(0, 10);

const reviewInput = z.object({
  rating: z.number().int().min(1).max(5),
  body: z.string().trim().max(5000).optional(),
  tags: z.array(z.enum(REVIEW_TAGS)).max(REVIEW_TAGS.length).default([]),
  conditions: z.array(z.enum(REVIEW_CONDITIONS)).max(REVIEW_CONDITIONS.length).default([]),
  parking: z.enum(PARKING).optional(),
  difficultyFelt: z.enum(DIFFICULTY_FELT).optional(),
  hikedOn: z.iso.date().refine((d) => d <= latestToday(), "hikedOn can't be in the future").optional(),
  activity: z.string().max(40).optional(),
});

const listQuery = z.object({
  q: z.string().trim().max(100).optional(),
  stars: z
    .string()
    .regex(/^[1-5](,[1-5])*$/)
    .optional(),
  withPhotos: z.enum(["1"]).optional(),
  sort: z.enum(["newest", "highest", "lowest"]).default("newest"),
  cursor: z.coerce.number().int().min(0).max(10_000).default(0),
});

const columns = {
  id: reviews.id,
  rating: reviews.rating,
  body: reviews.body,
  tags: reviews.tags,
  conditions: reviews.conditions,
  parking: reviews.parking,
  difficultyFelt: reviews.difficultyFelt,
  hikedOn: reviews.hikedOn,
  activity: reviews.activity,
  photoIds: reviews.photoIds,
  name: user.name,
  handle: user.handle,
  createdAt: reviews.createdAt,
  state: reviews.moderationState,
};
type Row = Omit<typeof reviews.$inferSelect, "userId" | "trailId" | "search" | "moderationReasons" | "license" | "updatedAt" | "deletedAt" | "moderationState"> & {
  name: string;
  handle: string;
  state: (typeof reviews.$inferSelect)["moderationState"];
};
const toReview = (r: Row, own = false): ApiReview => ({
  id: r.id,
  rating: r.rating,
  body: r.body,
  tags: r.tags,
  conditions: r.conditions,
  parking: r.parking,
  difficultyFelt: r.difficultyFelt,
  hikedOn: r.hikedOn,
  activity: r.activity,
  photoIds: r.photoIds,
  author: { name: r.name, handle: r.handle },
  createdAt: r.createdAt.toISOString(),
  ...(own ? { state: r.state } : {}),
});

const listRoute = createRoute({
  method: "get",
  path: "/v1/trails/{slug}/reviews",
  summary: "A trail's live reviews with search, star and photo filters (10 at a time)",
  request: { params: slugParam, query: listQuery },
  responses: {
    200: { description: "Reviews (CC BY-SA 4.0)", content: { "application/json": { schema: apiReviewListSchema } } },
    404: { description: "No such trail", content: { "application/json": { schema: apiErrorSchema } } },
  },
});

const createReviewRoute = createRoute({
  method: "post",
  path: "/v1/trails/{slug}/reviews",
  summary: "Post a review (signed in; needs an Idempotency-Key)",
  request: { params: slugParam, body: { content: { "application/json": { schema: reviewInput } } } },
  responses: {
    201: { description: "Posted: live, or waiting for a moderator", content: { "application/json": { schema: apiReviewSchema } } },
    401: { description: "Not signed in", content: { "application/json": { schema: apiErrorSchema } } },
    404: { description: "No such trail", content: { "application/json": { schema: apiErrorSchema } } },
    409: { description: "Already reviewed this trail for that hike date", content: { "application/json": { schema: apiErrorSchema } } },
  },
});

const deleteRoute = createRoute({
  method: "delete",
  path: "/v1/reviews/{id}",
  summary: "Delete your own review",
  request: { params: z.object({ id: z.uuid() }) },
  responses: {
    200: { description: "Deleted", content: { "application/json": { schema: z.object({ ok: z.literal(true) }) } } },
    404: { description: "No such review of yours", content: { "application/json": { schema: apiErrorSchema } } },
  },
});

function orderBy(sort: z.infer<typeof listQuery>["sort"]) {
  switch (sort) {
    case "highest":
      return [desc(reviews.rating), desc(reviews.createdAt)];
    case "lowest":
      return [asc(reviews.rating), desc(reviews.createdAt)];
    case "newest":
      return [desc(reviews.createdAt)];
  }
}

async function trailIdOf(db: Db, slug: string): Promise<string | undefined> {
  const [t] = await db.select({ id: trails.id }).from(trails).where(and(eq(trails.slug, slug), eq(trails.status, "published")));
  return t?.id;
}

export function reviewRoutes({ db, screener, capUsd }: CommunityDeps) {
  const app = new OpenAPIHono<AppEnv>({
    defaultHook: (result, c) => {
      if (!result.success) return c.json({ error: "invalid_request" }, 400);
    },
  });

  app.openapi(listRoute, async (c) => {
    const trailId = await trailIdOf(db, c.req.valid("param").slug);
    if (!trailId) return c.json({ error: "not_found" }, 404);
    const { q, stars, withPhotos, sort, cursor } = c.req.valid("query");
    const filters = [
      liveReview(trailId),
      q ? sql`${reviews.search} @@ websearch_to_tsquery('english', ${q})` : undefined,
      stars ? sql`${reviews.rating} in (${sql.join(stars.split(",").map((s) => sql`${Number(s)}`), sql`, `)})` : undefined,
      withPhotos ? sql`jsonb_array_length(${reviews.photoIds}) > 0` : undefined,
    ];
    const rows = await db
      .select(columns)
      .from(reviews)
      .innerJoin(user, eq(user.id, reviews.userId))
      .where(and(...filters))
      .orderBy(...orderBy(sort))
      .limit(PAGE + 1)
      .offset(cursor);
    const dist = await db.select({ rating: reviews.rating, n: count() }).from(reviews).innerJoin(user, eq(user.id, reviews.userId)).where(liveReview(trailId)).groupBy(reviews.rating);
    const total = dist.reduce((s, d) => s + d.n, 0);
    const sum = dist.reduce((s, d) => s + d.rating * d.n, 0);
    const me = c.get("user");
    const mine = me
      ? await db
          .select(columns)
          .from(reviews)
          .innerJoin(user, eq(user.id, reviews.userId))
          .where(and(eq(reviews.trailId, trailId), eq(reviews.userId, me.id), isNull(reviews.deletedAt), sql`${reviews.moderationState} <> 'live'`))
          .orderBy(desc(reviews.createdAt))
      : [];
    c.header("Cache-Control", me ? "private, no-store" : "public, max-age=60");
    return c.json(
      {
        summary: { avg: total ? Math.round((sum / total) * 10) / 10 : null, count: total, distribution: Object.fromEntries([1, 2, 3, 4, 5].map((s) => [String(s), dist.find((d) => d.rating === s)?.n ?? 0])) },
        reviews: rows.slice(0, PAGE).map((r) => toReview(r)),
        nextCursor: rows.length > PAGE ? cursor + PAGE : null,
        mine: mine.map((r) => toReview(r, true)),
      },
      200,
    );
  });

  app.use("/v1/trails/:slug/reviews", async (c, next) => (c.req.method === "POST" ? requireUser(c, next) : next()));
  app.use("/v1/trails/:slug/reviews", async (c, next) => (c.req.method === "POST" ? idempotent(db)(c, next) : next()));
  app.use("/v1/trails/:slug/reviews", async (c, next) => (c.req.method === "POST" ? rateLimit(db, "review")(c, next) : next()));

  app.openapi(createReviewRoute, async (c) => {
    const me = c.get("user");
    if (!me) return c.json({ error: "sign_in_required" }, 401);
    const { slug } = c.req.valid("param");
    const trailId = await trailIdOf(db, slug);
    if (!trailId) return c.json({ error: "not_found" }, 404);
    const input = c.req.valid("json");
    const hikedOn = input.hikedOn ?? today();
    const [dupe] = await db
      .select({ id: reviews.id })
      .from(reviews)
      .where(and(eq(reviews.trailId, trailId), eq(reviews.userId, me.id), eq(reviews.hikedOn, hikedOn), isNull(reviews.deletedAt)));
    if (dupe) return c.json({ error: "already_reviewed" }, 409);

    const [trailName] = await db.select({ name: sql<string>`${trails.data}->>'name'` }).from(trails).where(eq(trails.id, trailId));
    const screened = await screenPost({ db, screener, capUsd }, { kind: "review", text: input.body, trailName: trailName?.name }, { ...me, approved: await approvedCount(db, me.id) });
    const id = uuidv7();
    await db.insert(reviews).values({
      id,
      trailId,
      userId: me.id,
      rating: input.rating,
      body: input.body || null,
      tags: input.tags,
      conditions: input.conditions,
      parking: input.parking ?? null,
      difficultyFelt: input.difficultyFelt ?? null,
      hikedOn,
      activity: input.activity ?? null,
      moderationState: screened.state,
      moderationReasons: screened.reasons,
    });
    if (screened.state === "live") {
      await db.insert(reputationEvents).values({ id: uuidv7(), userId: me.id, kind: "approved", ref: { type: "review", id } });
      await recomputeTrail(db, trailId);
      await refreshTrust(db, me.id);
    }
    const [row] = await db.select(columns).from(reviews).innerJoin(user, eq(user.id, reviews.userId)).where(eq(reviews.id, id));
    if (!row) throw new Error("review vanished after insert");
    return c.json(toReview(row, true), 201);
  });

  app.use("/v1/reviews/:id", requireUser);
  app.openapi(deleteRoute, async (c) => {
    const me = c.get("user");
    const { id } = c.req.valid("param");
    const [gone] = await db
      .update(reviews)
      .set({ deletedAt: sql`now()`, updatedAt: sql`now()` })
      .where(and(eq(reviews.id, id), eq(reviews.userId, me?.id ?? ""), isNull(reviews.deletedAt)))
      .returning({ trailId: reviews.trailId });
    if (!gone) return c.json({ error: "not_found" }, 404);
    await recomputeTrail(db, gone.trailId);
    return c.json({ ok: true as const }, 200);
  });

  return app;
}
