import type { AlertsFile } from "@trailaroo/core";
import { readDistricts, toEntry, twoDays } from "./fire";

/** ACT Emergency Services Agency fire danger (esa.act.gov.au/feeds/firedangerrating.xml): the one ACT district, ratings in title case. */
export function parseEsa(xml: string): { issuedAt: string; fire: AlertsFile["fire"] } {
  const act = readDistricts(xml).find((d) => d.name === "ACT");
  if (!act) throw new Error("no ACT district");
  const built = xml.match(/<lastBuildDate>([^<]*)<\/lastBuildDate>/)?.[1];
  const issued = new Date(built ?? "");
  if (Number.isNaN(issued.getTime())) throw new Error("no lastBuildDate");
  return { issuedAt: issued.toISOString(), fire: [toEntry(act, "ACT", "esa", twoDays(issued))] };
}
