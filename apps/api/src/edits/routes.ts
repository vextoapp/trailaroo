import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { apiErrorSchema } from "@trailaroo/core/api";
import { isTrusted } from "@trailaroo/core/trust";
import { and, count, type Db, editSuggestions, eq, moderationActions, REPORT_REASONS, REPORT_TARGETS, reports, SUGGESTION_FIELDS, sql, trails, trailVersions } from "@trailaroo/db";
import type { MiddlewareHandler } from "hono";
import { v7 as uuidv7 } from "uuid";
import { type AppEnv, requireUser } from "../auth/session";
import type { Screener } from "../moderation/ai";
import { screenPost } from "../moderation/screen";
import { onThirdReport } from "../moderation/targets";
import type { PhotoStore } from "../photos/storage";
import { idempotent } from "../writes/idempotency";
import { rateLimit } from "../writes/rate-limit";
import { approvedCount } from "../writes/trust";

export type EditDeps = { db: Db; store: PhotoStore; screener?: Screener; capUsd: number };

/** Reports from this many different people hide content until a moderator decides (SPEC > Content pipeline). */
export const REPORTS_TO_HIDE = 3;
/** A Trusted member's description edit is live at once but can be taken back within this window. */
const REVIEW_WINDOW_HOURS = 48;

const err = (description: string) => ({ description, content: { "application/json": { schema: apiErrorSchema } } });
const json = <T extends z.ZodType>(description: string, schema: T) => ({ description, content: { "application/json": { schema } } });

const suggestionInput = z.object({
  field: z.enum(SUGGESTION_FIELDS),
  value: z.string().trim().min(1).max(5000),
  reason: z.string().trim().max(500).optional(),
});
const suggestionResult = z.object({ id: z.string(), state: z.enum(["pending", "live", "accepted", "rejected"]) });
const reportInput = z.object({
  targetType: z.enum(REPORT_TARGETS),
  targetId: z.string().min(1).max(200),
  reason: z.enum(REPORT_REASONS),
  note: z.string().trim().max(1000).optional(),
});
const reportResult = z.object({ id: z.string(), outcome: z.enum(["queued", "hidden", "disputed"]) });

const routes = {
  suggest: createRoute({
    method: "post",
    path: "/v1/trails/{slug}/suggestions",
    summary: "Suggest an edit to a trail page (name, difficulty, description, closure or facilities)",
    request: { params: z.object({ slug: z.string().regex(/^[a-z0-9-]+$/) }), body: { content: { "application/json": { schema: suggestionInput } } } },
    responses: { 201: json("Sent: live now (Trusted description edits) or waiting for a moderator", suggestionResult), 401: err("Not signed in"), 404: err("No such trail") },
  }),
  report: createRoute({
    method: "post",
    path: "/v1/reports",
    summary: "Report a trail, review, photo, condition report, description, person or list",
    request: { body: { content: { "application/json": { schema: reportInput } } } },
    responses: { 201: json("Reported", reportResult), 401: err("Not signed in"), 409: err("You've already reported this") },
  }),
};

export function editRoutes({ db, store, screener, capUsd }: EditDeps) {
  const app = new OpenAPIHono<AppEnv>({
    defaultHook: (result, c) => {
      if (!result.success) return c.json({ error: "invalid_request" }, 400);
    },
  });
  const writesOnly = (mw: MiddlewareHandler<AppEnv>): MiddlewareHandler<AppEnv> => async (c, next) => (c.req.method === "GET" ? next() : mw(c, next));
  app.use("/v1/trails/:slug/suggestions", writesOnly(requireUser), writesOnly(idempotent(db)), writesOnly(rateLimit(db, "edit")));
  app.use("/v1/reports", writesOnly(requireUser), writesOnly(idempotent(db)), writesOnly(rateLimit(db, "report")));

  app.openapi(routes.suggest, async (c) => {
    const me = c.get("user");
    if (!me) return c.json({ error: "sign_in_required" }, 401);
    const [t] = await db.select({ id: trails.id, data: trails.data, overrides: trails.overrides }).from(trails).where(eq(trails.slug, c.req.valid("param").slug));
    if (!t) return c.json({ error: "not_found" }, 404);
    const input = c.req.valid("json");
    const screened = await screenPost(
      { db, screener, capUsd },
      { kind: "description", text: `${input.value}\n${input.reason ?? ""}`, trailName: t.data.name },
      { ...me, approved: await approvedCount(db, me.id) },
    );
    const id = uuidv7();
    // Only a Trusted member's description goes live at once (with a review window); everything else waits.
    const goesLive = input.field === "description" && screened.state === "live" && isTrusted(me.trustLevel as 0 | 1 | 2, me.role);
    await db.insert(editSuggestions).values({
      id,
      trailId: t.id,
      userId: me.id,
      field: input.field,
      value: input.value,
      reason: input.reason ?? null,
      state: goesLive ? "live" : "pending",
      moderationReasons: screened.reasons,
      reviewWindowEndsAt: goesLive ? sql`now() + make_interval(hours => ${REVIEW_WINDOW_HOURS})` : null,
    });
    if (goesLive) await applyDescription(db, t.id, id, input.value, me.name);
    return c.json({ id, state: goesLive ? ("live" as const) : ("pending" as const) }, 201);
  });

  app.openapi(routes.report, async (c) => {
    const me = c.get("user");
    if (!me) return c.json({ error: "sign_in_required" }, 401);
    const input = c.req.valid("json");
    const made = await db
      .insert(reports)
      .values({ id: uuidv7(), reporterId: me.id, targetType: input.targetType, targetId: input.targetId, reason: input.reason, note: input.note ?? null })
      .onConflictDoNothing()
      .returning({ id: reports.id });
    const id = made[0]?.id;
    if (!id) return c.json({ error: "already_reported" }, 409);
    const [{ n } = { n: 0 }] = await db
      .select({ n: count() })
      .from(reports)
      .where(and(eq(reports.targetType, input.targetType), eq(reports.targetId, input.targetId), eq(reports.state, "open")));
    let outcome: "queued" | "hidden" | "disputed" = "queued";
    if (n === REPORTS_TO_HIDE) {
      outcome = await onThirdReport({ db, store }, input.targetType, input.targetId);
      if (outcome !== "queued") {
        await db.insert(moderationActions).values({ id: uuidv7(), targetType: input.targetType, targetId: input.targetId, action: outcome === "hidden" ? "hide" : "dispute", reason: `${REPORTS_TO_HIDE} reports`, by: "system" });
      }
    }
    return c.json({ id, outcome }, 201);
  });

  return app;
}

/** Puts a community description on the trail, crediting its author, and keeps the old one in trail_versions. */
export async function applyDescription(db: Db, trailId: string, suggestionId: string, text: string, author: string): Promise<void> {
  const [t] = await db.select({ overrides: trails.overrides }).from(trails).where(eq(trails.id, trailId));
  if (!t) return;
  await db.insert(trailVersions).values({ id: uuidv7(), trailId, previous: { overrides: t.overrides }, reason: "community-edit", editorId: null });
  const by = [...new Set([...(t.overrides.descriptionBy ?? []), author])].slice(-5);
  await db.update(trails).set({ overrides: { ...t.overrides, description: text, descriptionBy: by, descriptionSuggestion: suggestionId }, updatedAt: sql`now()` }).where(eq(trails.id, trailId));
}
