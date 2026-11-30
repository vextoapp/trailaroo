import { DEFAULT_LOCALE, LAST_VIEWED_KEY, RECENT_SEARCHES_KEY } from "@trailaroo/core/client";
import type { Place, PlaceKind } from "@trailaroo/core/places";
import { readStored, writeStored } from "./device-store";

/** Recent searches and last-viewed trails: 5 each, newest first, kept on this device only. */
const MAX = 5;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const isText = (v: unknown): v is string => typeof v === "string" && v !== "";
const isNum = (v: unknown, min: number, max: number): v is number => typeof v === "number" && v >= min && v <= max;

export type Viewed = { slug: string; name: string; park?: string; at: number };
const isViewed = (v: unknown): v is Viewed[] =>
  Array.isArray(v) && v.every((x) => isRecord(x) && isText(x.slug) && isText(x.name) && (x.park === undefined || typeof x.park === "string") && typeof x.at === "number");

const PLACE_KINDS: readonly PlaceKind[] = ["place", "park", "peak", "lake", "waterfall", "lookout"];
const isPlace = (v: unknown): v is Place =>
  Array.isArray(v) &&
  (v.length === 4 || (v.length === 5 && Array.isArray(v[4]) && v[4].length === 4 && v[4].every((n, i) => isNum(n, i % 2 ? -90 : -180, i % 2 ? 90 : 180)))) &&
  isText(v[0]) &&
  PLACE_KINDS.includes(v[1] as PlaceKind) &&
  isNum(v[2], -180, 180) &&
  isNum(v[3], -90, 90);

export type Recent = { kind: "q"; q: string } | { kind: "place"; place: Place };
const isRecent = (v: unknown): v is Recent[] =>
  Array.isArray(v) && v.every((x) => isRecord(x) && ((x.kind === "q" && isText(x.q)) || (x.kind === "place" && isPlace(x.place))));

const push = <T>(list: T[], item: T, key: (x: T) => string): T[] => [item, ...list.filter((x) => key(x) !== key(item))].slice(0, MAX);
const recentKey = (r: Recent) => (r.kind === "q" ? `q:${r.q.toLowerCase()}` : `p:${r.place[0]}|${r.place[1]}|${r.place[2]}`);

export const readViewed = (): Viewed[] => readStored(LAST_VIEWED_KEY, isViewed) ?? [];
export const addViewed = (v: Viewed) => writeStored(LAST_VIEWED_KEY, push(readViewed(), v, (x) => x.slug));
export const readRecent = (): Recent[] => readStored(RECENT_SEARCHES_KEY, isRecent) ?? [];
export const addRecent = (r: Recent) => writeStored(RECENT_SEARCHES_KEY, push(readRecent(), r, recentKey));

const rtf = new Intl.RelativeTimeFormat(DEFAULT_LOCALE, { numeric: "auto" });
/** "today", "yesterday", "3 days ago". */
export const daysAgo = (at: number, now = Date.now()): string => {
  const start = (ms: number) => new Date(ms).setHours(0, 0, 0, 0);
  return rtf.format(Math.round((start(at) - start(now)) / 86_400_000), "day");
};
