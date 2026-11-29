import { DEFAULT_LOCALE, LAST_VIEWED_KEY, RECENT_SEARCHES_KEY } from "@trailaroo/core";
import { placeSchema } from "@trailaroo/core/places";
import { z } from "zod";
import { readStored, writeStored } from "./device-store";

/** Recent searches and last-viewed trails: 5 each, newest first, kept on this device only. */
const MAX = 5;

const viewedSchema = z.array(z.object({ slug: z.string().min(1), name: z.string().min(1), park: z.string().optional(), at: z.number() }));
export type Viewed = z.infer<typeof viewedSchema>[number];

const recentSchema = z.array(
  z.discriminatedUnion("kind", [z.object({ kind: z.literal("q"), q: z.string().min(1) }), z.object({ kind: z.literal("place"), place: placeSchema })]),
);
export type Recent = z.infer<typeof recentSchema>[number];

const push = <T>(list: T[], item: T, key: (x: T) => string): T[] => [item, ...list.filter((x) => key(x) !== key(item))].slice(0, MAX);
const recentKey = (r: Recent) => (r.kind === "q" ? `q:${r.q.toLowerCase()}` : `p:${r.place[0]}|${r.place[1]}|${r.place[2]}`);

export const readViewed = (): Viewed[] => readStored(LAST_VIEWED_KEY, viewedSchema) ?? [];
export const addViewed = (v: Viewed) => writeStored(LAST_VIEWED_KEY, push(readViewed(), v, (x) => x.slug));
export const readRecent = (): Recent[] => readStored(RECENT_SEARCHES_KEY, recentSchema) ?? [];
export const addRecent = (r: Recent) => writeStored(RECENT_SEARCHES_KEY, push(readRecent(), r, recentKey));

const rtf = new Intl.RelativeTimeFormat(DEFAULT_LOCALE, { numeric: "auto" });
/** "today", "yesterday", "3 days ago". */
export const daysAgo = (at: number, now = Date.now()): string => {
  const start = (ms: number) => new Date(ms).setHours(0, 0, 0, 0);
  return rtf.format(Math.round((start(at) - start(now)) / 86_400_000), "day");
};
