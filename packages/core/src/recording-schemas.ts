import { z } from "zod";
import { ACTIVITIES } from "./recording";

/** Latest time accepted from a phone (year 2100), so a wild value is a 400 and never a database error. */
export const MAX_EPOCH_MS = 4_102_444_800_000;

/** Zod schemas for the recording types. Server and lazy code only: the browser recorder imports "./recording" (no Zod). */
export const activitySchema = z.enum(ACTIVITIES);
export const spanSchema = z.object({ from: z.number(), to: z.number() });
const lon = z.number().min(-180).max(180), lat = z.number().min(-90).max(90);
const positionSchema = z.tuple([lon, lat]);
const repairSchema = z.enum(["trail", "straight", "none"]);
export const gapSchema = z.object({
  from: z.number(), to: z.number(), fromAt: positionSchema, toAt: positionSchema,
  repair: repairSchema.optional(), addedM: z.number().optional(),
});
/** How the gap that starts at `from` is filled: one choice, for a hike that may have been changed on another phone too. */
export const gapRepairSchema = z.strictObject({ from: gapSchema.shape.from, repair: repairSchema });
/** The largest magnitude a Postgres `real` (where height, accuracy and speed are stored) can hold. */
const REAL_MAX = 3.4e38;
const real = () => z.number().min(-REAL_MAX).max(REAL_MAX);
/** [seq, t, lon, lat, ele, accuracy, speed], the compact wire form of a Point. Ranges are checked here because this is the server's boundary. */
export const pointTupleSchema = z.tuple([
  z.number().int().min(0).max(2_147_483_647),
  z.number().int().min(0).max(MAX_EPOCH_MS),
  lon,
  lat,
  real().nullable(),
  real().min(0),
  real().nullable(),
]);
