import type { AlertsFile } from "@trailaroo/core";
import { readDistricts, toEntry, twoDays } from "./fire";

const HOUR = 3_600_000;
/** How far ahead of our clock a build time may be (clock drift) and still count as the past. */
const SKEW_MS = 5 * 60_000;

/**
 * ESA's lastBuildDate is on a 12-hour clock with no am/pm ("11:54:25 +1100" late at night, "12:05:00" just after
 * midnight; seen 2–3 Dec 2026). The feed is rebuilt about every 10 minutes, so of the am and pm readings take the
 * latest one that isn't in the future.
 */
function readBuilt(built: string | undefined, now: Date): Date {
  const read = new Date(built ?? ""); // read as a 24-hour time
  const hour = Number(built?.match(/ (\d{1,2}):\d{2}:\d{2} /)?.[1]);
  if (Number.isNaN(read.getTime()) || !(hour >= 1 && hour <= 12)) throw new Error("no lastBuildDate");
  const am = hour === 12 ? read.getTime() - 12 * HOUR : read.getTime();
  const pm = am + 12 * HOUR;
  const latest = now.getTime() + SKEW_MS;
  if (pm <= latest) return new Date(pm);
  if (am <= latest) return new Date(am);
  throw new Error("lastBuildDate in the future");
}

/** ACT Emergency Services Agency fire danger (esa.act.gov.au/feeds/firedangerrating.xml): the one ACT district, ratings in title case. */
export function parseEsa(xml: string, now: Date): { issuedAt: string; fire: AlertsFile["fire"] } {
  const act = readDistricts(xml).find((d) => d.name === "ACT");
  if (!act) throw new Error("no ACT district");
  const issued = readBuilt(xml.match(/<lastBuildDate>([^<]*)<\/lastBuildDate>/)?.[1], now);
  return { issuedAt: issued.toISOString(), fire: [toEntry(act, "ACT", "esa", twoDays(issued))] };
}
