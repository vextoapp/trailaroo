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
