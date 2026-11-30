import { DEFAULT_LOCALE } from "./config";
import { formatDuration } from "./format";
import { tt } from "./trail-i18n";
import type { Day, Forecast, Hour } from "./weather";

/**
 * The weather panel's view of a forecast and the conditions computed from it (thresholds in the plan and
 * SPEC > Models in use). Uses the trail-page catalogue, so import it only from server code and lazy chunks.
 */

const H = 3600;
/** Past this, hints are hidden and the panel says the forecast is old. */
const OLD_AFTER_S = 6 * H;
const WET_MM = 10;
const HOT_C = 32;
const GUST_EXPOSED_KMH = 50;
const GUST_ANY_KMH = 70;
/** Days checked for hints: today and the next 2. */
const HINT_DAYS = 3;

const formats = new Map<string, Intl.DateTimeFormat>();
function fmt(timeZone: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${timeZone}|${JSON.stringify(options)}`;
  const cached = formats.get(key);
  if (cached) return cached;
  const f = new Intl.DateTimeFormat(DEFAULT_LOCALE, { timeZone, ...options });
  formats.set(key, f);
  return f;
}

/** Local date (YYYY-MM-DD) and hour (0–23) of an instant in a time zone. */
function local(t: number, timeZone: string): { date: string; hour: number } {
  const parts = fmt(timeZone, { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(t * 1000);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return { date: `${part("year")}-${part("month")}-${part("day")}`, hour: Number(part("hour")) };
}

/** "4:50 pm" in the trail's time zone. */
export const formatTime = (epochS: number, timezone: string): string => fmt(timezone, { hour: "numeric", minute: "2-digit" }).format(epochS * 1000);

/** "3 pm" in the trail's time zone, for whole hours. */
export const formatHour = (epochS: number, timezone: string): string => fmt(timezone, { hour: "numeric" }).format(epochS * 1000);

/** "Thursday" (or "Thu" when short) for a YYYY-MM-DD date. */
export const weekday = (date: string, short = false): string => fmt("UTC", { weekday: short ? "short" : "long" }).format(new Date(`${date}T00:00:00Z`));

/** When a forecast was fetched: "10:00 am" today, "6:00 am yesterday", else "6:00 am on Fri 27 Nov". */
export function formatFetched(fetchedAt: number, now: number, timezone: string): string {
  const time = formatTime(fetchedAt, timezone);
  const { date } = local(fetchedAt, timezone);
  if (date === local(now, timezone).date) return time;
  if (date === local(now - 24 * H, timezone).date) return tt("weather.whenYesterday", { time });
  return tt("weather.whenDate", { time, date: fmt(timezone, { weekday: "short", day: "numeric", month: "short" }).format(fetchedAt * 1000) });
}

/** "5 minutes ago", "2 hours ago", "3 days ago". */
export function formatAgo(seconds: number): string {
  const rtf = new Intl.RelativeTimeFormat(DEFAULT_LOCALE);
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) return rtf.format(-minutes, "minute");
  const hours = Math.round(minutes / 60);
  return hours < 48 ? rtf.format(-hours, "hour") : rtf.format(-Math.round(hours / 24), "day");
}

const DIRECTIONS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"] as const;
/** Compass point the wind blows from, e.g. "NW" for 315°. */
export const windFrom = (degrees: number): string => tt(`weather.dir.${DIRECTIONS[Math.round((((degrees % 360) + 360) % 360) / 45) % 8] ?? "N"}`);

/** "UV 11, extreme" (WHO UV index bands). */
export function uvText(uv: number): string {
  const n = Math.round(uv);
  const band = n <= 2 ? "low" : n <= 5 ? "moderate" : n <= 7 ? "high" : n <= 10 ? "very-high" : "extreme";
  return tt("weather.uv", { uv: n, band: tt(`weather.uv.${band}`) });
}

/** "24°C" (whole degrees). */
export const formatTemp = (c: number): string => new Intl.NumberFormat(DEFAULT_LOCALE, { style: "unit", unit: "celsius", maximumFractionDigits: 0 }).format(Math.round(c));
/** 0-100 as a percentage, "35%". */
export const formatPercent = (pct: number): string => new Intl.NumberFormat(DEFAULT_LOCALE, { style: "percent", maximumFractionDigits: 0 }).format(pct / 100);
/** "12.5" with at most one decimal. */
export const formatMm = (mm: number): string => new Intl.NumberFormat(DEFAULT_LOCALE, { maximumFractionDigits: 1 }).format(mm);

/**
 * A forecast as of `now`: a cached copy may be hours old, so days before today and hours before the current hour
 * (in the forecast's own time zone) are dropped. `old` when it was fetched more than 6 hours before `now`.
 */
export function forecastView(f: Forecast, now: number): { days: Day[]; today: Day | undefined; hours: Hour[]; ageS: number; old: boolean } {
  const date = local(now, f.timezone).date;
  const ageS = now - f.fetchedAt;
  const days = f.days.filter((d) => d.date >= date);
  // `today` is only the row for today's own date; a forecast without it has no facts for today.
  return { days, today: days.find((d) => d.date === date), hours: f.hours.filter((h) => h.t > now - H), ageS, old: ageS > OLD_AFTER_S };
}

/** The date `n` calendar days after a YYYY-MM-DD date. */
const addDays = (date: string, n: number): string => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export type Hint = { kind: "wet" | "heat" | "wind" | "daylight"; text: string; because: string };

/**
 * Conditions worked out from the forecast, for today and the next 2 days, naming the earliest day: wet underfoot,
 * heat, wind (lower threshold on an exposed trail) and, today until sunset, daylight for the usual time (a one-way
 * route's estimate is one way, so twice that, there and back). None from an old forecast.
 */
export function hints(f: Forecast, trail: { exposed: boolean; timeS?: number; routeType?: "loop" | "one-way" }, now: number): Hint[] {
  const view = forecastView(f, now);
  if (view.old) return [];
  const tz = f.timezone;
  const today = local(now, tz).date;
  const dates = Array.from({ length: HINT_DAYS }, (_, i) => addDays(today, i)); // calendar dates, whatever rows the forecast has
  const hours = view.hours.map((h) => ({ ...h, ...local(h.t, tz) })).filter((h) => dates.includes(h.date));
  const dayName = (date: string) =>
    date === today ? tt("conditions.when.today") : date === dates[1] ? tt("conditions.when.tomorrow") : tt("conditions.when.on", { day: weekday(date) });
  /** The hour with the highest `value` on the earliest day where `hit` holds for some hour. */
  const firstDayPeak = (pool: typeof hours, hit: (h: Hour) => boolean, value: (h: Hour) => number) => {
    const date = pool.find(hit)?.date;
    return date === undefined ? undefined : pool.filter((h) => h.date === date).reduce((a, b) => (value(b) > value(a) ? b : a));
  };
  const out: Hint[] = [];

  if (f.rain72hMm !== null && f.rain72hMm >= WET_MM) {
    out.push({ kind: "wet", text: tt("conditions.wet"), because: tt("conditions.wetBecause", { mm: formatMm(f.rain72hMm) }) });
  }

  const daytime = hours.filter((h) => h.hour >= 9 && h.hour <= 18);
  const hot = firstDayPeak(daytime, (h) => h.tempC >= HOT_C, (h) => h.tempC);
  if (hot) {
    const when = hot.date === today ? tt(hot.hour >= 12 ? "conditions.when.afternoon" : "conditions.when.morning") : dayName(hot.date);
    out.push({ kind: "heat", text: tt("conditions.heat", { when }), because: tt("conditions.heatBecause", { temp: Math.round(hot.tempC), time: formatHour(hot.t, tz) }) });
  }

  const gustLimit = trail.exposed ? GUST_EXPOSED_KMH : GUST_ANY_KMH;
  const windy = firstDayPeak(hours, (h) => h.gustKmh >= gustLimit, (h) => h.gustKmh);
  if (windy) {
    const gust = Math.round(windy.gustKmh);
    out.push({
      kind: "wind",
      text: tt(trail.exposed ? "conditions.windExposed" : "conditions.wind", { when: dayName(windy.date) }),
      because: tt(windy.gustKmh >= GUST_ANY_KMH ? "conditions.windBecause" : "conditions.windBecauseExposed", { gust }),
    });
  }

  const todayDay = view.today;
  // Nothing about daylight once today's sun has set.
  if (trail.timeS && todayDay && now < todayDay.sunset) {
    const sunset = formatTime(todayDay.sunset, tz);
    const thereAndBack = trail.routeType === "one-way";
    const usualS = thereAndBack ? 2 * trail.timeS : trail.timeS;
    // Rounded down to 5 minutes, so "start by" never leaves less time than the estimate.
    const startBy = Math.floor((todayDay.sunset - usualS) / 300) * 300;
    const start = formatTime(startBy, tz);
    out.push({
      kind: "daylight",
      text:
        now > startBy
          ? tt("conditions.daylightLate", { sunset })
          : tt(thereAndBack ? "conditions.daylightBack" : "conditions.daylight", { start, sunset }),
      because: tt(thereAndBack ? "conditions.daylightBecauseBack" : "conditions.daylightBecause", { time: formatDuration(usualS) }),
    });
  }
  return out;
}
