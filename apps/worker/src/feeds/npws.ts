import type { AlertsFile } from "@trailaroo/core";
import { z } from "zod";

const location = z.object({
  Name: z.string(),
  Type: z.string().nullish(),
  PrimaryIdentity: z.string().nullish(),
  Url: z.string().nullish(),
  EntireArea: z.boolean(),
  PointData: z.object({ Lat: z.number(), Lng: z.number() }).nullish(),
});
const looseLocation = z.object({ Type: z.string().nullish(), PrimaryIdentity: z.string().nullish() });
const looseAlert = z.object({ Locations: z.array(looseLocation) });
const alert = z.object({
  AlertId: z.string().min(1),
  Type: z.string(),
  Title: z.string(),
  FirstPublishDate: z.string(),
  LastModifiedDate: z.string(),
  IsEmergency: z.boolean(),
  AlertDateTimes: z.array(z.object({ StartDateTimeUtc: z.string(), EndDateTimeUtc: z.string().nullish() })),
});
const feed = z.object({ Alerts: z.array(z.unknown()).min(1) });

const KINDS: Record<string, AlertsFile["parkAlerts"][number]["kind"]> = {
  Closure: "closure",
  Bushfire: "bushfire",
  "Safety warning": "safety",
  Notice: "notice",
  "NPWS fire ban": "fire-ban",
  "Total fire ban": "fire-ban",
};

/** Below this share of alerts naming a park or walking track, NPWS has probably renamed its location labels (30 Nov 2026: 345 of 430). */
const MIN_KEPT_SHARE = 0.25;

/**
 * NPWS times carry no zone and are UTC. Anything unreadable throws: a feed with a bad date fails whole rather than
 * dropping a closure. So does an impossible calendar date ("2026-02-30"), which Date would roll over into March.
 */
function utc(s: string): string {
  // One shape only (what NPWS sends): anything else, like a space instead of "T", would skip the calendar check below.
  const parts = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/.exec(s);
  if (!parts) throw new Error(`unreadable date "${s}"`);
  const [y, mo, d, h, mi, se] = parts.slice(1).map((p) => Number(p ?? 0)) as [number, number, number, number, number, number];
  const t = new Date(Date.UTC(y, mo - 1, d, h, mi, se));
  const same = t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d && t.getUTCHours() === h && t.getUTCMinutes() === mi && t.getUTCSeconds() === se;
  if (!same) throw new Error(`impossible date "${s}"`);
  const at = new Date(/(Z|[+-]\d{2}:?\d{2})$/.test(s) ? s : `${s}Z`);
  if (Number.isNaN(at.getTime())) throw new Error(`unreadable date "${s}"`);
  return at.toISOString();
}

/**
 * NSW NPWS alerts and closures (the JSON the park alerts page loads). Keeps the title, kind, times, and the parks and
 * walking tracks named; never the description. Throws on anything that isn't the feed, on no alerts at all, and when
 * too few alerts name a park or walking track (an empty list would read as "no alerts" for every NSW trail).
 */
export function parseNpws(
  json: unknown,
  base = "https://www.nationalparks.nsw.gov.au",
  onUnknownType: (message: string) => void = console.warn,
): AlertsFile["parkAlerts"] {
  const { Alerts } = feed.parse(json);
  const out: AlertsFile["parkAlerts"] = [];
  for (const raw of Alerts) {
    // Only an alert that names a park or a walking track is read strictly; nothing else can fail the feed.
    const loose = looseAlert.parse(raw);
    const isPark = (l: z.infer<typeof looseLocation>) => l.Type === "Park";
    const isTrack = (l: z.infer<typeof looseLocation>) => l.PrimaryIdentity === "Walking tracks";
    if (!loose.Locations.some((l) => isPark(l) || isTrack(l))) continue;
    const a = alert.parse(raw);
    const kept = (raw as { Locations: unknown[] }).Locations.filter((_, i) => {
      const l = loose.Locations[i];
      return l !== undefined && (isPark(l) || isTrack(l));
    }).map((l) => location.parse(l));
    const parks = kept.filter(isPark);
    const tracks = kept.filter(isTrack);
    // Own keys only: "constructor" or "toString" must not read Object's prototype.
    const kind = Object.hasOwn(KINDS, a.Type) ? KINDS[a.Type] : undefined;
    if (!kind) onUnknownType(`NPWS alert ${a.AlertId}: unknown type "${a.Type}", treated as a notice`);
    const path = parks[0]?.Url ? `${parks[0].Url}/local-alerts` : tracks[0]?.Url || "/alerts/alerts-list";
    out.push({
      id: a.AlertId,
      kind: kind ?? "notice",
      title: a.Title,
      link: `${base}${path}`,
      emergency: a.IsEmergency,
      updatedAt: utc(a.LastModifiedDate),
      windows: a.AlertDateTimes.length
        ? a.AlertDateTimes.map((w) => (w.EndDateTimeUtc ? { from: utc(w.StartDateTimeUtc), to: utc(w.EndDateTimeUtc) } : { from: utc(w.StartDateTimeUtc) }))
        : [{ from: utc(a.FirstPublishDate) }],
      parks: parks.map((l) => ({ name: l.Name, whole: l.EntireArea })),
      tracks: tracks.map((l) => {
        if (!l.PointData) throw new Error(`NPWS alert ${a.AlertId}: track "${l.Name}" has no point`);
        return { name: l.Name, whole: l.EntireArea, at: [l.PointData.Lng, l.PointData.Lat] as [number, number] };
      }),
    });
  }
  if (out.length < Alerts.length * MIN_KEPT_SHARE) {
    throw new Error(`only ${out.length} of ${Alerts.length} alerts name a park or walking track; NPWS may have renamed its location labels`);
  }
  return out;
}
