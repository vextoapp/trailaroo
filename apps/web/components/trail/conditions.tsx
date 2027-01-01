import type { ApiCondition } from "@trailaroo/core/api";
import { ct } from "@trailaroo/core/community-i18n";
import { ConditionItem } from "./condition-item";
import { LazyConditionTools } from "./lazy-condition-tools";
import { NoneKept } from "./none-kept";

export type WaterPoint = { osm: string; name?: string };

/**
 * Reports from hikers, right under the official alerts (which always come first). Rendered on the server from a
 * 1-minute copy; the tools (report, Still there, Gone now) load as the section nears the screen and read it fresh.
 */
/** A kept page may hold reports that have since expired: hides them as the page is read, before any of the app's code is here. */
const hideExpired = `for (const el of document.querySelectorAll("#conditions [data-expires-at]")) if (Date.parse(el.dataset.expiresAt) <= Date.now()) el.hidden = true;`;

export function Conditions({ slug, trailName, reports, waterPoints }: { slug: string; trailName: string; reports: ApiCondition[]; waterPoints: WaterPoint[] }) {
  return (
    <section className="section" aria-labelledby="cond-h" id="conditions">
      <div className="section-head"><h2 id="cond-h">{ct("cond.heading")}</h2></div>
      <LazyConditionTools slug={slug} trailName={trailName} waterPoints={waterPoints}>
        <div className="safety">
          {reports.length ? reports.map((r) => <ConditionItem key={r.id} report={r} waterPoints={waterPoints} />) : <p className="meta none-live">{ct("cond.none")}</p>}
          <NoneKept words={ct("cond.noneKept")} />
        </div>
      </LazyConditionTools>
      {/* biome-ignore lint/security/noDangerouslySetInnerHtml: static script, no user input */}
      <script dangerouslySetInnerHTML={{ __html: hideExpired }} />
    </section>
  );
}
