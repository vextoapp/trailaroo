import * as z from "zod/mini";
import { FIRE_DISTRICTS, type FireDistrict } from "./fire-districts";
import { distanceM, type Position } from "./geo";

/**
 * Official alerts and how they apply to a trail. The conditions worker writes `conditions/alerts.json` (shape below);
 * the trail page and Explore read it. Every rule that decides what a hiker is told ("closed", "clear", "unknown")
 * lives here and nowhere else (SPEC > Rules for alerts). Client-safe: zod/mini only, never full Zod.
 */

export const FIRE_RATINGS = ["none", "moderate", "high", "extreme", "catastrophic"] as const;
export type FireRating = (typeof FIRE_RATINGS)[number];
export type FeedId = "rfs" | "esa" | "npws";
export const PARK_ALERT_KINDS = ["closure", "bushfire", "safety", "notice", "fire-ban"] as const;
export type ParkAlertKind = (typeof PARK_ALERT_KINDS)[number];

/** ACT and NSW are both on Sydney time; fire data is dated there and alert times are shown there. */
export const SYDNEY_TZ = "Australia/Sydney";
/** A feed whose last good fetch is older than this is stale. */
export const STALE_AFTER_S = 3600;
/**
 * A listed track with the trail's name counts as the trail's own when its point is within this of the trail's bounding
 * box. A listed track with another name this close makes the alert a park alert for the trail (never "Closed").
 */
export const TRACK_NEAR_M = 5000;

const real = (s: string) => !Number.isNaN(Date.parse(s));
const isoTime = z.string().check(z.regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/), z.refine(real));
const isoDate = z.string().check(z.regex(/^\d{4}-\d{2}-\d{2}$/), z.refine((s) => real(`${s}T00:00:00Z`)));
const feedSchema = z.object({
  ok: z.boolean(),
  checkedAt: isoTime,
  lastGoodAt: z.optional(isoTime),
  issuedAt: z.optional(isoTime),
  error: z.optional(z.string()),
});
const windowSchema = z.object({ from: isoTime, to: z.optional(isoTime) });

export const alertsFileSchema = z.object({
  version: z.literal(1),
  generatedAt: isoTime,
  feeds: z.object({ rfs: feedSchema, esa: feedSchema, npws: feedSchema }),
  fire: z.array(
    z.object({
      district: z.enum(FIRE_DISTRICTS),
      source: z.enum(["rfs", "esa"]),
      days: z.array(z.object({ date: isoDate, rating: z.enum(FIRE_RATINGS), totalFireBan: z.boolean() })),
    }),
  ),
  parkAlerts: z.array(
    z.object({
      id: z.string(),
      kind: z.enum(PARK_ALERT_KINDS),
      title: z.string(),
      link: z.string(),
      emergency: z.boolean(),
      updatedAt: isoTime,
      windows: z.array(windowSchema),
      parks: z.array(z.object({ name: z.string(), whole: z.boolean() })),
      tracks: z.array(z.object({ name: z.string(), whole: z.boolean(), at: z.tuple([z.number(), z.number()]) })),
    }),
  ),
});
export type AlertsFile = z.infer<typeof alertsFileSchema>;
export type ParkAlert = AlertsFile["parkAlerts"][number];
type Window = { from: string; to?: string };

/** Lower case, accents and punctuation removed, "&" as "and", whitespace collapsed. Nothing else: no guessing at "walk" or "track". */
const normalised = new Map<string, string>();
export function normaliseName(s: string): string {
  const hit = normalised.get(s);
  if (hit !== undefined) return hit;
  const out = s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[-\u2010-\u2015/]/g, " ")
    .replace(/[^\p{L}\p{N}\s]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  normalised.set(s, out);
  return out;
}

/** Inside any window; a window with no end is open-ended. */
export function isCurrent(a: ParkAlert, now: Date): boolean {
  const t = now.getTime();
  return a.windows.some((w) => Date.parse(w.from) <= t && (w.to === undefined || t < Date.parse(w.to)));
}

/** The earliest window that starts after `now`. */
export function nextWindow(a: ParkAlert, now: Date): Window | undefined {
  const t = now.getTime();
  return a.windows
    .filter((w) => Date.parse(w.from) > t)
    .sort((x, y) => Date.parse(x.from) - Date.parse(y.from))[0];
}

/** The calendar date (YYYY-MM-DD) in a time zone; fire data is dated in Sydney. */
const dayFormats = new Map<string, Intl.DateTimeFormat>();
export function todayIn(now: Date, tz = SYDNEY_TZ): string {
  let format = dayFormats.get(tz);
  if (!format) {
    format = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
    dayFormats.set(tz, format);
  }
  const parts = format.formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

const nextDay = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/** A feed whose last good fetch is missing, unreadable or over STALE_AFTER_S old (fails closed). */
export function isStale(file: AlertsFile, id: FeedId, now: Date): boolean {
  const good = file.feeds[id].lastGoodAt;
  return good === undefined || !(now.getTime() - Date.parse(good) <= STALE_AFTER_S * 1000);
}

/** What the alert rules need to know about a trail. `Trail` and `ExploreTrail` both fit. */
export type SafetyTrail = {
  name: string;
  park?: string;
  bbox: [number, number, number, number];
  fireDistricts?: readonly FireDistrict[];
};

type Fire = { rating: FireRating; totalFireBan: boolean };
type FireSource = "rfs" | "esa";
export type TrailSafety = {
  tracked: "nsw" | "act" | "none";
  /**
   * `sources`: every feed the line comes from (a border trail reads both the RFS and the ESA). `issuedAt`: the oldest of
   * their issue times, absent when any of them has none.
   */
  /** `banSources`: the feeds that reported today's ban (on a border trail, possibly only one of `sources`). */
  fire?: (Fire & { tomorrow?: Fire & { banSources: FireSource[] }; sources: FireSource[]; banSources: FireSource[]; issuedAt?: string }) | "missing";
  status: "closed" | "part-closed" | "alert" | "clear" | "unknown" | "not-covered" | "act-untracked" | "untracked";
  /** `closes` marks the alert that makes the status "closed" ("whole") or "part-closed" ("part"). */
  alerts: { alert: ParkAlert; match: "park" | "track"; upcoming: boolean; closes?: "whole" | "part" }[];
  stale: FeedId[];
  lastGoodAt?: string;
};

const rank = (r: FireRating) => FIRE_RATINGS.indexOf(r);
/**
 * Display order: current closures and bushfires, then upcoming ones, then current safety warnings, notices and park
 * fire bans, then upcoming ones of those. So a closure never folds into "N more" behind a notice or a fire ban.
 */
const KIND_ORDER: Record<ParkAlertKind, number> = { closure: 0, bushfire: 1, safety: 2, notice: 3, "fire-ban": 4 };
const URGENT: ReadonlySet<ParkAlertKind> = new Set(["closure", "bushfire"]);
const order = ({ alert, upcoming, closes }: TrailSafety["alerts"][number]) =>
  (URGENT.has(alert.kind) ? 0 : 20) + (upcoming ? 10 : 0) + KIND_ORDER[alert.kind] * 2 + (closes ? 0 : 1);

/** Metres from a point to a bounding box: 0 inside, else to the nearest point of its edge. */
function distanceToBboxM([lon, lat]: Position, [w, s, e, n]: SafetyTrail["bbox"]): number {
  const nearest: Position = [Math.min(Math.max(lon, w), e), Math.min(Math.max(lat, s), n)];
  return nearest[0] === lon && nearest[1] === lat ? 0 : distanceM([lon, lat], nearest);
}

/**
 * Whether a point is within TRACK_NEAR_M of a bounding box. Explore asks this for every trail against every alert's
 * tracks, so a cheap test in degrees first rules out points that are clearly further (a degree of latitude is over
 * 110 km, and of longitude at least cos(latitude) of that); only the rest get the exact distance. Same answer as
 * `distanceToBboxM(at, bbox) <= TRACK_NEAR_M`.
 */
function nearBbox(at: Position, bbox: SafetyTrail["bbox"]): boolean {
  const [w, s, e, n] = bbox;
  const dLat = TRACK_NEAR_M / 110_000;
  const dLon = dLat / Math.max(0.01, Math.cos((Math.max(Math.abs(s), Math.abs(n)) + dLat) * (Math.PI / 180)));
  if (at[1] < s - dLat || at[1] > n + dLat || at[0] < w - dLon || at[0] > e + dLon) return false;
  return distanceToBboxM(at, bbox) <= TRACK_NEAR_M;
}

/** The alerts that are current or coming up at a moment, worked out once per file and moment (Explore asks for every trail). */
type Live = { alert: ParkAlert; current: boolean; upcoming: boolean }[];
const liveCache = new WeakMap<AlertsFile, { t: number; live: Live }>();
function liveAlerts(file: AlertsFile, now: Date): Live {
  const t = now.getTime();
  const hit = liveCache.get(file);
  if (hit?.t === t) return hit.live;
  const live: Live = [];
  for (const alert of file.parkAlerts) {
    const current = isCurrent(alert, now);
    const upcoming = !current && nextWindow(alert, now) !== undefined;
    if (current || upcoming) live.push({ alert, current, upcoming });
  }
  liveCache.set(file, { t, live });
  return live;
}

/**
 * The worst rating and any ban across the trail's districts on a date. The ACT entry comes only from the ESA, every NSW
 * district only from the RFS (the RFS feed carries its own ACT copy, which we ignore). Undefined when any one district
 * lacks the date: reporting the other district's rating alone could understate the danger.
 */
function worstDay(file: AlertsFile, districts: readonly FireDistrict[], date: string): (Fire & { sources: FireSource[]; banSources: FireSource[] }) | undefined {
  let worst: FireRating | undefined;
  const sources = new Set<FireSource>();
  const banSources = new Set<FireSource>();
  for (const district of districts) {
    const source: FireSource = district === "ACT" ? "esa" : "rfs";
    const day = file.fire.find((d) => d.district === district && d.source === source)?.days.find((x) => x.date === date);
    if (!day) return undefined;
    // Every district read decides the line (its rating could have been the worst, its ban counts), so its feed is named.
    sources.add(source);
    if (day.totalFireBan) banSources.add(source);
    if (worst === undefined || rank(day.rating) > rank(worst)) worst = day.rating;
  }
  const both = ["rfs", "esa"] as const;
  return worst && { rating: worst, totalFireBan: banSources.size > 0, sources: both.filter((x) => sources.has(x)), banSources: both.filter((x) => banSources.has(x)) };
}

/** Everything a trail page or card says about official alerts and fire danger, from the file's last good data. */
export function trailSafety(file: AlertsFile, trail: SafetyTrail, now: Date): TrailSafety {
  const districts = trail.fireDistricts ?? [];
  const hasAct = districts.includes("ACT");
  const hasNsw = districts.some((d) => d !== "ACT");
  // A border trail (ACT plus an NSW district) is "nsw": NPWS alerts still apply to its NSW side.
  const tracked: TrailSafety["tracked"] = hasNsw ? "nsw" : hasAct ? "act" : "none";

  const depends: FeedId[] = [...(hasNsw ? (["rfs", "npws"] as const) : []), ...(hasAct ? (["esa"] as const) : [])];
  const stale = depends.filter((id) => isStale(file, id, now));
  const goods = depends.map((id) => file.feeds[id].lastGoodAt);
  const lastGoodAt = goods.length && goods.every((g) => g !== undefined) ? (goods as string[]).sort((a, b) => Date.parse(a) - Date.parse(b))[0] : undefined;

  let fire: TrailSafety["fire"];
  if (tracked !== "none") {
    const today = todayIn(now);
    const w = worstDay(file, districts, today);
    if (!w) fire = "missing";
    else {
      const tm = worstDay(file, districts, nextDay(today));
      const issued = w.sources.map((id) => file.feeds[id].issuedAt);
      const issuedAt = issued.every((t) => t !== undefined) ? (issued as string[]).sort((a, b) => Date.parse(a) - Date.parse(b))[0] : undefined;
      fire = {
        rating: w.rating,
        totalFireBan: w.totalFireBan,
        ...(tm && { tomorrow: { rating: tm.rating, totalFireBan: tm.totalFireBan, banSources: tm.banSources } }),
        sources: w.sources,
        banSources: w.banSources,
        ...(issuedAt && { issuedAt }),
      };
    }
  }

  const base = { tracked, ...(fire !== undefined && { fire }), stale, ...(lastGoodAt && { lastGoodAt }) };
  if (tracked === "none") return { ...base, status: "untracked", alerts: [] };
  if (tracked === "act") return { ...base, status: "act-untracked", alerts: [] };

  const trailName = normaliseName(trail.name);
  const trailPark = trail.park ? normaliseName(trail.park) : undefined;
  const alerts: TrailSafety["alerts"] = [];
  let closed = false;
  let partClosed = false;
  for (const { alert, current, upcoming } of liveAlerts(file, now)) {
    const park = trailPark === undefined ? undefined : alert.parks.find((p) => normaliseName(p.name) === trailPark);
    const near = (t: ParkAlert["tracks"][number]) => nearBbox(t.at, trail.bbox);
    const tracks = alert.tracks.filter((t) => normaliseName(t.name) === trailName && (park !== undefined || near(t)));
    // NPWS often names only a walking track. Another track this close is in the same bush: a park alert, never "Closed".
    if (!park && !tracks.length && !alert.tracks.some(near)) continue;
    let closes: "whole" | "part" | undefined;
    if (current && alert.kind === "closure") {
      if (park?.whole || tracks.some((t) => t.whole)) closes = "whole";
      else if (tracks.length) closes = "part";
    }
    closed ||= closes === "whole";
    partClosed ||= closes === "part";
    alerts.push({ alert, match: tracks.length ? "track" : "park", upcoming, ...(closes && { closes }) });
  }
  // Only the alerts that cause the status shown keep their `closes` mark.
  for (const a of alerts) if (closed && a.closes === "part") delete a.closes;
  alerts.sort((a, b) => order(a) - order(b));

  const status: TrailSafety["status"] = closed
    ? "closed"
    : partClosed
      ? "part-closed"
      : alerts.length
        ? "alert"
        : // Nothing applies only if NPWS is up to date: a park-less trail can still have alerts on tracks near it.
          stale.includes("npws")
          ? "unknown"
          : trailPark === undefined
            ? "not-covered"
            : "clear";
  return { ...base, status, alerts };
}

/** For the Explore filter and map pins. */
export const isClosed = (file: AlertsFile, trail: SafetyTrail, now: Date): boolean => trailSafety(file, trail, now).status === "closed";
