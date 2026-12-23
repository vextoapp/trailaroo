import { DEFAULT_LOCALE, LAST_VIEWED_KEY, PLACE_KINDS, RECENT_SEARCHES_KEY } from "@trailaroo/core/client";
import * as z from "zod/mini";
import { coord, readStored, writeStored } from "./device-store";

/** Recent searches and last-viewed trails: 5 each, newest first, kept on this device only. */
const MAX = 5;

const nonEmpty = () => z.string().check(z.minLength(1));

const viewedSchema = z.array(z.object({ slug: nonEmpty(), name: nonEmpty(), park: z.optional(z.string()), at: z.number() }));
export type Viewed = z.infer<typeof viewedSchema>[number];

const lon = coord(180);
const lat = coord(90);
/** The same shape as `placeSchema` in packages/core/src/places.ts (full Zod, kept out of first-load JS). Change both together. */
const placeSchema = z.union([
  z.tuple([nonEmpty(), z.enum(PLACE_KINDS), lon, lat]),
  z.tuple([nonEmpty(), z.enum(PLACE_KINDS), lon, lat, z.tuple([lon, lat, lon, lat])]),
]);
const recentSchema = z.array(
  z.discriminatedUnion("kind", [z.object({ kind: z.literal("q"), q: nonEmpty() }), z.object({ kind: z.literal("place"), place: placeSchema })]),
);
export type Recent = z.infer<typeof recentSchema>[number];

const push = <T>(list: T[], item: T, key: (x: T) => string): T[] => [item, ...list.filter((x) => key(x) !== key(item))].slice(0, MAX);
const recentKey = (r: Recent) => (r.kind === "q" ? `q:${r.q.toLowerCase()}` : `p:${r.place[0]}|${r.place[1]}|${r.place[2]}`);

export const readViewed = (): Viewed[] => readStored(LAST_VIEWED_KEY, viewedSchema) ?? [];
export const addViewed = (v: Viewed): void => void writeStored(LAST_VIEWED_KEY, push(readViewed(), v, (x) => x.slug));
export const readRecent = (): Recent[] => readStored(RECENT_SEARCHES_KEY, recentSchema) ?? [];
export const addRecent = (r: Recent) => writeStored(RECENT_SEARCHES_KEY, push(readRecent(), r, recentKey));

const rtf = new Intl.RelativeTimeFormat(DEFAULT_LOCALE, { numeric: "auto" });
/** "today", "yesterday", "3 days ago". */
export const daysAgo = (at: number, now = Date.now()): string => {
  const start = (ms: number) => new Date(ms).setHours(0, 0, 0, 0);
  return rtf.format(Math.round((start(at) - start(now)) / 86_400_000), "day");
};
