// How the record screen writes times, paces and speeds. Seconds in, text out (CLAUDE.md > Conventions: format at the edge).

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
