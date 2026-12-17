import { z } from "zod";
import { ACTIVITIES } from "./recording";

/** Zod schemas for the recording types. Server and lazy code only: the browser recorder imports "./recording" (no Zod). */
export const activitySchema = z.enum(ACTIVITIES);
export const spanSchema = z.object({ from: z.number(), to: z.number() });
const positionSchema = z.tuple([z.number(), z.number()]);
export const gapSchema = z.object({
  from: z.number(), to: z.number(), fromAt: positionSchema, toAt: positionSchema,
  repair: z.enum(["trail", "straight", "none"]).optional(), addedM: z.number().optional(),
});
/** [seq, t, lon, lat, ele, accuracy, speed], the compact wire form of a Point. */
export const pointTupleSchema = z.tuple([z.number(), z.number(), z.number(), z.number(), z.number().nullable(), z.number(), z.number().nullable()]);
