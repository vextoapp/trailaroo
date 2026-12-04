/**
 * Explore's filters and sorts. Honest by design: a trail without the data a filter needs never matches it.
 * Thresholds are recorded in SPEC > Models in use.
 */
import * as z from "zod/mini";
import type { Difficulty } from "./difficulty";
import type { FireDistrict } from "./fire-districts";
import { distanceM, type Position } from "./geo";
import { bayesian, type CommunityTagKind } from "./ratings";
import type { TagKind } from "./suitability";
import type { SurfaceKind } from "./surface";
import type { Family } from "./trail";

/** What Explore needs to know about a trail to filter and sort it. */
export type ExploreTrail = {
  slug: string;
  name: string;
  park?: string;
  family: Family;
  difficulty?: Difficulty;
  lengthM: number;
  gainM?: number;
  timeS?: number;
  routeType?: "loop" | "one-way";
  /** OSM tags, plus community tags (wildflowers, wildlife) once enough reviewers added them. */
  tags: (TagKind | CommunityTagKind)[];
  /** From approved reviews; absent until a trail has one. */
  rating?: { avg: number; count: number };
  /** Each surface covering at least half the route (two when they split it evenly); empty when none does or it's unknown. */
  surfaces: Exclude<SurfaceKind, "unknown">[];
  start: Position;
  /** [west, south, east, north]; with `fireDistricts`, what the alert rules match on. */
  bbox: [number, number, number, number];
  fireDistricts?: readonly FireDistrict[];
  firstSeenMs: number;
};

export const FEATURE_CHIPS = ["views", "waterfall", "lake", "river", "beach", "forest", "historic", "cave", "wildflowers", "wildlife"] as const;
export type FeatureChip = (typeof FEATURE_CHIPS)[number];
export const SUIT_CHIPS = ["dogs", "kids", "wheelchair"] as const;
export type SuitChip = (typeof SUIT_CHIPS)[number];
export const SURFACE_CHIPS = ["sealed", "gravel", "dirt"] as const;
export type SurfaceChip = (typeof SURFACE_CHIPS)[number];
const SUIT_TAGS: Record<SuitChip, TagKind[]> = { dogs: ["dogs-allowed", "dogs-leashed"], kids: ["kid-friendly"], wheelchair: ["wheelchair"] };

export const LENGTHS = { short: (m: number) => m < 5000, mid: (m: number) => m >= 5000 && m <= 15000, long: (m: number) => m > 15000 } as const;
// Most trails here climb little (median about 30 m), so the bands split at 100 and 300 m.
export const CLIMBS = { low: (m: number) => m < 100, mid: (m: number) => m >= 100 && m <= 300, high: (m: number) => m > 300 } as const;
export const TIMES = { under1: (s: number) => s < 3600, "1to3": (s: number) => s >= 3600 && s <= 10800, over3: (s: number) => s > 10800 } as const;
export const WITHIN_KM = [10, 25, 50, 100] as const;
/** Minimum average rating; a trail without reviews never matches. */
export const MIN_RATINGS = [3.5, 4, 4.5] as const;
const DIFFICULTIES = ["easy", "moderate", "hard", "veryhard"] as const;
const FAMILIES = ["foot", "bike"] as const;
const ROUTES = ["loop", "one-way"] as const;

export type Filters = {
  fam?: Family;
  diff?: Difficulty;
  len?: keyof typeof LENGTHS;
  climb?: keyof typeof CLIMBS;
  time?: keyof typeof TIMES;
  route?: "loop" | "one-way";
  feat: FeatureChip[];
  suit: SuitChip[];
  surf: SurfaceChip[];
  within?: (typeof WITHIN_KM)[number];
  rating?: (typeof MIN_RATINGS)[number];
  /** "Hide fully closed trails": hides only trails core's alert rules call closed (status "closed"). */
  hideClosed: boolean;
};
export const NO_FILTERS: Filters = { feat: [], suit: [], surf: [], hideClosed: false };

export const SORTS = ["relevant", "closest", "rated", "reviewed", "newest", "shortest", "longest", "flattest", "steepest"] as const;
export type Sort = (typeof SORTS)[number];

/** `closed`: the slugs of closed trails, from up-to-date alerts; undefined while they aren't known, when nothing is hidden for closures. */
export function matches(t: ExploreTrail, f: Filters, from: Position, closed?: ReadonlySet<string>): boolean {
  if (f.fam && t.family !== f.fam) return false;
  if (f.diff && t.difficulty !== f.diff) return false;
  if (f.len && !LENGTHS[f.len](t.lengthM)) return false;
  if (f.climb && (t.gainM === undefined || !CLIMBS[f.climb](t.gainM))) return false;
  if (f.time && (t.timeS === undefined || !TIMES[f.time](t.timeS))) return false;
  if (f.route && t.routeType !== f.route) return false;
  if (!f.feat.every((x) => t.tags.includes(x))) return false;
  if (!f.suit.every((x) => SUIT_TAGS[x].some((tag) => t.tags.includes(tag)))) return false;
  if (f.surf.length && !f.surf.some((x) => t.surfaces.includes(x))) return false;
  if (f.within && distanceM(from, t.start) > f.within * 1000) return false;
  if (f.rating && !(t.rating && t.rating.avg >= f.rating)) return false;
  if (f.hideClosed && closed?.has(t.slug)) return false;
  return true;
}

/** Trails missing the value a sort needs go last. */
const last = (v: number | undefined, dir: 1 | -1) => (v === undefined ? Number.POSITIVE_INFINITY : dir * v);

export function sortTrails<T extends ExploreTrail>(list: readonly T[], sort: Sort, from: Position, scores?: Map<string, number>): T[] {
  const away = new Map(list.map((t) => [t.slug, distanceM(from, t.start)]));
  const closest = (a: ExploreTrail, b: ExploreTrail) => (away.get(a.slug) ?? 0) - (away.get(b.slug) ?? 0);
  const score = (t: ExploreTrail) => bayesian(t.rating?.avg, t.rating?.count ?? 0);
  const rated = (a: ExploreTrail, b: ExploreTrail) => last(score(a), -1) - last(score(b), -1);
  const by: Record<Sort, (a: ExploreTrail, b: ExploreTrail) => number> = {
    // Equal search scores: the better-rated trail first, then the closer one.
    relevant: (a, b) => (scores?.get(b.slug) ?? 0) - (scores?.get(a.slug) ?? 0) || rated(a, b) || closest(a, b),
    closest,
    rated: (a, b) => rated(a, b) || closest(a, b),
    reviewed: (a, b) => (b.rating?.count ?? 0) - (a.rating?.count ?? 0) || closest(a, b),
    newest: (a, b) => b.firstSeenMs - a.firstSeenMs,
    shortest: (a, b) => a.lengthM - b.lengthM,
    longest: (a, b) => b.lengthM - a.lengthM,
    flattest: (a, b) => last(a.gainM, 1) - last(b.gainM, 1),
    steepest: (a, b) => last(a.gainM, -1) - last(b.gainM, -1),
  };
  return [...list].sort(by[sort]);
}

/** One allowed value, or undefined for anything else. */
const one = <const T extends readonly [string, ...string[]]>(allowed: T) => z.catch(z.optional(z.enum(allowed)), undefined);
/** A comma-separated list, keeping only allowed values, each once. */
const list = <T extends string>(allowed: readonly T[]) =>
  z.pipe(
    z.transform((v) => [...new Set(String(v ?? "").split(","))].filter((x) => allowed.includes(x as T))),
    z.array(z.enum(allowed as readonly [T, ...T[]])),
  );
const linkSchema = z.object({
  fam: one(FAMILIES),
  diff: one(DIFFICULTIES),
  len: one(["short", "mid", "long"]),
  climb: one(["low", "mid", "high"]),
  time: one(["under1", "1to3", "over3"]),
  route: one(ROUTES),
  feat: list(FEATURE_CHIPS),
  suit: list(SUIT_CHIPS),
  surf: list(SURFACE_CHIPS),
  within: z.catch(z.optional(z.pipe(z.coerce.number(), z.literal(WITHIN_KM))), undefined),
  rating: z.catch(z.optional(z.pipe(z.coerce.number(), z.literal(MIN_RATINGS))), undefined),
  sort: one(SORTS),
  open: z.pipe(z.transform((v) => v === "1"), z.boolean()),
});

/** Filters and sort from a shareable Explore link. Unknown values are ignored, never an error. */
export function parseFilters(p: URLSearchParams): { filters: Filters; sort?: Sort } {
  const raw = Object.fromEntries(Object.keys(linkSchema.shape).map((k) => [k, p.get(k) ?? undefined]));
  const { sort, open, ...rest } = z.parse(linkSchema, raw);
  const filters: Filters = { ...rest, hideClosed: open };
  for (const k of Object.keys(filters) as (keyof Filters)[]) if (filters[k] === undefined) delete filters[k];
  return { filters, sort };
}

export function filterParams(f: Filters, sort: Sort): URLSearchParams {
  const p = new URLSearchParams();
  for (const k of ["len", "climb", "fam", "diff", "time", "route"] as const) {
    const v = f[k];
    if (v) p.set(k, v);
  }
  for (const k of ["feat", "suit", "surf"] as const) if (f[k].length) p.set(k, f[k].join(","));
  if (f.within) p.set("within", String(f.within));
  if (f.rating) p.set("rating", String(f.rating));
  if (f.hideClosed) p.set("open", "1");
  if (sort !== "closest") p.set("sort", sort);
  return p;
}

/** The feature, suitability and surface chips at least one trail would match; the rest are hidden. */
export function chipsWithData(trails: readonly ExploreTrail[]): { feat: FeatureChip[]; suit: SuitChip[]; surf: SurfaceChip[]; rated: boolean } {
  const tags = new Set(trails.flatMap((t) => t.tags));
  const surfaces = new Set(trails.flatMap((t) => t.surfaces));
  return {
    feat: FEATURE_CHIPS.filter((c) => tags.has(c)),
    suit: SUIT_CHIPS.filter((c) => SUIT_TAGS[c].some((tag) => tags.has(tag))),
    surf: SURFACE_CHIPS.filter((c) => surfaces.has(c)),
    /** Whether any trail has a rating yet: the rating filter and rating sorts hide until one does. */
    rated: trails.some((t) => t.rating),
  };
}

/** How many choices are made in the filters sheet (time, route, features, suitability, surface, closures, distance). */
export const activeCount = (f: Filters): number =>
  (f.time ? 1 : 0) + (f.route ? 1 : 0) + f.feat.length + f.suit.length + f.surf.length + (f.hideClosed ? 1 : 0) + (f.within ? 1 : 0) + (f.rating ? 1 : 0);
