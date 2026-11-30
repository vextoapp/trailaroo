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
const alert = z.object({
  AlertId: z.string().min(1),
  Type: z.string(),
  Title: z.string(),
  FirstPublishDate: z.string(),
  LastModifiedDate: z.string(),
  IsEmergency: z.boolean(),
  AlertDateTimes: z.array(z.object({ StartDateTimeUtc: z.string(), EndDateTimeUtc: z.string().nullish() })),
  Locations: z.array(location),
});
const feed = z.object({ Alerts: z.array(alert).min(1) });

const KINDS: Record<string, AlertsFile["parkAlerts"][number]["kind"]> = {
  Closure: "closure",
  Bushfire: "bushfire",
  "Safety warning": "safety",
  Notice: "notice",
  "NPWS fire ban": "fire-ban",
};

/** NPWS times carry no zone and are UTC. Anything unreadable throws: a feed with a bad date fails whole rather than dropping a closure. */
function utc(s: string): string {
  const d = new Date(/(Z|[+-]\d{2}:?\d{2})$/.test(s) ? s : `${s}Z`);
  if (Number.isNaN(d.getTime())) throw new Error(`unreadable date "${s}"`);
  return d.toISOString();
}

/**
 * NSW NPWS alerts and closures (the JSON the park alerts page loads). Keeps the title, kind, times, and the parks and
 * walking tracks named; never the description. Throws on anything that isn't the feed, or on no alerts at all.
 */
export function parseNpws(json: unknown, base = "https://www.nationalparks.nsw.gov.au"): AlertsFile["parkAlerts"] {
  const { Alerts } = feed.parse(json);
  const out: AlertsFile["parkAlerts"] = [];
  for (const a of Alerts) {
    const parks = a.Locations.filter((l) => l.Type === "Park");
    const tracks = a.Locations.filter((l) => l.PrimaryIdentity === "Walking tracks");
    if (!parks.length && !tracks.length) continue;
    const kind = KINDS[a.Type];
    if (!kind) console.warn(`NPWS alert ${a.AlertId}: unknown type "${a.Type}", treated as a notice`);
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
  return out;
}
