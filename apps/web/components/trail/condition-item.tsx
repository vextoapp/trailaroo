import { formatAgo } from "@trailaroo/core/ago";
import type { ApiCondition } from "@trailaroo/core/api";
import { DEFAULT_LOCALE } from "@trailaroo/core/client";
import { ct } from "@trailaroo/core/community-i18n";
import type { ReactNode } from "react";
import type { WaterPoint } from "./conditions";
import { UntilExpiry } from "./until-expiry";

type Key = Parameters<typeof ct>[0];
/** The launch region's time zone: server-rendered dates mustn't come out in the server's UTC. */
const ZONE = "Australia/Sydney";
const dayFmt = new Intl.DateTimeFormat(DEFAULT_LOCALE, { day: "numeric", month: "short", timeZone: ZONE });
const atFmt = new Intl.DateTimeFormat(DEFAULT_LOCALE, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: ZONE });

/** Water at the named (or numbered) water point the report is pinned to. */
export const waterPlace = (poi: string | null, points: readonly WaterPoint[]) => {
  const i = points.findIndex((p) => p.osm === poi);
  const p = points[i];
  return p?.name ?? ct("cond.waterUnnamed", { n: i + 1 });
};

/**
 * One community report (docs/mockups/trail.html Conditions): what, where, who and when. Dashed and worded as a hiker's
 * report, never like an official alert. Goes when its time is up. With `now`, says "2 hours ago"; without (a cached server page), the exact time.
 */
export function ConditionItem({ report, waterPoints, now, actions }: { report: ApiCondition; waterPoints: readonly WaterPoint[]; now?: number; actions?: ReactNode }) {
  const what = ct(`cond.type.${report.type}` as Key);
  const made = new Date(report.createdAt);
  const when = now === undefined ? ct("cond.bylineAt", { at: atFmt.format(made), name: report.author }) : ct("cond.byline", { ago: formatAgo((now - made.getTime()) / 1000), name: report.author });
  const life = report.expiresAt ? ct("cond.expires", { when: dayFmt.format(new Date(report.expiresAt)) }) : ct("cond.untilCleared");
  const confirmed = report.confirmations === 1 ? ct("cond.confirmedOne") : report.confirmations > 1 ? ct("cond.confirmed", { count: report.confirmations }) : "";
  const item = (
    // The page hides an expired one before React is here (conditions.tsx).
    <div className="notice community" data-severity="warning" id={`report-${report.id}`} data-expires-at={report.expiresAt ?? undefined} suppressHydrationWarning>
      <svg className="icon" aria-hidden="true"><use href={`/icons.svg#${report.kind === "water" ? "i-water" : "i-users"}`} /></svg>
      <div>
        <strong>{report.kind === "water" ? `${ct("cond.water", { place: waterPlace(report.waterPoi, waterPoints) })}: ${what}` : ct("cond.headline", { what: what.toLowerCase() })}</strong>
        {report.note && <span style={{ overflowWrap: "anywhere" }}> · {report.note}</span>}
        {report.unconfirmed && <span className="unconfirmed">{ct("cond.unconfirmed")}</span>}
        {report.disputed && <span className="unconfirmed">{ct("cond.disputed")}</span>}
      </div>
      <p className="src">{report.state === "pending" ? ct("cond.waiting") : [when, confirmed, life].filter(Boolean).join(" ")}</p>
      {actions}
    </div>
  );
  return report.expiresAt ? <UntilExpiry at={report.expiresAt}>{item}</UntilExpiry> : item;
}
