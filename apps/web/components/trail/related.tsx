import { distanceM, formatClimb, formatDistance } from "@trailaroo/core";
import type { ApiTrail } from "@trailaroo/core/api";
import { nearbyTrails, similarTrails } from "@trailaroo/core/related";
import { tt } from "@trailaroo/core/trail-i18n";
import { TrailCard } from "../trail-card";

function Cards({ id, title, items }: { id: string; title: string; items: { trail: ApiTrail; meta: string }[] }) {
  if (!items.length) return null;
  return (
    <section className="section" aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      <div className="hscroll">
        {items.map(({ trail, meta }) => <TrailCard key={trail.slug} trail={trail} meta={meta} />)}
      </div>
    </section>
  );
}

/** Nearby trails (by start) and similar ones (length, climb, family), each section hidden when empty. */
export function RelatedTrails({ trail, trails }: { trail: ApiTrail; trails: readonly ApiTrail[] }) {
  const nearby = nearbyTrails(trail, trails);
  const similar = similarTrails(trail, trails, nearby);
  return (
    <>
      <Cards
        id="nearby-h"
        title={tt("trail.nearby")}
        items={nearby.map((t) => ({ trail: t, meta: tt("trail.nearbyMeta", { distance: formatDistance(distanceM(trail.start, t.start)), length: formatDistance(t.lengthM) }) }))}
      />
      <Cards
        id="similar-h"
        title={tt("trail.similar")}
        items={similar.map((t) => ({ trail: t, meta: tt("trail.similarMeta", { length: formatDistance(t.lengthM), climb: formatClimb(t.stats?.gainM ?? 0) }) }))}
      />
    </>
  );
}
