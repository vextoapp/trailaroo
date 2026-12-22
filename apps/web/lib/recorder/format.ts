// How the record screen and the hike summary write times, paces and speeds. Seconds in, text out (CLAUDE.md > Conventions: format at the edge).
import { DEFAULT_LOCALE } from "@trailaroo/core/client";
import { rt } from "@trailaroo/core/record-i18n";

const pad = (n: number) => String(n).padStart(2, "0");

/** "1:12:05" from an hour up, "12:05" below it. */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}

/** Pace in minutes and seconds a kilometre ("15:48", "100:00": never hours), or a dash when it isn't known. */
export function paceText(secondsPerKm: number | null): string {
  if (secondsPerKm === null) return "–";
  const s = Math.max(0, Math.round(secondsPerKm));
  return `${Math.floor(s / 60)}:${pad(s % 60)}`;
}

/** Speed in km/h to one decimal ("9.4"), from a pace; a dash when it isn't known. */
export function speedText(secondsPerKm: number | null, locale = "en-AU"): string {
  return secondsPerKm === null ? "–" : new Intl.NumberFormat(locale, { maximumFractionDigits: 1, minimumFractionDigits: 1 }).format(3600 / secondsPerKm);
}

/** A recorded time to the minute: "2 h 48 min", "41 min"; seconds under a minute ("40 s"). */
export function durationText(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return rt("record.duration.sec", { s });
  const m = Math.round(s / 60);
  if (m < 60) return rt("record.duration.min", { m });
  return m % 60 ? rt("record.duration.hm", { h: Math.floor(m / 60), m: m % 60 }) : rt("record.duration.h", { h: m / 60 });
}

/** "Sun 23 Nov", in this device's time zone (or `timeZone`). */
export function dayText(ms: number, timeZone?: string): string {
  const parts = new Intl.DateTimeFormat(DEFAULT_LOCALE, { weekday: "short", day: "numeric", month: "short", timeZone }).formatToParts(ms);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "";
  return `${part("weekday")} ${part("day")} ${part("month")}`;
}

/** "10:34 am", in this device's time zone (or `timeZone`). */
export const timeText = (ms: number, timeZone?: string): string => new Intl.DateTimeFormat(DEFAULT_LOCALE, { hour: "numeric", minute: "2-digit", timeZone }).format(ms);
