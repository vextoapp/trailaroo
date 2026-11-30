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

/** A feed whose last good fetch is older than this is stale. */
export const STALE_AFTER_S = 3600;
/** A listed track with the trail's name counts as the trail's own when its point is within this of the trail's bounding box. */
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
export function normaliseName(s: string): string {
  return s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[-\u2010-\u2015/]/g, " ")
    .replace(/[^\p{L}\p{N}\s]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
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
export function todayIn(now: Date, tz = "Australia/Sydney"): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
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
export type TrailSafety = {
  tracked: "nsw" | "act" | "none";
  fire?: (Fire & { tomorrow?: Fire; source: "rfs" | "esa"; issuedAt?: string }) | "missing";
  status: "closed" | "part-closed" | "alert" | "clear" | "unknown" | "not-covered" | "act-untracked" | "untracked";
  alerts: { alert: ParkAlert; match: "park" | "track"; upcoming: boolean }[];
  stale: FeedId[];
  lastGoodAt?: string;
};

const rank = (r: FireRating) => FIRE_RATINGS.indexOf(r);
const KIND_ORDER: Record<ParkAlertKind, number> = { closure: 0, bushfire: 1, safety: 2, notice: 3, "fire-ban": 4 };

/** Metres from a point to a bounding box: 0 inside, else to the nearest point of its edge. */
function distanceToBboxM([lon, lat]: Position, [w, s, e, n]: SafetyTrail["bbox"]): number {
  const nearest: Position = [Math.min(Math.max(lon, w), e), Math.min(Math.max(lat, s), n)];
  return nearest[0] === lon && nearest[1] === lat ? 0 : distanceM([lon, lat], nearest);
}

/** The ACT entry comes only from the ESA, every NSW district only from the RFS (the RFS feed carries its own ACT copy, which we ignore). */
function worstDay(file: AlertsFile, districts: readonly FireDistrict[], date: string): (Fire & { source: "rfs" | "esa" }) | undefined {
  let worst: (Fire & { source: "rfs" | "esa" }) | undefined;
  let ban = false;
  for (const d of file.fire) {
    if (!districts.includes(d.district) || d.source !== (d.district === "ACT" ? "esa" : "rfs")) continue;
    const day = d.days.find((x) => x.date === date);
    if (!day) continue;
    ban ||= day.totalFireBan;
    if (!worst || rank(day.rating) > rank(worst.rating)) worst = { rating: day.rating, totalFireBan: false, source: d.source };
  }
  return worst && { ...worst, totalFireBan: ban };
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
      const issuedAt = file.feeds[w.source].issuedAt;
      fire = {
        rating: w.rating,
        totalFireBan: w.totalFireBan,
        ...(tm && { tomorrow: { rating: tm.rating, totalFireBan: tm.totalFireBan } }),
        source: w.source,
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
  for (const alert of file.parkAlerts) {
    const current = isCurrent(alert, now);
    const upcoming = !current && nextWindow(alert, now) !== undefined;
    if (!current && !upcoming) continue;
    const park = trailPark === undefined ? undefined : alert.parks.find((p) => normaliseName(p.name) === trailPark);
    const tracks = alert.tracks.filter(
      (t) => normaliseName(t.name) === trailName && (park !== undefined || distanceToBboxM(t.at, trail.bbox) <= TRACK_NEAR_M),
    );
    if (!park && !tracks.length) continue;
    alerts.push({ alert, match: tracks.length ? "track" : "park", upcoming });
    if (current && alert.kind === "closure") {
      if (park?.whole || tracks.some((t) => t.whole)) closed = true;
      else if (tracks.length) partClosed = true;
    }
  }
  alerts.sort((a, b) => Number(a.upcoming) - Number(b.upcoming) || KIND_ORDER[a.alert.kind] - KIND_ORDER[b.alert.kind]);

  const status: TrailSafety["status"] = closed
    ? "closed"
    : partClosed
      ? "part-closed"
      : alerts.length
        ? "alert"
        : trailPark === undefined
          ? "not-covered"
          : stale.includes("npws")
            ? "unknown"
            : "clear";
  return { ...base, status, alerts };
}

/** For the Explore filter and map pins. */
export const isClosed = (file: AlertsFile, trail: SafetyTrail, now: Date): boolean => trailSafety(file, trail, now).status === "closed";
