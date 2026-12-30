// The moderation queue, decisions, appeals and the decision log (SPEC > Community, moderation, trust and safety).
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import {
  type ApiContribution,
  type ApiModItem,
  apiContributionsSchema,
  apiErrorSchema,
  apiModLogSchema,
  apiModQueueSchema,
  MOD_PAGE,
  MOD_TABS,
  MOD_TARGETS,
  type ModTab,
  type ModTarget,
  REMOVE_REASONS,
} from "@trailaroo/core/api";
import { SAFETY_TYPES } from "@trailaroo/core/community-conditions";
import { canModerate } from "@trailaroo/core/trust";
import {
  and,
  appeals,
  asc,
  conditionReports,
  type Db,
  desc,
  editSuggestions,
  eq,
  inArray,
  isNotNull,
  isNull,
  lists,
  moderationActions,
  ne,
  or,
  photos,
  type ReportTarget,
  reports,
  reputationEvents,
  reviews,
  session,
  sql,
  trails,
  trailVersions,
  user,
} from "@trailaroo/db";
import { createMiddleware } from "hono/factory";
import { v7 as uuidv7 } from "uuid";
import { type AppEnv, requireUser, type SessionUser } from "../auth/session";
import { current } from "../conditions/routes";
import { applyDescription } from "../edits/routes";
import { pendingKey, variantKey } from "../photos/process";
import type { PhotoStore } from "../photos/storage";
import { idempotent } from "../writes/idempotency";
import { refreshTrust } from "../writes/trust";
import { setState } from "./targets";

export type ModerationDeps = { db: Db; store: PhotoStore };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAGE = MOD_PAGE;
const ACTIONS = ["approve", "remove", "restore", "confirm", "clear", "accept", "reject"] as const;
type Action = (typeof ACTIONS)[number];

const err = (description: string) => ({ description, content: { "application/json": { schema: apiErrorSchema } } });
const json = <T extends z.ZodType>(description: string, schema: T) => ({ description, content: { "application/json": { schema } } });
const body = <T extends z.ZodType>(schema: T) => ({ content: { "application/json": { schema } } });

type Ref = { type: ModTarget; id: string };
/** A community description is its edit suggestion: one row, two names. */
const norm = (type: ModTarget): ModTarget => (type === "description" ? "suggestion" : type);
const keyOf = (r: Ref) => `${norm(r.type)}:${r.id}`;

type Target = {
  ref: Ref;
  state: string | null;
  authorId: string | null;
  author: string | null;
  trail: { slug: string; name: string } | null;
  text: string | null;
  rating: number | null;
  kind: string | null;
  field?: string;
  trailId?: string;
  flags?: ("unconfirmed" | "disputed")[];
  /** Suggestions: the author's display name, which a community description credits (as edits/routes.ts does). */
  authorName?: string;
  reasons: string[];
  createdAt: Date;
};

const trailName = sql<string>`${trails.data}->>'name'`;
const trailOf = (slug: string | null, name: string | null) => (slug && name ? { slug, name } : null);

/** Loads what each reference points at, in one shape, keyed by `type:id`. Unknown ids are left out. */
async function describe(db: Db, refs: readonly Ref[]): Promise<Map<string, Target>> {
  const out = new Map<string, Target>();
  const ids = (t: ModTarget) => [...new Set(refs.filter((r) => norm(r.type) === t).map((r) => r.id))];
  const uuids = (t: ModTarget) => ids(t).filter((id) => UUID.test(id));
  const put = (t: Target) => out.set(keyOf(t.ref), t);

  if (uuids("review").length) {
    const rows = await db
      .select({ id: reviews.id, state: reviews.moderationState, authorId: reviews.userId, author: user.handle, slug: trails.slug, name: trailName, text: reviews.body, rating: reviews.rating, reasons: reviews.moderationReasons, createdAt: reviews.createdAt })
      .from(reviews)
      .innerJoin(user, eq(user.id, reviews.userId))
      .innerJoin(trails, eq(trails.id, reviews.trailId))
      .where(and(inArray(reviews.id, uuids("review")), isNull(reviews.deletedAt)));
    for (const r of rows) put({ ref: { type: "review", id: r.id }, state: r.state, authorId: r.authorId, author: r.author, trail: trailOf(r.slug, r.name), text: r.text, rating: r.rating, kind: null, reasons: r.reasons, createdAt: r.createdAt });
  }
  if (uuids("photo").length) {
    const rows = await db
      .select({ id: photos.id, state: photos.moderationState, authorId: photos.ownerId, author: user.handle, slug: trails.slug, name: trailName, text: photos.altText, reasons: photos.moderationReasons, createdAt: photos.createdAt })
      .from(photos)
      .innerJoin(user, eq(user.id, photos.ownerId))
      .leftJoin(trails, eq(trails.id, photos.trailId))
      .where(and(inArray(photos.id, uuids("photo")), isNull(photos.deletedAt)));
    for (const r of rows) put({ ref: { type: "photo", id: r.id }, state: r.state, authorId: r.authorId, author: r.author, trail: trailOf(r.slug, r.name), text: r.text, rating: null, kind: null, reasons: r.reasons, createdAt: r.createdAt });
  }
  if (uuids("condition").length) {
    const rows = await db
      .select({ id: conditionReports.id, state: conditionReports.moderationState, authorId: conditionReports.userId, author: user.handle, slug: trails.slug, name: trailName, text: conditionReports.note, kind: conditionReports.type, reasons: conditionReports.moderationReasons, unconfirmed: conditionReports.unconfirmed, disputed: conditionReports.disputed, createdAt: conditionReports.createdAt })
      .from(conditionReports)
      .innerJoin(user, eq(user.id, conditionReports.userId))
      .innerJoin(trails, eq(trails.id, conditionReports.trailId))
      .where(and(inArray(conditionReports.id, uuids("condition")), isNull(conditionReports.deletedAt)));
    for (const r of rows) {
      const flags = [...(r.unconfirmed ? (["unconfirmed"] as const) : []), ...(r.disputed ? (["disputed"] as const) : [])];
      put({ ref: { type: "condition", id: r.id }, state: r.state, authorId: r.authorId, author: r.author, trail: trailOf(r.slug, r.name), text: r.text, rating: null, kind: r.kind, flags, reasons: r.reasons, createdAt: r.createdAt });
    }
  }
  if (uuids("suggestion").length) {
    const rows = await db
      .select({ id: editSuggestions.id, state: editSuggestions.state, authorId: editSuggestions.userId, author: user.handle, authorName: user.name, trailId: trails.id, slug: trails.slug, name: trailName, text: editSuggestions.value, kind: editSuggestions.field, reasons: editSuggestions.moderationReasons, createdAt: editSuggestions.createdAt })
      .from(editSuggestions)
      .innerJoin(user, eq(user.id, editSuggestions.userId))
      .innerJoin(trails, eq(trails.id, editSuggestions.trailId))
      .where(inArray(editSuggestions.id, uuids("suggestion")));
    for (const r of rows) put({ ref: { type: "suggestion", id: r.id }, state: r.state, authorId: r.authorId, author: r.author, trail: trailOf(r.slug, r.name), text: r.text, rating: null, kind: r.kind, field: r.kind, trailId: r.trailId, authorName: r.authorName, reasons: r.reasons, createdAt: r.createdAt });
  }
  if (ids("trail").length) {
    const rows = await db.select({ slug: trails.slug, name: trailName, createdAt: trails.createdAt }).from(trails).where(inArray(trails.slug, ids("trail")));
    for (const r of rows) put({ ref: { type: "trail", id: r.slug }, state: null, authorId: null, author: null, trail: trailOf(r.slug, r.name), text: null, rating: null, kind: null, reasons: [], createdAt: r.createdAt });
  }
  if (ids("user").length) {
    const rows = await db.select({ id: user.id, handle: user.handle, bio: user.bio, createdAt: user.createdAt, bannedAt: user.bannedAt }).from(user).where(inArray(user.id, ids("user")));
    for (const r of rows) put({ ref: { type: "user", id: r.id }, state: r.bannedAt ? "banned" : null, authorId: r.id, author: r.handle, trail: null, text: r.bio, rating: null, kind: null, reasons: [], createdAt: r.createdAt });
  }
  if (uuids("list").length) {
    const rows = await db
      .select({ id: lists.id, visibility: lists.visibility, authorId: lists.ownerId, author: user.handle, name: lists.name, createdAt: lists.createdAt })
      .from(lists)
      .innerJoin(user, eq(user.id, lists.ownerId))
      .where(and(inArray(lists.id, uuids("list")), isNull(lists.deletedAt)));
    for (const r of rows) put({ ref: { type: "list", id: r.id }, state: r.visibility, authorId: r.authorId, author: r.author, trail: null, text: r.name, rating: null, kind: null, reasons: [], createdAt: r.createdAt });
  }
  return out;
}

/** Which items each tab holds, oldest first: one more than a page, so the count can say "50+". */
async function tabRefs(db: Db, tab: ModTab): Promise<Ref[]> {
  if (tab === "held") {
    const [r, p, c, unconfirmed] = await Promise.all([
      db.select({ id: reviews.id, at: reviews.createdAt }).from(reviews).where(and(eq(reviews.moderationState, "pending"), isNull(reviews.deletedAt))).orderBy(asc(reviews.createdAt)).limit(PAGE + 1),
      // Photos wait only once they belong to something; an upload nobody posted is swept away.
      db.select({ id: photos.id, at: photos.createdAt }).from(photos).where(and(eq(photos.moderationState, "pending"), isNotNull(photos.parentId), isNull(photos.deletedAt))).orderBy(asc(photos.createdAt)).limit(PAGE + 1),
      db.select({ id: conditionReports.id, at: conditionReports.createdAt }).from(conditionReports).where(and(eq(conditionReports.moderationState, "pending"), isNull(conditionReports.deletedAt))).orderBy(asc(conditionReports.createdAt)).limit(PAGE + 1),
      // Unconfirmed closures and hazards are shown at once; a moderator confirms or clears them.
      db
        .select({ id: conditionReports.id, at: conditionReports.createdAt })
        .from(conditionReports)
        .where(and(current, eq(conditionReports.unconfirmed, true), inArray(conditionReports.type, [...SAFETY_TYPES])))
        .orderBy(asc(conditionReports.createdAt))
        .limit(PAGE + 1),
    ]);
    return [...r.map((x) => ({ ...x, type: "review" as const })), ...p.map((x) => ({ ...x, type: "photo" as const })), ...[...c, ...unconfirmed].map((x) => ({ ...x, type: "condition" as const }))]
      .sort((a, b) => a.at.getTime() - b.at.getTime())
      .slice(0, PAGE + 1)
      .map(({ type, id }) => ({ type, id }));
  }
  if (tab === "reported") {
    const rows = await db
      .select({ type: reports.targetType, id: reports.targetId })
      .from(reports)
      .where(eq(reports.state, "open"))
      .groupBy(reports.targetType, reports.targetId)
      .orderBy(sql`min(${reports.createdAt})`)
      .limit(PAGE + 1);
    return rows.map((r) => ({ type: r.type, id: r.id }));
  }
  if (tab === "edits") {
    const rows = await db
      .select({ id: editSuggestions.id })
      .from(editSuggestions)
      .where(or(eq(editSuggestions.state, "pending"), and(eq(editSuggestions.state, "live"), sql`${editSuggestions.reviewWindowEndsAt} > now()`)))
      .orderBy(asc(editSuggestions.createdAt))
      .limit(PAGE + 1);
    return rows.map((r) => ({ type: "suggestion" as const, id: r.id }));
  }
  const rows = await db.select({ type: appeals.targetType, id: appeals.targetId }).from(appeals).where(eq(appeals.state, "open")).orderBy(asc(appeals.createdAt)).limit(PAGE + 1);
  return rows.map((r) => ({ type: r.type as ModTarget, id: r.id }));
}

/** The latest removal of each item: who, when and why. */
async function removals(db: Db, refs: readonly Ref[]) {
  const out = new Map<string, { by: string | null; byName: string | null; at: Date; reason: string | null; note: string | null }>();
  if (!refs.length) return out;
  const rows = await db
    .select({ type: moderationActions.targetType, id: moderationActions.targetId, by: moderationActions.moderatorId, byName: user.name, at: moderationActions.createdAt, reason: moderationActions.reason, note: moderationActions.note })
    .from(moderationActions)
    .leftJoin(user, eq(user.id, moderationActions.moderatorId))
    .where(and(inArray(moderationActions.targetId, refs.map((r) => r.id)), inArray(moderationActions.action, ["remove", "reject"])))
    .orderBy(desc(moderationActions.createdAt));
  for (const r of rows) {
    const k = keyOf({ type: r.type as ModTarget, id: r.id });
    if (!out.has(k)) out.set(k, { by: r.by, byName: r.byName, at: r.at, reason: r.reason, note: r.note });
  }
  return out;
}

/** Other people who could decide an appeal instead of the moderator who removed the item. */
async function otherModerators(db: Db, me: string): Promise<number> {
  const rows = await db
    .select({ id: user.id })
    .from(user)
    .where(and(inArray(user.role, ["steward", "staff"]), ne(user.id, me), isNull(user.bannedAt), isNull(user.deletedAt)))
    .limit(1);
  return rows.length;
}

const refJson = (type: ModTarget, id: string) => sql`${JSON.stringify({ type: norm(type), id })}::jsonb`;

/** Adds a reputation event once per item and kind (a unique index makes repeats and races count once). */
async function repute(db: Db, userId: string, kind: "approved" | "upheld_report", ref: Ref) {
  await db
    .insert(reputationEvents)
    .values({ id: uuidv7(), userId, kind, ref: { type: norm(ref.type), id: ref.id } })
    .onConflictDoNothing();
}

/** Puts a suggestion's change on the trail (name and description; other fields are applied by hand or in OSM). */
async function applySuggestion(db: Db, t: Target, by: string, { unlessReplaced = false } = {}) {
  if (!t.trailId || !t.text) return;
  const [row] = await db.select({ overrides: trails.overrides }).from(trails).where(eq(trails.id, t.trailId));
  if (!row) return;
  if (t.field === "description") {
    // Restoring an old description never overwrites a newer community one.
    if (unlessReplaced && row.overrides.descriptionSuggestion) return;
    await applyDescription(db, t.trailId, t.ref.id, t.text, by);
  }
  if (t.field === "name") {
    if (unlessReplaced && row.overrides.name) return;
    await db.insert(trailVersions).values({ id: uuidv7(), trailId: t.trailId, previous: { overrides: row.overrides }, reason: "community-edit" });
    await db.update(trails).set({ overrides: { ...row.overrides, name: t.text }, updatedAt: sql`now()` }).where(eq(trails.id, t.trailId));
  }
}

/** Takes an accepted suggestion off the trail again: the description (with history) or the name, if it's still theirs. */
async function withdrawSuggestion(deps: ModerationDeps, t: Target) {
  if (t.field === "description") await setState(deps, "description", t.ref.id, "removed");
  if (t.field === "name" && t.trailId) {
    const [row] = await deps.db.select({ overrides: trails.overrides }).from(trails).where(eq(trails.id, t.trailId));
    if (row?.overrides.name !== t.text) return; // a later edit already replaced it
    const { name: _n, ...rest } = row.overrides;
    await deps.db.insert(trailVersions).values({ id: uuidv7(), trailId: t.trailId, previous: { overrides: row.overrides }, reason: "rollback" });
    await deps.db.update(trails).set({ overrides: rest, updatedAt: sql`now()` }).where(eq(trails.id, t.trailId));
  }
}

type Outcome = { ok: true } | { ok: false; status: 400 | 409; error: string };
const bad = (error: string, status: 400 | 409 = 400): Outcome => ({ ok: false, status, error });
const STATEFUL = ["review", "photo", "condition"] as const;
const isStateful = (t: ModTarget): t is (typeof STATEFUL)[number] => (STATEFUL as readonly string[]).includes(t);
const isGone = (state: string | null) => state === "removed" || state === "rejected";

/**
 * Carries out one decision on one item and logs it. Reports on the item are settled with it: upheld when it's
 * removed, dismissed otherwise. Approvals count towards the author's trust; removals count against it (once).
 */
async function decide(deps: ModerationDeps, me: SessionUser, t: Target, asked: Action, reason: string | null, note: string | null): Promise<Outcome> {
  const { db } = deps;
  const type = norm(t.ref.type);
  const id = t.ref.id;
  // Approving something a moderator removed is restoring it.
  const action: Action = asked === "approve" && isGone(t.state) ? "restore" : asked;
  let settle: "upheld" | "dismissed" = "dismissed";
  let earned = false;

  if (action === "approve" || action === "restore") {
    if (action === "restore" && !isGone(t.state)) return bad("not_removed", 409);
    if (isStateful(type)) {
      await setState(deps, type, id, "live"); // also ends a condition report's "disputed" mark
      // A moderator approving a held condition report has checked it: that's a confirmation too.
      if (type === "condition") await db.update(conditionReports).set({ unconfirmed: false }).where(eq(conditionReports.id, id));
      earned = t.state === "pending";
    } else if (type === "suggestion" && action === "restore") {
      await applySuggestion(db, t, t.authorName ?? "", { unlessReplaced: true });
      await db.update(editSuggestions).set({ state: "accepted", decidedBy: me.id, decidedAt: sql`now()` }).where(eq(editSuggestions.id, id));
    }
    if (action === "restore") {
      // A restored item no longer counts against its author, and any open appeal about it is answered.
      if (t.authorId) await db.delete(reputationEvents).where(and(eq(reputationEvents.userId, t.authorId), eq(reputationEvents.kind, "upheld_report"), sql`${reputationEvents.ref} = ${refJson(type, id)}`));
      await db.update(appeals).set({ state: "restored", decidedBy: me.id, decidedAt: new Date() }).where(and(eq(appeals.targetId, id), eq(appeals.state, "open")));
    }
  } else if (action === "remove") {
    if (!reason) return bad("reason_required");
    if (isGone(t.state)) return bad("already_removed", 409);
    if (isStateful(type)) await setState(deps, type, id, "removed");
    else if (type === "suggestion") {
      if (t.state === "live" || t.state === "accepted") await withdrawSuggestion(deps, t);
      await db.update(editSuggestions).set({ state: "rejected", decidedBy: me.id, decidedAt: sql`now()` }).where(eq(editSuggestions.id, id));
    } else if (type === "list") await db.update(lists).set({ visibility: "private", linkToken: null, updatedAt: sql`now()` }).where(eq(lists.id, id));
    else return bad("not_supported");
    settle = "upheld";
    if (t.authorId) await repute(db, t.authorId, "upheld_report", t.ref);
  } else if (action === "confirm" || action === "clear") {
    if (type !== "condition") return bad("not_supported");
    if (action === "confirm") {
      await db.update(conditionReports).set({ unconfirmed: false, disputed: false, moderationState: "live", updatedAt: sql`now()` }).where(eq(conditionReports.id, id));
      earned = t.state === "pending";
    } else await db.update(conditionReports).set({ clearedAt: sql`now()`, clearedBy: me.id, updatedAt: sql`now()` }).where(eq(conditionReports.id, id));
  } else {
    // Accept or reject a suggestion. Rejecting is "not this change", not a penalty; Remove (with a reason) is for abuse.
    if (type !== "suggestion") return bad("not_supported");
    if (t.state !== "pending" && t.state !== "live") return bad("already_decided", 409);
    if (action === "accept") {
      if (t.state === "pending") await applySuggestion(db, t, t.authorName ?? "");
      await db.update(editSuggestions).set({ state: "accepted", decidedBy: me.id, decidedAt: sql`now()` }).where(eq(editSuggestions.id, id));
      earned = true;
    } else {
      if (t.state === "live") await withdrawSuggestion(deps, t);
      await db.update(editSuggestions).set({ state: "rejected", decidedBy: me.id, decidedAt: sql`now()` }).where(eq(editSuggestions.id, id));
    }
  }

  await db
    .update(reports)
    .set({ state: settle, decidedBy: me.id, decidedAt: sql`now()` })
    .where(and(eq(reports.targetId, id), eq(reports.targetType, (type === "suggestion" ? "description" : type) as ReportTarget), eq(reports.state, "open")));
  // Approving a trail page, person or list only dismisses its reports: log it as that.
  const logged = action === "approve" && !isStateful(type) && type !== "suggestion" ? "dismiss_reports" : action;
  await db.insert(moderationActions).values({ id: uuidv7(), moderatorId: me.id, targetType: type, targetId: id, action: logged, reason, note });
  if (t.authorId && earned) await repute(db, t.authorId, "approved", t.ref);
  if (t.authorId && type !== "user") await refreshTrust(db, t.authorId);
  return { ok: true };
}

const requireModerator = createMiddleware<AppEnv>(async (c, next) => {
  const me = c.get("user");
  if (!me) return c.json({ error: "sign_in_required" }, 401);
  if (!canModerate(me.role)) return c.json({ error: "moderators_only" }, 403);
  await next();
});
const requireStaff = createMiddleware<AppEnv>(async (c, next) => {
  if (c.get("user")?.role !== "staff") return c.json({ error: "staff_only" }, 403);
  await next();
});

const targetParams = z.object({ targetType: z.enum(MOD_TARGETS), id: z.string().min(1).max(200) });
const idParam = z.object({ id: z.string().min(1).max(200) });
const ok = json("Done", z.object({ ok: z.literal(true) }));

const routes = {
  queue: createRoute({
    method: "get",
    path: "/v1/moderation/queue",
    summary: "The moderation queue: held posts, reported items, edit suggestions or appeals (stewards and staff)",
    request: { query: z.object({ tab: z.enum(MOD_TABS).default("held") }) },
    responses: { 200: json("Items, oldest first, and how many each tab holds", apiModQueueSchema), 401: err("Not signed in"), 403: err("Not a moderator") },
  }),
  log: createRoute({
    method: "get",
    path: "/v1/moderation/log",
    summary: "Recent moderation decisions (stewards and staff)",
    responses: { 200: json("Newest first", apiModLogSchema), 401: err("Not signed in"), 403: err("Not a moderator") },
  }),
  photo: createRoute({
    method: "get",
    path: "/v1/moderation/photos/{id}",
    summary: "A held photo, privately, for moderators",
    request: { params: z.object({ id: z.uuid() }) },
    responses: { 200: { description: "WebP, 960 px wide", content: { "image/webp": { schema: z.string().openapi({ type: "string", format: "binary" }) } } }, 403: err("Not a moderator"), 404: err("No such photo") },
  }),
  act: createRoute({
    method: "post",
    path: "/v1/moderation/{targetType}/{id}",
    summary: "Decide on an item: approve, remove (with a reason), restore, confirm or clear a condition report, accept or reject a suggestion",
    request: { params: targetParams, body: body(z.object({ action: z.enum(ACTIONS), reason: z.enum(REMOVE_REASONS).optional(), note: z.string().trim().max(500).optional() })) },
    responses: { 200: ok, 400: err("Missing reason or not possible for this item"), 403: err("Not a moderator, or your own post"), 404: err("No such item"), 409: err("Already decided") },
  }),
  role: createRoute({
    method: "post",
    path: "/v1/users/{id}/role",
    summary: "Make someone a steward, or take it back (staff)",
    request: { params: idParam, body: body(z.object({ role: z.enum(["member", "steward"]) })) },
    responses: { 200: ok, 403: err("Not staff, or the person is staff"), 404: err("No such person") },
  }),
  ban: createRoute({
    method: "post",
    path: "/v1/users/{id}/ban",
    summary: "Ban someone: they're signed out everywhere and can't sign in (staff)",
    request: { params: idParam, body: body(z.object({ reason: z.string().trim().min(1).max(500) })) },
    responses: { 200: ok, 403: err("Not staff, or the person is staff"), 404: err("No such person") },
  }),
  appeal: createRoute({
    method: "post",
    path: "/v1/appeals",
    summary: "Appeal the removal of your own post (once per item)",
    request: { body: body(z.object({ targetType: z.enum(MOD_TARGETS), targetId: z.string().min(1).max(200), message: z.string().trim().min(1).max(1000) })) },
    responses: { 201: json("Sent to a moderator", z.object({ id: z.string() })), 400: err("Not removed"), 404: err("Not your post"), 409: err("Already appealed") },
  }),
  decideAppeal: createRoute({
    method: "post",
    path: "/v1/appeals/{id}/decide",
    summary: "Restore the item or keep it removed (a different moderator from the one who removed it, where there is one)",
    request: { params: z.object({ id: z.uuid() }), body: body(z.object({ decision: z.enum(["restore", "keep"]), note: z.string().trim().max(500).optional() })) },
    responses: { 200: ok, 403: err("You removed it and another moderator can decide, or it's your own appeal"), 404: err("No open appeal"), 409: err("Nothing to restore") },
  }),
  contributions: createRoute({
    method: "get",
    path: "/v1/me/contributions",
    summary: "Your reviews, photos, condition reports and suggestions, with their status and any removal reason",
    responses: { 200: json("Newest first", apiContributionsSchema), 401: err("Not signed in") },
  }),
};

export function moderationRoutes(deps: ModerationDeps) {
  const { db, store } = deps;
  const app = new OpenAPIHono<AppEnv>({
    defaultHook: (result, c) => {
      if (!result.success) return c.json({ error: "invalid_request" }, 400);
    },
  });
  app.use("/v1/moderation/*", requireUser, requireModerator);
  app.on("POST", "/v1/moderation/*", idempotent(db));
  // Named paths, not /v1/users/:id/*: that would also catch public profiles at /v1/users/{handle}.
  for (const path of ["/v1/users/:id/role", "/v1/users/:id/ban"]) app.use(path, requireUser, requireStaff, idempotent(db));
  app.use("/v1/appeals", requireUser, idempotent(db));
  app.use("/v1/appeals/:id/decide", requireUser, requireModerator, idempotent(db));
  app.use("/v1/me/contributions", requireUser);

  app.openapi(routes.queue, async (c) => {
    const me = c.get("user") as SessionUser;
    const tab = c.req.valid("query").tab;
    const all = Object.fromEntries(await Promise.all(MOD_TABS.map(async (t) => [t, await tabRefs(db, t)] as const))) as Record<ModTab, Ref[]>;
    const refs = all[tab].slice(0, PAGE);
    const [found, removed, openReports, openAppeals, others] = await Promise.all([
      describe(db, refs),
      removals(db, refs),
      refs.length
        ? db.select({ type: reports.targetType, id: reports.targetId, reason: reports.reason, note: reports.note }).from(reports).where(and(eq(reports.state, "open"), inArray(reports.targetId, refs.map((r) => r.id))))
        : [],
      tab === "appeals" ? db.select().from(appeals).where(eq(appeals.state, "open")) : [],
      otherModerators(db, me.id),
    ]);
    // Reports and appeals about things that no longer exist (deleted, or a made-up id) are settled here, so they
    // can't fill the tab and hide real ones.
    const missing = refs.filter((r) => !found.has(keyOf(r)));
    if (missing.length) {
      const ids = missing.map((r) => r.id);
      await db.update(reports).set({ state: "dismissed", decidedAt: sql`now()` }).where(and(inArray(reports.targetId, ids), eq(reports.state, "open")));
      await db.update(appeals).set({ state: "kept", decidedAt: new Date(), note: "gone" }).where(and(inArray(appeals.targetId, ids), eq(appeals.state, "open")));
    }
    const items: ApiModItem[] = [];
    for (const ref of refs) {
      const t = found.get(keyOf(ref));
      if (!t) continue;
      const appeal = openAppeals.find((a) => keyOf({ type: a.targetType as ModTarget, id: a.targetId }) === keyOf(ref));
      const gone = removed.get(keyOf(ref));
      items.push({
        targetType: ref.type,
        targetId: ref.id,
        state: t.state,
        author: t.author,
        trail: t.trail,
        text: t.text,
        rating: t.rating,
        kind: t.kind,
        photoUrl: norm(ref.type) === "photo" ? `/v1/moderation/photos/${ref.id}` : null,
        reasons: t.reasons,
        flags: t.flags ?? [],
        reports: openReports.filter((r) => keyOf({ type: r.type, id: r.id }) === keyOf(ref)).map((r) => ({ reason: r.reason, note: r.note })),
        createdAt: t.createdAt.toISOString(),
        canAct: t.authorId !== me.id,
        appeal: appeal
          ? {
              id: appeal.id,
              message: appeal.message,
              removedBy: gone?.byName ?? null,
              removedAt: gone?.at.toISOString() ?? null,
              removedReason: gone?.reason ?? null,
              canDecide: appeal.userId !== me.id && (appeal.removedBy !== me.id || others === 0),
            }
          : null,
      });
    }
    return c.json({ items, counts: { held: all.held.length, reported: all.reported.length, edits: all.edits.length, appeals: all.appeals.length } }, 200);
  });

  app.openapi(routes.log, async (c) => {
    const rows = await db
      .select({ id: moderationActions.id, at: moderationActions.createdAt, moderator: user.name, by: moderationActions.by, action: moderationActions.action, targetType: moderationActions.targetType, targetId: moderationActions.targetId, reason: moderationActions.reason })
      .from(moderationActions)
      .leftJoin(user, eq(user.id, moderationActions.moderatorId))
      .orderBy(desc(moderationActions.createdAt))
      .limit(PAGE);
    const found = await describe(db, rows.map((r) => ({ type: r.targetType as ModTarget, id: r.targetId })));
    return c.json(
      rows.map((r) => ({ id: r.id, at: r.at.toISOString(), moderator: r.moderator, by: r.by, action: r.action, targetType: r.targetType, trail: found.get(keyOf({ type: r.targetType as ModTarget, id: r.targetId }))?.trail ?? null, reason: r.reason })),
      200,
    );
  });

  app.openapi(routes.photo, async (c) => {
    const { id } = c.req.valid("param");
    // Only photos a moderator has reason to look at: held, hidden, removed, or reported.
    const [p] = await db.select({ state: photos.moderationState }).from(photos).where(and(eq(photos.id, id), isNotNull(photos.parentId), isNull(photos.deletedAt)));
    const [reported] = p?.state === "live" ? await db.select({ id: reports.id }).from(reports).where(and(eq(reports.targetType, "photo"), eq(reports.targetId, id), eq(reports.state, "open"))).limit(1) : [];
    if (!p || (p.state === "live" && !reported)) return c.json({ error: "not_found" }, 404);
    const bytes = (await store.get("private", pendingKey(id, 960))) ?? (await store.get("public", variantKey(id, 960)));
    if (!bytes) return c.json({ error: "not_found" }, 404);
    return c.body(bytes as Uint8Array<ArrayBuffer>, 200, { "Content-Type": "image/webp", "Cache-Control": "private, no-store" });
  });

  app.openapi(routes.act, async (c) => {
    const me = c.get("user") as SessionUser;
    const { targetType, id } = c.req.valid("param");
    const ref = { type: targetType, id };
    const t = (await describe(db, [ref])).get(keyOf(ref));
    if (!t) return c.json({ error: "not_found" }, 404);
    if (t.authorId === me.id) return c.json({ error: "own_post" }, 403);
    const input = c.req.valid("json");
    const done = await decide(deps, me, t, input.action, input.reason ?? null, input.note ?? null);
    if (!done.ok) return c.json({ error: done.error }, done.status);
    return c.json({ ok: true as const }, 200);
  });

  /** Staff can't be changed or banned through the API; that's done in config (STAFF_EMAILS). */
  async function person(id: string) {
    const [u] = await db.select({ id: user.id, role: user.role }).from(user).where(and(eq(user.id, id), isNull(user.deletedAt)));
    return u;
  }

  app.openapi(routes.role, async (c) => {
    const me = c.get("user") as SessionUser;
    const u = await person(c.req.valid("param").id);
    if (!u) return c.json({ error: "not_found" }, 404);
    if (u.role === "staff") return c.json({ error: "staff_only_in_config" }, 403);
    const { role } = c.req.valid("json");
    await db.update(user).set({ role, updatedAt: new Date() }).where(eq(user.id, u.id));
    await db.insert(moderationActions).values({ id: uuidv7(), moderatorId: me.id, targetType: "user", targetId: u.id, action: role === "steward" ? "grant_steward" : "revoke_steward" });
    return c.json({ ok: true as const }, 200);
  });

  app.openapi(routes.ban, async (c) => {
    const me = c.get("user") as SessionUser;
    const u = await person(c.req.valid("param").id);
    if (!u) return c.json({ error: "not_found" }, 404);
    if (u.role === "staff") return c.json({ error: "staff_only_in_config" }, 403);
    await db.update(user).set({ bannedAt: new Date(), role: "member", updatedAt: new Date() }).where(eq(user.id, u.id));
    await db.delete(session).where(eq(session.userId, u.id));
    await db.insert(moderationActions).values({ id: uuidv7(), moderatorId: me.id, targetType: "user", targetId: u.id, action: "ban", reason: c.req.valid("json").reason });
    return c.json({ ok: true as const }, 200);
  });

  app.openapi(routes.appeal, async (c) => {
    const me = c.get("user") as SessionUser;
    const input = c.req.valid("json");
    const ref = { type: norm(input.targetType), id: input.targetId };
    const t = (await describe(db, [ref])).get(keyOf(ref));
    if (!t || t.authorId !== me.id) return c.json({ error: "not_found" }, 404);
    if (!isGone(t.state)) return c.json({ error: "not_removed" }, 400);
    const removedBy = (await removals(db, [ref])).get(keyOf(ref))?.by ?? null;
    const made = await db
      .insert(appeals)
      .values({ id: uuidv7(), userId: me.id, targetType: ref.type, targetId: ref.id, message: input.message, removedBy })
      .onConflictDoNothing()
      .returning({ id: appeals.id });
    if (!made[0]) return c.json({ error: "already_appealed" }, 409);
    return c.json({ id: made[0].id }, 201);
  });

  app.openapi(routes.decideAppeal, async (c) => {
    const me = c.get("user") as SessionUser;
    const [a] = await db.select().from(appeals).where(and(eq(appeals.id, c.req.valid("param").id), eq(appeals.state, "open")));
    if (!a) return c.json({ error: "not_found" }, 404);
    if (a.userId === me.id) return c.json({ error: "own_appeal" }, 403);
    if (a.removedBy === me.id && (await otherModerators(db, me.id)) > 0) return c.json({ error: "another_moderator_decides" }, 403);
    const { decision, note } = c.req.valid("json");
    const ref = { type: a.targetType as ModTarget, id: a.targetId };
    if (decision === "restore") {
      const t = (await describe(db, [ref])).get(keyOf(ref));
      if (!t) return c.json({ error: "not_found" }, 404);
      const done = await decide(deps, me, t, "restore", "appeal", note ?? null);
      if (!done.ok) return c.json({ error: done.error }, 409);
    } else await db.insert(moderationActions).values({ id: uuidv7(), moderatorId: me.id, targetType: a.targetType, targetId: a.targetId, action: "keep", reason: "appeal", note: note ?? null });
    await db
      .update(appeals)
      .set({ state: decision === "restore" ? "restored" : "kept", decidedBy: me.id, decidedAt: new Date(), note: note ?? null })
      .where(eq(appeals.id, a.id));
    return c.json({ ok: true as const }, 200);
  });

  app.openapi(routes.contributions, async (c) => {
    const me = c.get("user") as SessionUser;
    const [r, p, cr, s, mine] = await Promise.all([
      db.select({ id: reviews.id }).from(reviews).where(and(eq(reviews.userId, me.id), isNull(reviews.deletedAt))).orderBy(desc(reviews.createdAt)).limit(PAGE),
      db.select({ id: photos.id }).from(photos).where(and(eq(photos.ownerId, me.id), isNotNull(photos.parentId), isNull(photos.deletedAt))).orderBy(desc(photos.createdAt)).limit(PAGE),
      db.select({ id: conditionReports.id }).from(conditionReports).where(and(eq(conditionReports.userId, me.id), isNull(conditionReports.deletedAt))).orderBy(desc(conditionReports.createdAt)).limit(PAGE),
      db.select({ id: editSuggestions.id }).from(editSuggestions).where(eq(editSuggestions.userId, me.id)).orderBy(desc(editSuggestions.createdAt)).limit(PAGE),
      db.select({ type: appeals.targetType, id: appeals.targetId, state: appeals.state }).from(appeals).where(eq(appeals.userId, me.id)),
    ]);
    const refs: Ref[] = [...r.map(({ id }) => ({ type: "review" as const, id })), ...p.map(({ id }) => ({ type: "photo" as const, id })), ...cr.map(({ id }) => ({ type: "condition" as const, id })), ...s.map(({ id }) => ({ type: "suggestion" as const, id }))];
    const [found, removed] = await Promise.all([describe(db, refs), removals(db, refs)]);
    const out: ApiContribution[] = [];
    for (const ref of refs) {
      const t = found.get(keyOf(ref));
      if (!t) continue;
      const gone = removed.get(keyOf(ref));
      const appeal = mine.find((a) => keyOf({ type: a.type as ModTarget, id: a.id }) === keyOf(ref))?.state ?? null;
      const isRemoved = isGone(t.state);
      out.push({
        targetType: ref.type,
        targetId: ref.id,
        state: t.state ?? "live",
        trail: t.trail,
        text: t.text,
        rating: t.rating,
        kind: t.kind,
        createdAt: t.createdAt.toISOString(),
        removedReason: isRemoved ? (gone?.reason ?? null) : null,
        removedNote: isRemoved ? (gone?.note ?? null) : null,
        appeal,
        canAppeal: isRemoved && !appeal,
      });
    }
    out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return c.json(out, 200);
  });

  return app;
}
