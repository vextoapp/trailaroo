import { communityTags } from "@trailaroo/core/ratings";
import { and, avg, count, type Db, eq, isNull, reviews, sql, trails, user } from "@trailaroo/db";

/** Live reviews by people whose accounts still exist. */
export const liveReview = (trailId: string) => and(eq(reviews.trailId, trailId), eq(reviews.moderationState, "live"), isNull(reviews.deletedAt), isNull(user.deletedAt));

/** Recomputes a trail's rating, review count and community tags from its live reviews. Call after any review changes state. */
export async function recomputeTrail(db: Db, trailId: string): Promise<void> {
  const [agg] = await db.select({ avg: avg(reviews.rating), n: count() }).from(reviews).innerJoin(user, eq(user.id, reviews.userId)).where(liveReview(trailId));
  const tagRows = await db.select({ tags: reviews.tags }).from(reviews).innerJoin(user, eq(user.id, reviews.userId)).where(liveReview(trailId));
  const n = agg?.n ?? 0;
  await db
    .update(trails)
    .set({ ratingAvg: n > 0 ? Number(agg?.avg) : null, ratingCount: n, communityTags: communityTags(tagRows.map((r) => r.tags)), updatedAt: sql`now()` })
    .where(eq(trails.id, trailId));
}
