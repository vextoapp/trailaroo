import { formatDistance, type Sight } from "@trailaroo/core";
import { tt } from "@trailaroo/core/trail-i18n";
import { Icon } from "../icon";

const ICON: Record<Sight["kind"], string> = { peak: "i-up", waterfall: "i-water", viewpoint: "i-view", historic: "i-flag", cave: "i-pin" };
const OSM_TYPE = { n: "node", w: "way", r: "relation" } as const;

/** "w680634450" → its page on openstreetmap.org. */
const osmFeatureUrl = (ref: string) => `https://www.openstreetmap.org/${OSM_TYPE[ref[0] as keyof typeof OSM_TYPE]}/${ref.slice(1)}`;

/** Named sights near the route, each linked to its OpenStreetMap feature, with any Wikidata description credited. */
export function Sights({ sights }: { sights: Sight[] }) {
  const [creditBefore, creditAfter] = tt("trail.sightDescription").split("{wikidata}");
  return (
    <section className="section sights" aria-labelledby="sights-h">
      <h2 id="sights-h">{tt("trail.sights")}</h2>
      <div className="hscroll">
        {sights.map((s) => (
          <article key={s.osm} className="card">
            <div className="pic" aria-hidden="true"><Icon id={ICON[s.kind]} /></div>
            <div className="body">
              <h3><a className="stretch" href={osmFeatureUrl(s.osm)}>{s.name}</a></h3>
              {s.description && <p>{s.description}</p>}
              <p className="meta num">{tt("trail.sightAt", { kind: tt(`trail.kind.${s.kind}`), at: formatDistance(s.atM) })}</p>
              {s.description && (
                <p className="meta">{creditBefore}{s.wikidata ? <a href={`https://www.wikidata.org/wiki/${s.wikidata}`}>Wikidata</a> : "Wikidata"}{creditAfter}</p>
              )}
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}
