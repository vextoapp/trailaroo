import { type AlertsFile, FIRE_DISTRICTS } from "@trailaroo/core";
import { readDistricts, toEntry, twoDays } from "./fire";

/**
 * NSW RFS fire danger and bans (rfs.nsw.gov.au/feeds/fdrToban.xml). NSW districts only: the feed's own "ACT" copy is
 * skipped, ACT comes from the ESA. The body has no issue time, so it comes from the HTTP Last-Modified header; without
 * one the fetch time stands in for the date and `issuedAt` stays empty.
 */
export function parseRfs(xml: string, lastModified: string | null): { issuedAt?: string; fire: AlertsFile["fire"] } {
  const byName = new Map(readDistricts(xml).map((d) => [d.name, d]));
  const parsed = lastModified ? Date.parse(lastModified) : Number.NaN;
  const issued = Number.isNaN(parsed) ? undefined : new Date(parsed);
  const dates = twoDays(issued ?? new Date());
  const fire = FIRE_DISTRICTS.filter((d) => d !== "ACT").map((name) => {
    const block = byName.get(name);
    if (!block) throw new Error(`missing district ${name}`);
    return toEntry(block, name, "rfs", dates);
  });
  return issued ? { issuedAt: issued.toISOString(), fire } : { fire };
}
