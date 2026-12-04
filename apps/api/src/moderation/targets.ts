// What it means to hide, remove or restore each kind of content (reports and moderators use these).
import { SAFETY_TYPES } from "@trailaroo/core/community-conditions";
import { and, conditionReports, type Db, editSuggestions, eq, isNull, photos, reviews, sql, trails, trailVersions } from "@trailaroo/db";
import { v7 as uuidv7 } from "uuid";
import { recomputeTrail } from "../community/ratings";
import { releasePhoto, withdrawPhoto } from "../photos/routes";
import type { PhotoStore } from "../photos/storage";

export type TargetType = "trail" | "review" | "photo" | "condition" | "description" | "user" | "list";
export type Deps = { db: Db; store: PhotoStore };

/** Puts a review's checked photos on the CDN when it's live, and takes them off when it isn't. */
async function syncReviewPhotos({ db, store }: Deps, reviewId: string, live: boolean) {
  const attached = await db.select({ id: photos.id, state: photos.moderationState }).from(photos).where(and(eq(photos.parentType, "review"), eq(photos.parentId, reviewId), isNull(photos.deletedAt)));
  for (const p of attached) {
    if (live && p.state === "live") await releasePhoto(db, store, p.id);
    if (!live) await withdrawPhoto(db, store, p.id);
  }
}

/** Takes a community description back to the map-data one (or the one before it), keeping history. */
async function revertDescription(db: Db, suggestionId: string) {
  const [s] = await db.select().from(editSuggestions).where(eq(editSuggestions.id, suggestionId));
  if (!s) return;
  const [t] = await db.select({ overrides: trails.overrides }).from(trails).where(eq(trails.id, s.trailId));
  if (t?.overrides.descriptionSuggestion !== suggestionId) return; // a later edit already replaced it
  const { description: _d, descriptionBy: _b, descriptionSuggestion: _s, ...rest } = t.overrides;
  await db.insert(trailVersions).values({ id: uuidv7(), trailId: s.trailId, previous: { overrides: t.overrides }, reason: "rollback" });
  await db.update(trails).set({ overrides: rest, updatedAt: sql`now()` }).where(eq(trails.id, s.trailId));
}

/**
 * Sets the moderation state of one item. `hidden` (reported 3 times) and `removed` (a moderator) both take it out of
 * view; `live` puts it back. Returns false for things that have no state of their own (trails, users, lists).
 */
export async function setState(deps: Deps, type: TargetType, id: string, state: "live" | "hidden" | "removed"): Promise<boolean> {
  const { db, store } = deps;
  if (type === "review") {
    const [r] = await db.update(reviews).set({ moderationState: state, updatedAt: sql`now()` }).where(eq(reviews.id, id)).returning({ trailId: reviews.trailId });
    if (!r) return false;
    await syncReviewPhotos(deps, id, state === "live");
    await recomputeTrail(db, r.trailId);
    return true;
  }
  if (type === "photo") {
    const [p] = await db.select({ parentId: photos.parentId }).from(photos).where(eq(photos.id, id));
    if (!p) return false;
    if (state === "live") {
      const [parent] = p.parentId ? await db.select({ state: reviews.moderationState }).from(reviews).where(eq(reviews.id, p.parentId)) : [];
      if (parent?.state === "live") await releasePhoto(db, store, id);
      else await db.update(photos).set({ moderationState: "live" }).where(eq(photos.id, id));
    } else {
      await withdrawPhoto(db, store, id);
      await db.update(photos).set({ moderationState: state }).where(eq(photos.id, id));
    }
    return true;
  }
  if (type === "condition") {
    const [r] = await db.update(conditionReports).set({ moderationState: state, disputed: false, updatedAt: sql`now()` }).where(eq(conditionReports.id, id)).returning({ id: conditionReports.id });
    return Boolean(r);
  }
  if (type === "description") {
    if (state === "live") return false; // putting a description back is a new edit
    await revertDescription(db, id);
    await db.update(editSuggestions).set({ state: "rejected", decidedAt: sql`now()` }).where(eq(editSuggestions.id, id));
    return true;
  }
  return false;
}

/**
 * Three reports from different people: most content hides until a moderator decides. Safety reports (closures,
 * hazards, water) stay visible, marked "disputed": wrongly hiding a closure is the dangerous mistake.
 */
export async function onThirdReport(deps: Deps, type: TargetType, id: string): Promise<"hidden" | "disputed" | "queued"> {
  if (type === "condition") {
    const [r] = await deps.db.select({ type: conditionReports.type, kind: conditionReports.kind }).from(conditionReports).where(eq(conditionReports.id, id));
    if (r && (r.kind === "water" || SAFETY_TYPES.includes(r.type))) {
      await deps.db.update(conditionReports).set({ disputed: true }).where(eq(conditionReports.id, id));
      return "disputed";
    }
  }
  return (await setState(deps, type, id, "hidden")) ? "hidden" : "queued";
}
