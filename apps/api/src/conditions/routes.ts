import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { type ApiCondition, apiConditionListSchema, apiConditionSchema, apiErrorSchema } from "@trailaroo/core/api";
import { CONDITION_TYPES, type ConditionType, expiresAt, GONE_VOTES_TO_CLEAR, SAFETY_TYPES, WATER_TYPES, type WaterType } from "@trailaroo/core/community-conditions";
import { isTrusted } from "@trailaroo/core/trust";
import { and, conditionReports, conditionVotes, count, type Db, desc, eq, isNull, or, sql, trails, user } from "@trailaroo/db";
import type { MiddlewareHandler } from "hono";
import { v7 as uuidv7 } from "uuid";
import { type AppEnv, requireUser } from "../auth/session";
import type { Screener } from "../moderation/ai";
import { screenPost } from "../moderation/screen";
import { idempotent } from "../writes/idempotency";
import { rateLimit } from "../writes/rate-limit";
import { approvedCount } from "../writes/trust";

export type ConditionDeps = { db: Db; screener?: Screener; capUsd: number };

const slugParam = z.object({ slug: z.string().regex(/^[a-z0-9-]+$/) });
const idParam = z.object({ id: z.uuid() });
const err = (description: string) => ({ description, content: { "application/json": { schema: apiErrorSchema } } });
const json = <T extends z.ZodType>(description: string, schema: T) => ({ description, content: { "application/json": { schema } } });

const ALL_TYPES: readonly string[] = [...CONDITION_TYPES, ...WATER_TYPES];
const input = z
  .object({
    type: z.string().refine((v) => ALL_TYPES.includes(v), "unknown report type"),
    note: z.string().trim().max(280).optional(),
    /** Required for water reports: the OSM id of one of the trail's water points. */
    waterPoi: z.string().regex(/^[nwr]\d+$/).optional(),
  })
  .refine((v) => !(WATER_TYPES as readonly string[]).includes(v.type) || v.waterPoi, { message: "water reports need waterPoi", path: ["waterPoi"] });

const routes = {
  list: createRoute({
    method: "get",
    path: "/v1/trails/{slug}/conditions",
    summary: "Current community reports for a trail: live, not cleared and not expired (official alerts are separate and always first)",
    request: { params: slugParam },
    responses: { 200: json("Reports, newest first", apiConditionListSchema), 404: err("No such trail") },
  }),
  create: createRoute({
    method: "post",
    path: "/v1/trails/{slug}/conditions",
    summary: "Report conditions or water (signed in; Idempotency-Key)",
    request: { params: slugParam, body: { content: { "application/json": { schema: input } } } },
    responses: { 201: json("Posted", apiConditionSchema), 400: err("Bad input or not one of this trail's water points"), 401: err("Not signed in"), 404: err("No such trail"), 409: err("You already have a current report of this type here") },
  }),
  still: createRoute({
    method: "post",
    path: "/v1/conditions/{id}/still",
    summary: "Still there: confirms the report and restarts its expiry",
    request: { params: idParam },
    responses: { 200: json("Confirmed", apiConditionSchema), 400: err("Your own report"), 404: err("No such current report") },
  }),
  gone: createRoute({
    method: "post",
    path: "/v1/conditions/{id}/gone",
    summary: "Gone now: clears it at once from a Trusted member, a steward or its author; otherwise counts as one of 3 votes",
    request: { params: idParam },
    responses: { 200: json("Cleared or counted", z.object({ cleared: z.boolean() })), 404: err("No such current report") },
  }),
};

/** Reports a trail shows now. Filtered on read, so nothing appears past its expiry even if the sweep is late. */
export const current = and(
  eq(conditionReports.moderationState, "live"),
  isNull(conditionReports.clearedAt),
  isNull(conditionReports.deletedAt),
  or(isNull(conditionReports.expiresAt), sql`${conditionReports.expiresAt} > now()`),
);

export function conditionRoutes({ db, screener, capUsd }: ConditionDeps) {
  const app = new OpenAPIHono<AppEnv>({
    defaultHook: (result, c) => {
      if (!result.success) return c.json({ error: "invalid_request" }, 400);
    },
  });

  async function load(where: ReturnType<typeof and>, viewer?: string): Promise<ApiCondition[]> {
    const rows = await db
      .select({ r: conditionReports, name: user.name })
      .from(conditionReports)
      .innerJoin(user, eq(user.id, conditionReports.userId))
      .where(and(where, isNull(user.deletedAt)))
      .orderBy(desc(conditionReports.createdAt));
    return rows.map(({ r, name }) => ({
      id: r.id,
      kind: r.kind,
      type: r.type,
      note: r.note,
      waterPoi: r.waterPoi,
      author: name,
      createdAt: r.createdAt.toISOString(),
      expiresAt: r.expiresAt?.toISOString() ?? null,
      unconfirmed: r.unconfirmed,
      disputed: r.disputed,
      confirmations: r.confirmations,
      mine: r.userId === viewer,
      state: r.moderationState,
    }));
  }

  app.openapi(routes.list, async (c) => {
    const [t] = await db.select({ id: trails.id }).from(trails).where(eq(trails.slug, c.req.valid("param").slug));
    if (!t) return c.json({ error: "not_found" }, 404);
    const viewer = c.get("user")?.id;
    // Your own reports still waiting for a moderator show to you, too.
    const mineWaiting = viewer ? and(eq(conditionReports.userId, viewer), eq(conditionReports.moderationState, "pending"), isNull(conditionReports.deletedAt)) : undefined;
    const reports = await load(and(eq(conditionReports.trailId, t.id), mineWaiting ? or(current, mineWaiting) : current), viewer);
    c.header("Cache-Control", viewer ? "private, no-store" : "public, max-age=60");
    return c.json(reports, 200);
  });

  const writesOnly = (mw: MiddlewareHandler<AppEnv>): MiddlewareHandler<AppEnv> => async (c, next) => (c.req.method === "GET" ? next() : mw(c, next));
  app.use("/v1/trails/:slug/conditions", writesOnly(requireUser), writesOnly(idempotent(db)), writesOnly(rateLimit(db, "condition")));
  for (const path of ["/v1/conditions/:id/still", "/v1/conditions/:id/gone"]) app.use(path, requireUser, idempotent(db), rateLimit(db, "vote"));

  app.openapi(routes.create, async (c) => {
    const me = c.get("user");
    if (!me) return c.json({ error: "sign_in_required" }, 401);
    const [t] = await db.select({ id: trails.id, data: trails.data }).from(trails).where(eq(trails.slug, c.req.valid("param").slug));
    if (!t) return c.json({ error: "not_found" }, 404);
    const { type, note, waterPoi } = c.req.valid("json");
    const water = (WATER_TYPES as readonly string[]).includes(type);
    if (water && !t.data.pois?.some((p) => p.kind === "water" && p.osm === waterPoi)) return c.json({ error: "not_a_water_point" }, 400);
    // One current report per person, trail and type: a closure can't be posted ten times over.
    const [mine] = await db
      .select({ id: conditionReports.id })
      .from(conditionReports)
      .where(and(eq(conditionReports.trailId, t.id), eq(conditionReports.userId, me.id), eq(conditionReports.type, type), current));
    if (mine) return c.json({ error: "already_reported" }, 409);
    const screened = await screenPost({ db, screener, capUsd }, { kind: "condition", text: note, trailName: t.data.name }, { ...me, approved: await approvedCount(db, me.id) });
    const id = uuidv7();
    const now = new Date();
    await db.insert(conditionReports).values({
      id,
      trailId: t.id,
      userId: me.id,
      kind: water ? "water" : "condition",
      type,
      note: note || null,
      waterPoi: water ? (waterPoi ?? null) : null,
      moderationState: screened.state,
      moderationReasons: screened.reasons,
      // Shows at once (safety first), marked unconfirmed until someone trusted confirms it: a closure from anyone below
      // Trusted, anything else from a New member.
      unconfirmed: type === "closed" ? !isTrusted(me.trustLevel as 0 | 1 | 2, me.role) : me.role === "member" && me.trustLevel < 1,
      expiresAt: expiresAt(type as ConditionType | WaterType, now),
    });
    const [made] = await load(eq(conditionReports.id, id), me.id);
    if (!made) throw new Error("report vanished");
    return c.json(made, 201);
  });

  async function currentReport(id: string) {
    const [r] = await db.select().from(conditionReports).where(and(eq(conditionReports.id, id), current));
    return r;
  }

  app.openapi(routes.still, async (c) => {
    const me = c.get("user");
    const { id } = c.req.valid("param");
    const r = await currentReport(id);
    if (!r || !me) return c.json({ error: "not_found" }, 404);
    if (r.userId === me.id) return c.json({ error: "own_report" }, 400);
    const voted = await db.insert(conditionVotes).values({ reportId: id, userId: me.id, vote: "still" }).onConflictDoNothing().returning({ id: conditionVotes.reportId });
    // Only Members and above count, so a throwaway account can't keep a stale report alive.
    const counts = me.role !== "member" || me.trustLevel >= 1;
    if (voted.length && counts) {
      await db
        .update(conditionReports)
        .set({
          confirmations: sql`${conditionReports.confirmations} + 1`,
          // A Trusted member's confirmation takes the "unconfirmed" mark off; any confirmation restarts the expiry.
          ...(isTrusted(me.trustLevel as 0 | 1 | 2, me.role) ? { unconfirmed: false } : {}),
          expiresAt: expiresAt(r.type as ConditionType | WaterType, new Date(), r.createdAt),
          updatedAt: sql`now()`,
        })
        .where(eq(conditionReports.id, id));
    }
    const [after] = await load(eq(conditionReports.id, id), me.id);
    if (!after) return c.json({ error: "not_found" }, 404);
    return c.json(after, 200);
  });

  app.openapi(routes.gone, async (c) => {
    const me = c.get("user");
    const { id } = c.req.valid("param");
    const r = await currentReport(id);
    if (!r || !me) return c.json({ error: "not_found" }, 404);
    const clear = () => db.update(conditionReports).set({ clearedAt: sql`now()`, clearedBy: me.id, updatedAt: sql`now()` }).where(eq(conditionReports.id, id));
    if (r.userId === me.id || isTrusted(me.trustLevel as 0 | 1 | 2, me.role)) {
      await clear();
      return c.json({ cleared: true }, 200);
    }
    await db.insert(conditionVotes).values({ reportId: id, userId: me.id, vote: "gone" }).onConflictDoNothing();
    // A safety report (closure, flood, hazard, water) is never cleared by votes: it's marked disputed for a steward.
    if (r.kind === "water" || SAFETY_TYPES.includes(r.type)) {
      await db.update(conditionReports).set({ disputed: true, updatedAt: sql`now()` }).where(eq(conditionReports.id, id));
      return c.json({ cleared: false }, 200);
    }
    const [{ n } = { n: 0 }] = await db
      .select({ n: count() })
      .from(conditionVotes)
      .innerJoin(user, eq(user.id, conditionVotes.userId))
      .where(and(eq(conditionVotes.reportId, id), eq(conditionVotes.vote, "gone"), sql`(${user.trustLevel} >= 1 or ${user.role} <> 'member')`));
    if (n >= GONE_VOTES_TO_CLEAR) {
      await clear();
      return c.json({ cleared: true }, 200);
    }
    return c.json({ cleared: false }, 200);
  });

  return app;
}
