import { z } from "zod";
import type { Position } from "./geo";

/**
 * Weather from Open-Meteo (open-meteo.com, CC BY 4.0), fetched by our server for a 0.1° cell around the trail
 * start, never for the visitor. Server-only: client code may `import type` from here, or load `forecastSchema`
 * in a lazy chunk, because this module pulls in full Zod.
 */

const CELL_ID = /^(-?\d{1,4})_(-?\d{1,4})$/;

/** The 0.1° cell a point is in, as "<floor(lat × 10)>_<floor(lon × 10)>", e.g. "-353_1491". */
export const cellOf = ([lon, lat]: Position): string => `${Math.floor(lat * 10)}_${Math.floor(lon * 10)}`;

/** Centre of a cell, or undefined for anything that is not a cell id. */
export function cellCentre(id: string): Position | undefined {
  const m = CELL_ID.exec(id);
  if (!m) return undefined;
  return [(Number(m[2]) + 0.5) / 10, (Number(m[1]) + 0.5) / 10];
}

const HOURLY = ["temperature_2m", "precipitation", "precipitation_probability", "weather_code", "wind_speed_10m", "wind_gusts_10m", "wind_direction_10m"] as const;
const DAILY = [
  "weather_code",
  "temperature_2m_max",
  "temperature_2m_min",
  "precipitation_sum",
  "precipitation_probability_max",
  "wind_speed_10m_max",
  "wind_gusts_10m_max",
  "wind_direction_10m_dominant",
  "uv_index_max",
  "sunrise",
  "sunset",
] as const;

/** Open-Meteo forecast URL for a cell centre: 3 past days (for recent rain) and 7 ahead, times in epoch seconds. */
export function openMeteoUrl(base: string, [lon, lat]: Position): string {
  const url = new URL("/v1/forecast", base);
  url.search = new URLSearchParams({
    latitude: lat.toFixed(2),
    longitude: lon.toFixed(2),
    timezone: "auto",
    timeformat: "unixtime",
    past_days: "3",
    forecast_days: "7",
    hourly: HOURLY.join(","),
    daily: DAILY.join(","),
  }).toString();
  return url.toString();
}

const SKIES = ["clear", "partly", "cloudy", "fog", "drizzle", "rain", "storm", "snow"] as const;
export type Sky = (typeof SKIES)[number];

/** Sky for a WMO weather code (open-meteo.com/en/docs, "WMO Weather interpretation codes"). */
export function skyOf(code: number): Sky {
  if (code === 0) return "clear";
  if (code <= 2) return "partly";
  if (code === 3) return "cloudy";
  if (code === 45 || code === 48) return "fog";
  if (code >= 51 && code <= 57) return "drizzle";
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return "rain";
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return "snow";
  if (code >= 95 && code <= 99) return "storm";
  return "cloudy";
}

const sky = z.enum(SKIES);
const daySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  sky,
  maxC: z.number(),
  minC: z.number(),
  rainChance: z.number(),
  rainMm: z.number(),
  windKmh: z.number(),
  gustKmh: z.number(),
  windDir: z.number(),
  uv: z.number(),
  sunrise: z.number(),
  sunset: z.number(),
});
const hourSchema = z.object({
  t: z.number(),
  sky,
  tempC: z.number(),
  rainChance: z.number(),
  rainMm: z.number(),
  windKmh: z.number(),
  gustKmh: z.number(),
  windDir: z.number(),
});

/** What GET /weather/<cell> returns. Times in epoch seconds. */
export const forecastSchema = z.object({
  cell: z.string(),
  fetchedAt: z.number(),
  timezone: z.string(),
  /** Null when more than 6 of the 72 hours are missing, so a gap never reads as a dry spell. */
  rain72hMm: z.number().nullable(),
  days: z.array(daySchema),
  hours: z.array(hourSchema),
});
export type Forecast = z.infer<typeof forecastSchema>;
export type Day = z.infer<typeof daySchema>;
export type Hour = z.infer<typeof hourSchema>;

/** Open-Meteo leaves gaps as null (for example rain chance for past hours). */
const series = z.array(z.number().nullable());
const columns = <K extends string>(keys: readonly K[]) =>
  z.object({ time: z.array(z.number()), ...(Object.fromEntries(keys.map((k) => [k, series])) as Record<K, typeof series>) });
const upstreamSchema = z.object({ timezone: z.string(), hourly: columns(HOURLY), daily: columns(DAILY) });

/** Missing hours the 72 h rain total tolerates; beyond this it is null rather than an undercount. */
const MAX_RAIN_GAPS = 6;

/** Local YYYY-MM-DD of an instant in a time zone. */
function localDate(t: number, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-AU", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(t * 1000);
  const part = (type: string) => parts.find((p) => p.type === type)?.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

/** Each value at index i, or undefined if any is missing, so a gap drops the row instead of inventing a number. */
function row<K extends string>(cols: Record<K, (number | null)[]>, keys: readonly K[], i: number): Record<K, number> | undefined {
  const out = {} as Record<K, number>;
  for (const k of keys) {
    const v = cols[k][i];
    if (v === null || v === undefined) return undefined;
    out[k] = v;
  }
  return out;
}

/**
 * Our forecast from an Open-Meteo body (see `openMeteoUrl`), as of `fetchedAt` (epoch seconds). Past days and hours
 * are dropped; `rain72hMm` sums hourly precipitation over the 72 hours before `fetchedAt`, or is null when more than
 * `MAX_RAIN_GAPS` of those hours are missing (null or not in the body). Throws on a malformed body.
 */
export function toForecast(cell: string, body: unknown, fetchedAt: number): Forecast {
  const { timezone, hourly, daily } = upstreamSchema.parse(body);

  // Open-Meteo's hourly precipitation is the total for the hour ending at `time`.
  let rain = 0;
  let known = 0;
  hourly.time.forEach((t, i) => {
    const mm = hourly.precipitation[i];
    if (t > fetchedAt - 72 * 3600 && t <= fetchedAt && mm !== null && mm !== undefined) {
      rain += mm;
      known++;
    }
  });
  const rain72hMm = 72 - known > MAX_RAIN_GAPS ? null : Math.round(rain * 10) / 10;

  const today = localDate(fetchedAt, timezone);
  const days: Day[] = [];
  daily.time.forEach((t, i) => {
    const date = localDate(t, timezone);
    const v = row(daily, DAILY, i);
    if (date < today || !v) return;
    days.push({
      date,
      sky: skyOf(v.weather_code),
      maxC: v.temperature_2m_max,
      minC: v.temperature_2m_min,
      rainChance: v.precipitation_probability_max,
      rainMm: v.precipitation_sum,
      windKmh: v.wind_speed_10m_max,
      gustKmh: v.wind_gusts_10m_max,
      windDir: v.wind_direction_10m_dominant,
      uv: v.uv_index_max,
      sunrise: v.sunrise,
      sunset: v.sunset,
    });
  });

  const hours: Hour[] = [];
  hourly.time.forEach((t, i) => {
    const v = row(hourly, HOURLY, i);
    // The current hour and later (t > fetchedAt − 1 h also holds in zones with half-hour offsets).
    if (t <= fetchedAt - 3600 || !v) return;
    hours.push({
      t,
      sky: skyOf(v.weather_code),
      tempC: v.temperature_2m,
      rainChance: v.precipitation_probability,
      rainMm: v.precipitation,
      windKmh: v.wind_speed_10m,
      gustKmh: v.wind_gusts_10m,
      windDir: v.wind_direction_10m,
    });
  });

  return { cell, fetchedAt, timezone, rain72hMm, days, hours };
}
