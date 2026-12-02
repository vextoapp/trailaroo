import { formatAgo } from "@trailaroo/core/ago";
import type { ApiCondition } from "@trailaroo/core/api";
import { DEFAULT_LOCALE } from "@trailaroo/core/client";
import { ct } from "@trailaroo/core/community-i18n";
import type { ReactNode } from "react";
import type { WaterPoint } from "./conditions";

type Key = Parameters<typeof ct>[0];
const dateFmt = new Intl.DateTimeFormat(DEFAULT_LOCALE, { day: "numeric", month: "short" });

/** Water at the named (or numbered) water point the report is pinned to. */
export const waterPlace = (poi: string | null, points: readonly WaterPoint[]) => {
  const i = points.findIndex((p) => p.osm === poi);
  const p = points[i];
  return p?.name ?? ct("cond.waterUnnamed", { n: i + 1 });
};

/** One community report (docs/mockups/trail.html Conditions): what, where, who and when, never styled as official. */
export function ConditionItem({ report, waterPoints, now, actions }: { report: ApiCondition; waterPoints: readonly WaterPoint[]; now: number; actions?: ReactNode }) {
  const what = ct(`cond.type.${report.type}` as Key);
  const ago = formatAgo((now - new Date(report.createdAt).getTime()) / 1000);
  const life = report.expiresAt ? ct("cond.expires", { when: dateFmt.format(new Date(report.expiresAt)) }) : ct("cond.untilCleared");
  const confirmed = report.confirmations === 1 ? ct("cond.confirmedOne") : report.confirmations > 1 ? ct("cond.confirmed", { count: report.confirmations }) : "";
  return (
    <div className="notice" data-severity="warning" id={`report-${report.id}`}>
      <svg className="icon" aria-hidden="true"><use href={`/icons.svg#${report.kind === "water" ? "i-water" : "i-users"}`} /></svg>
      <div>
        {report.kind === "water" && <strong>{ct("cond.water", { place: waterPlace(report.waterPoi, waterPoints) })}: </strong>}
        <span className="condition">{what}</span>
        {report.note && <span style={{ overflowWrap: "anywhere" }}> {report.note}</span>}
        {report.unconfirmed && <span className="unconfirmed">{ct("cond.unconfirmed")}</span>}
        {report.disputed && <span className="unconfirmed">{ct("cond.disputed")}</span>}
      </div>
      <p className="src">
        {report.state === "pending" ? ct("cond.waiting") : [ct("cond.byline", { ago, name: report.author }), confirmed, life].filter(Boolean).join(" ")}
      </p>
      {actions}
    </div>
  );
}
