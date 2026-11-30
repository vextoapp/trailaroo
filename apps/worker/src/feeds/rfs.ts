import { type AlertsFile, FIRE_DISTRICTS } from "@trailaroo/core";
import { readDistricts, toEntry, twoDays } from "./fire";

/**
 * NSW RFS fire danger and bans (rfs.nsw.gov.au/feeds/fdrToban.xml). NSW districts only: the feed's own "ACT" copy is
 * skipped, ACT comes from the ESA. The body has no issue time, so it comes from the HTTP Last-Modified header. Without
 * a readable one the feed fails (the last good copy stays): the fetch time could date "today" a day wrong.
 */
export function parseRfs(xml: string, lastModified: string | null): { issuedAt: string; fire: AlertsFile["fire"] } {
  const byName = new Map(readDistricts(xml).map((d) => [d.name, d]));
  const parsed = lastModified ? Date.parse(lastModified) : Number.NaN;
  if (Number.isNaN(parsed)) throw new Error(lastModified ? `unreadable Last-Modified "${lastModified}"` : "no Last-Modified header");
  const issued = new Date(parsed);
  const dates = twoDays(issued);
  const fire = FIRE_DISTRICTS.filter((d) => d !== "ACT").map((name) => {
    const block = byName.get(name);
    if (!block) throw new Error(`missing district ${name}`);
    return toEntry(block, name, "rfs", dates);
  });
  return { issuedAt: issued.toISOString(), fire };
}
