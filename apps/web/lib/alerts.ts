import { type AlertsFile, alertsFileSchema } from "@trailaroo/core/alerts";

/** The official pages a hiker can check when our copy is missing, old or doesn't cover their trail. */
export const OFFICIAL = {
  rfs: "https://www.rfs.nsw.gov.au/fire-information/fdr-and-tobans",
  esa: "https://esa.act.gov.au/be-emergency-ready/fire-danger-ratings",
  npws: "https://www.nationalparks.nsw.gov.au/alerts",
  actParks: "https://www.parks.act.gov.au/",
  parksAustralia: "https://parksaustralia.gov.au/",
} as const;

/**
 * The official alerts file from our same-origin route (the service worker keeps the last copy for offline), or
 * undefined when there's none or it doesn't read. `offline` says the copy may be an old one: its own times say how old.
 */
export async function loadAlerts(): Promise<{ file: AlertsFile; offline: boolean } | undefined> {
  try {
    const response = await fetch("/conditions/alerts.json");
    if (!response.ok) return undefined;
    const parsed = alertsFileSchema.safeParse(await response.json());
    return parsed.success ? { file: parsed.data, offline: !navigator.onLine } : undefined;
  } catch {
    return undefined;
  }
}
