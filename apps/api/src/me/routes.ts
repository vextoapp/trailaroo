// Your profile, your data and leaving (SPEC > Profile basics; SPEC > Privacy; design doc > Profile and account).
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { apiErrorSchema, apiProfileSchema, FORMER_MEMBER, profileInputSchema } from "@trailaroo/core/api";
import {
  activities,
  activityColumns,
  and,
  appeals,
  conditionReports,
  count,
  type Db,
  desc,
  editSuggestions,
  eq,
  inArray,
  isNotNull,
  isNull,
  listItems,
  lists,
  ne,
  photos,
  reports,
  reviews,
  session,
  sql,
  trails,
  user,
} from "@trailaroo/db";
import { clearActivity } from "../activities/finish";
import { trackOf } from "../activities/gpx";
import { type AppEnv, requireUser, type SessionUser } from "../auth/session";
import { recomputeTrail } from "../community/ratings";
import { originalKey } from "../photos/process";
import { withdrawPhoto } from "../photos/routes";
import type { PhotoStore } from "../photos/storage";
import { idempotent } from "../writes/idempotency";

export type MeDeps = { db: Db; store: PhotoStore };

const err = (description: string) => ({ description, content: { "application/json": { schema: apiErrorSchema } } });
const json = <T extends z.ZodType>(description: string, schema: T) => ({ description, content: { "application/json": { schema } } });
const trailName = sql<string>`${trails.data}->>'name'`;
/** Reviews shown on a public profile. */
const PROFILE_REVIEWS = 20;

const routes = {
  profile: createRoute({
    method: "get",
    path: "/v1/users/{handle}",
    summary: "A public profile: name, bio, live reviews and public lists",
    request: { params: z.object({ handle: z.string().min(1).max(40) }) },
    responses: { 200: json("The profile", apiProfileSchema), 404: err("No such person") },
  }),
  update: createRoute({
    method: "patch",
    path: "/v1/me",
    summary: "Change your name, handle or bio",
    request: { body: { content: { "application/json": { schema: profileInputSchema } } } },
    responses: { 200: json("Saved", z.object({ name: z.string(), handle: z.string(), bio: z.string().nullable() })), 400: err("Not a valid name, handle or bio"), 401: err("Not signed in"), 422: err("That handle is taken") },
  }),
  export: createRoute({
    method: "get",
    path: "/v1/me/export",
    summary: "Everything you've made, as JSON (CC BY-SA content included), with links to your original photos",
    responses: { 200: json("Your data", z.record(z.string(), z.unknown())), 401: err("Not signed in") },
  }),
  original: createRoute({
    method: "get",
    path: "/v1/me/photos/{id}/original",
    summary: "One of your photos as you uploaded it",
    request: { params: z.object({ id: z.uuid() }) },
    responses: { 200: { description: "The original file" }, 401: err("Not signed in"), 404: err("Not your photo") },
  }),
  remove: createRoute({
    method: "delete",
    path: "/v1/me",
    summary: "Delete your account: reviews, photos, reports and lists go now; the account is removed within 30 days",
    request: { body: { content: { "application/json": { schema: z.object({ confirm: z.literal("delete") }) } } } },
    responses: { 200: json("Deleted", z.object({ ok: z.literal(true) })), 400: err("Not confirmed"), 401: err("Not signed in") },
  }),
};

export function meRoutes({ db, store }: MeDeps) {
  const app = new OpenAPIHono<AppEnv>({
    defaultHook: (result, c) => {
      if (!result.success) return c.json({ error: "invalid_request" }, 400);
    },
  });
  // GET /v1/me is the auth routes'; here only writes to it, plus your export and originals.
  app.on(["PATCH", "DELETE"], "/v1/me", requireUser, idempotent(db));
  app.use("/v1/me/export", requireUser);
  app.use("/v1/me/photos/*", requireUser);

  app.openapi(routes.profile, async (c) => {
    const [u] = await db
      .select({ id: user.id, name: user.name, handle: user.handle, bio: user.bio, createdAt: user.createdAt })
      .from(user)
      .where(and(eq(user.handle, c.req.valid("param").handle.toLowerCase()), isNull(user.deletedAt), isNull(user.bannedAt)));
    if (!u) return c.json({ error: "not_found" }, 404);
    const [rs, ls] = await Promise.all([
      db
        .select({ id: reviews.id, slug: trails.slug, name: trailName, rating: reviews.rating, body: reviews.body, hikedOn: reviews.hikedOn })
        .from(reviews)
        .innerJoin(trails, eq(trails.id, reviews.trailId))
        .where(and(eq(reviews.userId, u.id), eq(reviews.moderationState, "live"), isNull(reviews.deletedAt)))
        .orderBy(desc(reviews.createdAt))
        .limit(PROFILE_REVIEWS),
      // Public lists only: private and link-shared lists never appear here.
      db
        .select({ id: lists.id, name: lists.name, description: lists.description, count: count(listItems.trailId) })
        .from(lists)
        .leftJoin(listItems, eq(listItems.listId, lists.id))
        .where(and(eq(lists.ownerId, u.id), eq(lists.visibility, "public"), isNull(lists.deletedAt)))
        .groupBy(lists.id)
        .orderBy(desc(lists.updatedAt)),
    ]);
    c.header("Cache-Control", "public, max-age=60");
    return c.json(
      {
        name: u.name,
        handle: u.handle,
        bio: u.bio,
        joinedAt: u.createdAt.toISOString(),
        reviews: rs.map((r) => ({ id: r.id, trail: { slug: r.slug, name: r.name }, rating: r.rating, body: r.body, hikedOn: r.hikedOn })),
        lists: ls,
      },
      200,
    );
  });

  app.openapi(routes.update, async (c) => {
    const me = c.get("user") as SessionUser;
    const input = c.req.valid("json");
    if (input.handle) {
      const [taken] = await db.select({ id: user.id }).from(user).where(and(eq(user.handle, input.handle), ne(user.id, me.id)));
      if (taken) return c.json({ error: "handle_taken" }, 422);
    }
    if (input.name && input.name !== me.name) await renameCredits(db, me.id, me.name, input.name);
    const saved = await db
      .update(user)
      .set({ ...(input.name ? { name: input.name } : {}), ...(input.handle ? { handle: input.handle } : {}), ...(input.bio !== undefined ? { bio: input.bio || null } : {}), updatedAt: new Date() })
      .where(eq(user.id, me.id))
      .returning({ name: user.name, handle: user.handle, bio: user.bio })
      .then(([row]) => row)
      // Two people taking the same free handle at once: the database's unique index decides.
      .catch((error: unknown) => (isUniqueViolation(error) ? ("taken" as const) : Promise.reject(error)));
    if (saved === "taken") return c.json({ error: "handle_taken" }, 422);
    if (!saved) return c.json({ error: "sign_in_required" }, 401);
    return c.json(saved, 200);
  });

  app.openapi(routes.export, async (c) => {
    const me = c.get("user") as SessionUser;
    const [account, rv, ph, ls, items, cr, sg, rp, ap] = await Promise.all([
      db.select({ name: user.name, handle: user.handle, email: user.email, bio: user.bio, createdAt: user.createdAt, trustLevel: user.trustLevel, role: user.role }).from(user).where(eq(user.id, me.id)),
      db.select().from(reviews).where(and(eq(reviews.userId, me.id), isNull(reviews.deletedAt))),
      db
        .select({ id: photos.id, trailId: photos.trailId, parentType: photos.parentType, parentId: photos.parentId, altText: photos.altText, license: photos.license, width: photos.width, height: photos.height, takenAt: photos.takenAt, createdAt: photos.createdAt, moderationState: photos.moderationState })
        .from(photos)
        .where(and(eq(photos.ownerId, me.id), isNull(photos.deletedAt))),
      db.select().from(lists).where(and(eq(lists.ownerId, me.id), isNull(lists.deletedAt))),
      db.select({ listId: listItems.listId, trailId: listItems.trailId, createdAt: listItems.createdAt }).from(listItems).innerJoin(lists, eq(lists.id, listItems.listId)).where(eq(lists.ownerId, me.id)),
      // Explicit columns: no one else's ids (who cleared a report, which moderator decided a suggestion).
      db
        .select({ id: conditionReports.id, trailId: conditionReports.trailId, kind: conditionReports.kind, type: conditionReports.type, note: conditionReports.note, waterPoi: conditionReports.waterPoi, moderationState: conditionReports.moderationState, createdAt: conditionReports.createdAt, expiresAt: conditionReports.expiresAt, clearedAt: conditionReports.clearedAt })
        .from(conditionReports)
        .where(and(eq(conditionReports.userId, me.id), isNull(conditionReports.deletedAt))),
      db
        .select({ id: editSuggestions.id, trailId: editSuggestions.trailId, field: editSuggestions.field, value: editSuggestions.value, reason: editSuggestions.reason, state: editSuggestions.state, createdAt: editSuggestions.createdAt, decidedAt: editSuggestions.decidedAt })
        .from(editSuggestions)
        .where(eq(editSuggestions.userId, me.id)),
      db.select({ targetType: reports.targetType, targetId: reports.targetId, reason: reports.reason, note: reports.note, state: reports.state, createdAt: reports.createdAt }).from(reports).where(eq(reports.reporterId, me.id)),
      db.select({ targetType: appeals.targetType, targetId: appeals.targetId, message: appeals.message, state: appeals.state, createdAt: appeals.createdAt }).from(appeals).where(eq(appeals.userId, me.id)),
    ]);
    // One recording at a time, its points read a page at a time (see pointPages).
    const recordings = await db
      .select(activityColumns)
      .from(activities)
      .where(and(eq(activities.userId, me.id), isNull(activities.deletedAt), isNotNull(activities.endedAt)))
      .orderBy(activities.startedAt);
    const hikes = [];
    for (const a of recordings) {
      const { points, gpx } = await trackOf(db, a);
      hikes.push({
        id: a.id, activity: a.activity, trailId: a.trailId, name: a.name, note: a.note,
        startedAt: a.startedAt, endedAt: a.endedAt, durationS: a.durationS, movingS: a.movingS, distanceM: a.distanceM, estimatedM: a.estimatedM, gainM: a.gainM, lossM: a.lossM, climbSource: a.climbSource,
        pauses: a.pauses, autoPauses: a.autoPauses, gaps: a.gaps, waypoints: a.waypoints,
        source: a.source, contributes: a.contributes, visibility: a.visibility, license: a.license, createdAt: a.createdAt,
        pointFields: ["seq", "t", "lon", "lat", "ele", "accuracy", "speed"],
        points: points.map((p) => [p.seq, p.t, p.lon, p.lat, p.ele, p.accuracy, p.speed]),
        gpx,
      });
    }
    c.header("Cache-Control", "private, no-store");
    c.header("Content-Disposition", `attachment; filename="trailaroo-${me.handle}.json"`);
    return c.json(
      {
        exportedAt: new Date().toISOString(),
        licence: "Reviews, photos and descriptions you posted are licensed CC BY-SA 4.0 (photos: as you chose).",
        account: account[0] ?? null,
        reviews: rv,
        photos: ph.map((p) => ({ ...p, original: `/v1/me/photos/${p.id}/original` })),
        lists: ls.map((l) => ({ ...l, linkToken: undefined, trails: items.filter((i) => i.listId === l.id) })),
        conditionReports: cr,
        suggestions: sg,
        reportsMade: rp,
        appeals: ap,
        activities: hikes,
      },
      200,
    );
  });

  app.openapi(routes.original, async (c) => {
    const me = c.get("user") as SessionUser;
    const { id } = c.req.valid("param");
    const [p] = await db.select({ id: photos.id }).from(photos).where(and(eq(photos.id, id), eq(photos.ownerId, me.id), isNull(photos.deletedAt)));
    const bytes = p ? await store.get("private", originalKey(id)) : undefined;
    if (!bytes) return c.json({ error: "not_found" }, 404);
    return c.body(bytes as Uint8Array<ArrayBuffer>, 200, { "Content-Type": "application/octet-stream", "Content-Disposition": `attachment; filename="${id}"`, "Cache-Control": "private, no-store" });
  });

  app.openapi(routes.remove, async (c) => {
    const me = c.get("user") as SessionUser;
    await deleteAccount({ db, store }, me);
    return c.json({ ok: true as const }, 200);
  });

  return app;
}

/** Postgres "unique_violation" (23505), however the driver wraps it. */
const isUniqueViolation = (error: unknown): boolean => {
  const e = error as { code?: string; cause?: { code?: string } } | null;
  return e?.code === "23505" || e?.cause?.code === "23505";
};

/**
 * Changes how a person is credited on the community descriptions they helped write: to their new name when they
 * rename, to "a former member" when they leave. Credits are names, so they follow the person this way.
 */
async function renameCredits(db: Db, userId: string, from: string, to: string): Promise<void> {
  const described = await db
    .selectDistinct({ trailId: editSuggestions.trailId })
    .from(editSuggestions)
    .where(and(eq(editSuggestions.userId, userId), eq(editSuggestions.field, "description"), inArray(editSuggestions.state, ["live", "accepted"])));
  for (const { trailId } of described) {
    const [t] = await db.select({ overrides: trails.overrides }).from(trails).where(eq(trails.id, trailId));
    const by = t?.overrides.descriptionBy;
    if (!t || !by?.includes(from)) continue;
    await db
      .update(trails)
      .set({ overrides: { ...t.overrides, descriptionBy: [...new Set(by.map((n) => (n === from ? to : n)))] }, updatedAt: sql`now()` })
      .where(eq(trails.id, trailId));
  }
}

/**
 * Soft-deletes an account (design doc > Account deletion). At once: reviews, photos, condition reports and lists are
 * deleted, ratings are recounted, open suggestions are withdrawn, every session ends, and published descriptions
 * stay under CC BY-SA credited to "a former member". The nightly sweep removes the account itself after 30 days.
 */
export async function deleteAccount({ db, store }: MeDeps, me: Pick<SessionUser, "id" | "name">): Promise<void> {
  const now = new Date();
  const rated = await db.selectDistinct({ trailId: reviews.trailId }).from(reviews).where(and(eq(reviews.userId, me.id), isNull(reviews.deletedAt)));
  await db.update(reviews).set({ deletedAt: now, updatedAt: now }).where(and(eq(reviews.userId, me.id), isNull(reviews.deletedAt)));
  const theirPhotos = await db.select({ id: photos.id }).from(photos).where(and(eq(photos.ownerId, me.id), isNull(photos.deletedAt)));
  for (const p of theirPhotos) {
    await withdrawPhoto(db, store, p.id, true);
    await store.remove("private", originalKey(p.id));
  }
  await db.update(conditionReports).set({ deletedAt: now, updatedAt: now }).where(and(eq(conditionReports.userId, me.id), isNull(conditionReports.deletedAt)));
  await db.update(lists).set({ deletedAt: now, updatedAt: now }).where(and(eq(lists.ownerId, me.id), isNull(lists.deletedAt)));
  await db.update(editSuggestions).set({ state: "rejected", decidedAt: now }).where(and(eq(editSuggestions.userId, me.id), eq(editSuggestions.state, "pending")));

  // Marked deleted, signed out everywhere and every recorded hike cleared (points, track, notes and marks, the way a
  // delete does) in one transaction: if any of it fails none of it happened, and the person can simply try again.
  // The account row is locked first, so a create already past sign-in waits and then sees it deleted (activities
  // routes); a points upload already on its way waits for its hike's lock and then finds it cleared (a 410).
  await db.transaction(async (tx) => {
    await tx.update(user).set({ deletedAt: now, updatedAt: now }).where(eq(user.id, me.id));
    await tx.delete(session).where(eq(session.userId, me.id));
    const hikes = await tx.select({ id: activities.id }).from(activities).where(and(eq(activities.userId, me.id), isNull(activities.deletedAt))).for("update");
    for (const h of hikes) await clearActivity(tx, h.id, null);
    // Published descriptions they helped write keep their open licence, credited to a former member.
    await renameCredits(tx, me.id, me.name, FORMER_MEMBER);
  });
  for (const r of rated) await recomputeTrail(db, r.trailId);
}
