import { DEFAULT_LOCALE } from "./config";

/**
 * "5 minutes ago", "2 hours ago", "3 days ago". Its own module (subpath "@trailaroo/core/ago", not in the client barrel),
 * so lazy chunks can use it without pulling the barrel's i18n into their graph.
 */
export function formatAgo(seconds: number, locale = DEFAULT_LOCALE): string {
  const rtf = new Intl.RelativeTimeFormat(locale);
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) return rtf.format(-minutes, "minute");
  const hours = Math.round(minutes / 60);
  return hours < 48 ? rtf.format(-hours, "hour") : rtf.format(-Math.round(hours / 24), "day");
}
