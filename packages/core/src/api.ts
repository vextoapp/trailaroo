import { z } from "zod";
import { trailPhotoSchema, trailSchema } from "./trail";

/** A trail as the public API serves it: the imported record with community edits applied, plus community data. */
export const apiTrailSchema = trailSchema.extend({
  photos: z.array(trailPhotoSchema),
  rating: z.object({ avg: z.number().min(1).max(5).nullable(), count: z.number().int().nonnegative() }),
  communityTags: z.array(z.object({ tag: z.string(), count: z.number().int().positive() })),
});
export type ApiTrail = z.infer<typeof apiTrailSchema>;

export const apiTrailListSchema = z.object({ importedAt: z.iso.date(), trails: z.array(apiTrailSchema) });
export type ApiTrailList = z.infer<typeof apiTrailListSchema>;

export const apiErrorSchema = z.object({ error: z.string() });

/** A review as the API serves it (CC BY-SA 4.0). `state` only on the author's own reviews. */
export const apiReviewSchema = z.object({
  id: z.string(),
  rating: z.number().int().min(1).max(5),
  body: z.string().nullable(),
  tags: z.array(z.string()),
  conditions: z.array(z.string()),
  parking: z.string().nullable(),
  difficultyFelt: z.string().nullable(),
  hikedOn: z.string(),
  activity: z.string().nullable(),
  photoIds: z.array(z.string()),
  author: z.object({ name: z.string(), handle: z.string() }),
  createdAt: z.string(),
  state: z.enum(["pending", "live", "hidden", "removed"]).optional(),
});
export type ApiReview = z.infer<typeof apiReviewSchema>;

export const apiReviewListSchema = z.object({
  summary: z.object({ avg: z.number().nullable(), count: z.number().int(), distribution: z.record(z.string(), z.number().int()) }),
  reviews: z.array(apiReviewSchema),
  nextCursor: z.number().int().nullable(),
  /** The signed-in person's own reviews of this trail that aren't live yet. */
  mine: z.array(apiReviewSchema),
});
export type ApiReviewList = z.infer<typeof apiReviewListSchema>;
