import type { ApiCondition } from "@trailaroo/core/api";
import { ct } from "@trailaroo/core/community-i18n";
import { ConditionItem } from "./condition-item";
import { LazyConditionTools } from "./lazy-condition-tools";

export type WaterPoint = { osm: string; name?: string };

/**
 * Reports from hikers, right under the official alerts (which always come first). Rendered on the server from a
 * 1-minute copy; the tools (report, Still there, Gone now) load as the section nears the screen and read it fresh.
 */
export function Conditions({ slug, trailName, reports, waterPoints, now }: { slug: string; trailName: string; reports: ApiCondition[]; waterPoints: WaterPoint[]; now: number }) {
  return (
    <section className="section" aria-labelledby="cond-h" id="conditions">
      <div className="section-head"><h2 id="cond-h">{ct("cond.heading")}</h2></div>
      <LazyConditionTools slug={slug} trailName={trailName} waterPoints={waterPoints}>
        <div className="safety">
          {reports.length ? reports.map((r) => <ConditionItem key={r.id} report={r} waterPoints={waterPoints} now={now} />) : <p className="meta">{ct("cond.none")}</p>}
        </div>
      </LazyConditionTools>
    </section>
  );
}
