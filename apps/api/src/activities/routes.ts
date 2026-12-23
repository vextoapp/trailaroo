import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { type ApiActivity, type ApiActivityDetail, activityCreateSchema, activityPatchSchema, activityPointsSchema, apiActivityDetailSchema, apiActivitySchema, apiErrorSchema, MY_ACTIVITIES_MAX, myActivitiesSchema } from "@trailaroo/core/api";
import type { Activity } from "@trailaroo/core/recording";
import { activities, activityColumns, activityPoints, and, count, type Db, desc, eq, isNotNull, isNull, lt, or, sql, trails, user } from "@trailaroo/db";
import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "../auth/session";
import { requireUser } from "../auth/session";
import { idempotent } from "../writes/idempotency";
import { rateLimit } from "../writes/rate-limit";
import { choices, clearActivity, finishActivity, pointPages, sameJson } from "./finish";
import { activityToFit } from "./fit";
import { activityFile, trackOf } from "./gpx";
import type { Terrain } from "./terrain";

const BATCH = 500;
/** The longest a recording can last: its duration in seconds goes in an integer column. */
const MAX_DURATION_MS = 2_147_483_647_000;
const id = z.object({ id: z.uuid() });
const ok = z.object({ ok: z.literal(true) });
const err = (description: string) => ({ description, content: { "application/json": { schema: apiErrorSchema } } });
const json = <T extends z.ZodType>(description: string, schema: T) => ({ description, content: { "application/json": { schema } } });
const body = <T extends z.ZodType>(schema: T) => ({ content: { "application/json": { schema } } });
/** Saved, but the hike kept changing while its stats were worked out: the same request sent again finishes the job (the outbox does). */
const tryAgain = err("Saved, but its stats aren't worked out yet: send the same request again");

const routes = {
  create: createRoute({
    method: "post",
    path: "/v1/activities",
    summary: "Start saving a recording (sending the same id again returns it)",
    request: { body: body(activityCreateSchema) },
    responses: { 201: json("Started", apiActivitySchema), 200: json("Already started", apiActivitySchema), 401: err("Not signed in"), 409: err("Recorded for another account, or the id is another account's"), 410: err("Deleted") },
  }),
  points: createRoute({
    method: "post",
    path: "/v1/activities/{id}/points",
    summary: "Save a chunk of track points (a point sent twice is stored once)",
    request: { params: id, body: body(activityPointsSchema) },
    responses: { 200: json("Saved", z.object({ ok: z.literal(true), pointCount: z.number().int() })), 404: err("Not yours"), 409: tryAgain, 410: err("Deleted") },
  }),
  patch: createRoute({
    method: "patch",
    path: "/v1/activities/{id}",
    summary: "Change a recording; once it has an end time the server works out its stats and track",
    request: { params: id, body: body(activityPatchSchema) },
    responses: { 200: json("Saved", apiActivitySchema), 400: err("Ends before it starts"), 404: err("Not yours"), 409: tryAgain, 410: err("Deleted") },
  }),
  remove: createRoute({
    method: "delete",
    path: "/v1/activities/{id}",
    summary: "Delete a recording and its points",
    request: { params: id },
    responses: { 200: json("Deleted", ok), 404: err("Not yours") },
  }),
  mine: createRoute({
    method: "get",
    path: "/v1/me/activities",
    summary: "Your finished recordings, newest first",
    responses: { 200: json("Your recordings, and the account they're for", myActivitiesSchema), 401: err("Not signed in") },
  }),
  gpx: createRoute({
    method: "get",
    path: "/v1/activities/{id}/gpx",
    summary: "One of your finished recordings as a GPX file",
    request: { params: id },
    responses: { 200: { description: "The GPX file", content: { "application/gpx+xml": { schema: z.string() } } }, 401: err("Not signed in"), 404: err("Not yours") },
  }),
  fit: createRoute({
    method: "get",
    path: "/v1/activities/{id}/fit",
    summary: "One of your finished recordings as a FIT file",
    request: { params: id },
    responses: { 200: { description: "The FIT file", content: { "application/vnd.ant.fit": { schema: z.string() } } }, 401: err("Not signed in"), 404: err("Not yours") },
  }),
  one: createRoute({
    method: "get",
    path: "/v1/activities/{id}",
    summary: "One of your recordings, with its track",
    request: { params: id },
    responses: { 200: json("The recording", apiActivityDetailSchema), 401: err("Not signed in"), 404: err("Not yours") },
  }),
};

export function activityRoutes({ db, terrain }: { db: Db; terrain?: Terrain }) {
  const app = new OpenAPIHono<AppEnv>({
    defaultHook: (result, c) => {
      if (!result.success) return c.json({ error: "invalid_request" }, 400);
    },
  });
  const meId = (c: { get: (k: "user") => { id: string } | null }) => c.get("user")?.id ?? "";

  const pointCount = sql<number>`(select count(*)::int from ${activityPoints} where ${activityPoints.activityId} = ${activities.id})`;
  const select = () =>
    db
      .select({ a: activityColumns, trailSlug: trails.slug, trailName: sql<string | null>`${trails.data}->>'name'`, pointCount })
      .from(activities)
      .leftJoin(trails, eq(trails.id, activities.trailId));
  type Row = Awaited<ReturnType<ReturnType<typeof select>["limit"]>>[number];
  const toApi = ({ a, trailSlug, trailName, pointCount }: Row): ApiActivity => ({
    id: a.id,
    activity: a.activity as ApiActivity["activity"],
    trail: trailSlug ? { slug: trailSlug, name: trailName ?? trailSlug } : null,
    startedAt: a.startedAt?.getTime() ?? 0,
    endedAt: a.endedAt?.getTime() ?? null,
    durationS: a.durationS,
    movingS: a.movingS,
    distanceM: a.distanceM,
    estimatedM: a.estimatedM,
    gainM: a.gainM,
    lossM: a.lossM,
    climbSource: a.climbSource,
    name: a.name,
    note: a.note,
    pauses: a.pauses as ApiActivity["pauses"],
    autoPauses: a.autoPauses as ApiActivity["autoPauses"],
    gaps: a.gaps as ApiActivity["gaps"],
    waypoints: a.waypoints as ApiActivity["waypoints"],
    pointCount,
  });
  const load = async (activityId: string) => (await select().where(eq(activities.id, activityId)).limit(1))[0];
  /** Someone else's recording looks exactly like one that doesn't exist. */
  const ownOrNull = async (activityId: string, owner: string) => {
    const row = await load(activityId);
    return row && row.a.userId === owner ? row : undefined;
  };

  /** Locks the activity row until the transaction ends, so a delete can't land between a check and a write. */
  const lockOwn = async (tx: Db, activityId: string, owner: string) => {
    const [r] = await tx
      .select({ userId: activities.userId, deletedAt: activities.deletedAt, startedAt: activities.startedAt, endedAt: activities.endedAt, pauses: activities.pauses, autoPauses: activities.autoPauses, gaps: activities.gaps, durationS: activities.durationS })
      .from(activities)
      .where(eq(activities.id, activityId))
      .for("update");
    return r && r.userId === owner ? r : undefined;
  };

  const writesOnly = (mw: MiddlewareHandler<AppEnv>): MiddlewareHandler<AppEnv> => async (c, next) => (c.req.method === "GET" ? next() : mw(c, next));
  app.use("/v1/me/*", requireUser);
  app.use("/v1/activities/:id/gpx", requireUser);
  app.use("/v1/activities/:id/fit", requireUser);
  for (const path of ["/v1/activities", "/v1/activities/:id", "/v1/activities/:id/points"]) {
    app.use(path, requireUser, writesOnly(idempotent(db)), writesOnly(rateLimit(db, "activity")));
  }

  app.openapi(routes.create, async (c) => {
    const owner = meId(c);
    const input = c.req.valid("json");
    // Never stored by the idempotency layer (a 409), so the same request still works later for its owner.
    if (input.owner !== owner) return c.json({ error: "wrong_account" }, 409);
    const [t] = input.trail ? await db.select({ id: trails.id }).from(trails).where(eq(trails.slug, input.trail)) : [];
    const made = await db.transaction(async (tx) => {
      // An account deletion under way holds this row: wait for it, and make nothing once it has cleared the hikes.
      const [u] = await tx.select({ deletedAt: user.deletedAt }).from(user).where(eq(user.id, owner)).for("share");
      if (!u || u.deletedAt) return undefined;
      return tx
        .insert(activities)
        .values({ id: input.id, userId: owner, activity: input.activity, trailId: t?.id ?? null, startedAt: new Date(input.startedAt) })
        .onConflictDoNothing()
        .returning({ id: activities.id });
    });
    if (!made) return c.json({ error: "sign_in_required" }, 401);
    const row = await load(input.id);
    // The id is another account's. Not a 404: an API without this route answers 404 too, and the phone must be able
    // to tell "not this route" from an answer about its recording.
    if (!row || row.a.userId !== owner) return c.json({ error: "taken" }, 409);
    if (row.a.deletedAt) return c.json({ error: "deleted" }, 410);
    return c.json(toApi(row), made.length ? 201 : 200);
  });

  app.openapi(routes.points, async (c) => {
    const { id: activityId } = c.req.valid("param");
    const { points } = c.req.valid("json");
    const owner = meId(c);
    const result = await db.transaction(async (tx) => {
      const row = await lockOwn(tx, activityId, owner);
      if (!row) return "not_found" as const;
      if (row.deletedAt) return "deleted" as const;
      let added = 0;
      for (let i = 0; i < points.length; i += BATCH) {
        const rows = await tx
          .insert(activityPoints)
          .values(points.slice(i, i + BATCH).map(([seq, t, lon, lat, ele, accuracy, speed]) => ({ activityId, seq, t: new Date(t), lon, lat, ele, accuracy, speed })))
          .onConflictDoNothing()
          .returning({ seq: activityPoints.seq });
        added += rows.length;
      }
      // New points for a finished hike change its track: its stats (and any terrain climb) are out of date until worked out again.
      // Also when they're out of date already: an earlier try of this request saved its points but couldn't finish.
      const refinish = row.endedAt !== null && (added > 0 || row.durationS === null);
      if (refinish && added > 0) await tx.update(activities).set({ durationS: null, climbSource: null }).where(eq(activities.id, activityId));
      // The newest point of this chunk is the last known position, unless a later chunk already set a newer one.
      // The time is compared through the column (an ISO string): postgres-js can't send a Date inside raw sql``.
      const newest = points.reduce((a, b) => (b[1] > a[1] ? b : a));
      const at = new Date(newest[1]);
      await tx
        .update(activities)
        .set({ lastPointAt: at, lastPosition: sql`ST_SetSRID(ST_MakePoint(${newest[2]}, ${newest[3]}), 4326)`, updatedAt: sql`now()` })
        .where(and(eq(activities.id, activityId), isNull(activities.deletedAt), or(isNull(activities.lastPointAt), lt(activities.lastPointAt, at))));
      const [n] = await tx.select({ n: count() }).from(activityPoints).where(eq(activityPoints.activityId, activityId));
      return { pointCount: n?.n ?? 0, refinish };
    });
    if (result === "not_found") return c.json({ error: "not_found" }, 404);
    if (result === "deleted") return c.json({ error: "deleted" }, 410);
    if (result.refinish && !(await finishActivity(db, activityId, terrain))) return c.json({ error: "try_again" }, 409);
    return c.json({ ok: true as const, pointCount: result.pointCount }, 200);
  });

  app.openapi(routes.patch, async (c) => {
    const { id: activityId } = c.req.valid("param");
    const input = c.req.valid("json");
    const owner = meId(c);
    const result = await db.transaction(async (tx) => {
      const row = await lockOwn(tx, activityId, owner);
      if (!row) return "not_found" as const;
      if (row.deletedAt) return "deleted" as const;
      const endedAt = input.endedAt !== undefined ? new Date(input.endedAt) : row.endedAt;
      // Before the start, or so long after it that the duration in seconds can't be stored.
      if (endedAt && row.startedAt && (endedAt < row.startedAt || endedAt.getTime() - row.startedAt.getTime() > MAX_DURATION_MS)) return "invalid" as const;
      // The phone sends its whole finish again with every edit: only a new end time, pauses or gaps (or stats never
      // worked out) mean working them out again, which reads the terrain, so a renamed hike keeps its climb.
      const changed = (k: "pauses" | "autoPauses") => input[k] !== undefined && !sameJson(input[k], row[k]);
      // The stored gaps carry lengths worked out by the last finish, so only the hiker's choices are compared.
      const gaps = choices(input.gaps ?? row.gaps, input.gapRepairs);
      const gapsChanged = !sameJson(gaps, choices(row.gaps));
      const breaksChanged = changed("pauses") || gapsChanged;
      const recompute = !!endedAt && (row.durationS === null || endedAt.getTime() !== row.endedAt?.getTime() || breaksChanged || changed("autoPauses"));
      await tx
        .update(activities)
        .set({
          ...(input.endedAt !== undefined && { endedAt }),
          ...(input.activity !== undefined && { activity: input.activity }),
          ...(input.name !== undefined && { name: input.name || null }),
          ...(input.note !== undefined && { note: input.note || null }),
          ...(input.pauses !== undefined && { pauses: input.pauses }),
          ...(input.autoPauses !== undefined && { autoPauses: input.autoPauses }),
          ...(gapsChanged && { gaps }),
          ...(input.waypoints !== undefined && { waypoints: input.waypoints }),
          // Committed with the change: if working them out fails, the same request sent again sees them out of date.
          ...(recompute && { durationS: null }),
          // A climb read off the terrain for the old breaks no longer fits the track, so it isn't kept.
          ...(breaksChanged && { climbSource: null }),
          updatedAt: sql`now()`,
        })
        .where(eq(activities.id, activityId));
      return recompute ? ("finish" as const) : ("ok" as const);
    });
    if (result === "not_found") return c.json({ error: "not_found" }, 404);
    if (result === "deleted") return c.json({ error: "deleted" }, 410);
    if (result === "invalid") return c.json({ error: "invalid_request" }, 400);
    // After the change is committed and the row is free: the terrain read can take seconds.
    if (result === "finish" && !(await finishActivity(db, activityId, terrain))) return c.json({ error: "try_again" }, 409);
    const saved = await load(activityId);
    if (!saved) return c.json({ error: "not_found" }, 404);
    return c.json(toApi(saved), 200);
  });

  app.openapi(routes.remove, async (c) => {
    const { id: activityId } = c.req.valid("param");
    const owner = meId(c);
    const found = await db.transaction(async (tx) => {
      const row = await lockOwn(tx, activityId, owner);
      if (!row) return false;
      await clearActivity(tx, activityId, row.deletedAt);
      return true;
    });
    if (!found) return c.json({ error: "not_found" }, 404);
    return c.json({ ok: true as const }, 200);
  });

  app.openapi(routes.mine, async (c) => {
    const rows = await select()
      .where(and(eq(activities.userId, meId(c)), isNull(activities.deletedAt), isNotNull(activities.endedAt)))
      .orderBy(desc(activities.startedAt))
      .limit(MY_ACTIVITIES_MAX);
    return c.json({ account: meId(c), activities: rows.map(toApi) }, 200);
  });

  app.openapi(routes.one, async (c) => {
    const row = await ownOrNull(c.req.valid("param").id, meId(c));
    if (!row || row.a.deletedAt) return c.json({ error: "not_found" }, 404);
    const points: ApiActivityDetail["points"] = [];
    for await (const page of pointPages(db, row.a.id)) for (const p of page) points.push([p.t, p.lon, p.lat, p.ele, p.accuracy]);
    return c.json({ ...toApi(row), points }, 200);
  });

  /** A finished recording of yours that hasn't been deleted; anything else (or anyone else's) is a 404. */
  const finishedOwn = async (activityId: string, owner: string) => {
    const row = await ownOrNull(activityId, owner);
    return row && !row.a.deletedAt && row.a.startedAt && row.a.endedAt ? row.a : undefined;
  };

  app.openapi(routes.gpx, async (c) => {
    const a = await finishedOwn(c.req.valid("param").id, meId(c));
    if (!a) return c.json({ error: "not_found" }, 404);
    const { gpx } = await trackOf(db, a);
    return c.body(gpx, 200, { "Content-Type": "application/gpx+xml", "Content-Disposition": `attachment; filename="${activityFile(a, "gpx")}"`, "Cache-Control": "private, no-store" });
  });

  app.openapi(routes.fit, async (c) => {
    const a = await finishedOwn(c.req.valid("param").id, meId(c));
    if (!a?.startedAt || !a.endedAt) return c.json({ error: "not_found" }, 404);
    const { points, statBreaks } = await trackOf(db, a);
    const bytes = activityToFit({ activity: a.activity as Activity, startedAt: a.startedAt.getTime(), endedAt: a.endedAt.getTime(), movingS: a.movingS ?? 0, distanceM: a.distanceM ?? 0, points, breaks: statBreaks });
    return c.body(bytes as Uint8Array<ArrayBuffer>, 200, { "Content-Type": "application/vnd.ant.fit", "Content-Disposition": `attachment; filename="${activityFile(a, "fit")}"`, "Cache-Control": "private, no-store" });
  });

  return app;
}
