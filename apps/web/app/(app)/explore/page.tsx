import { exploreTrail, formatClimb, formatDistance, formatDuration, t } from "@trailaroo/core";
import { getTrailPhotos, trailFacts, trails } from "@trailaroo/core/trails";
import type { Metadata } from "next";
import { SeenHome } from "@/components/seen-home";
import { TrailCover } from "@/components/trail-cover";
import { type ExploreCard, ExploreView } from "../explore-view";

export const metadata: Metadata = { title: t("explore.title") };

export default function ExplorePage() {
  const cards: ExploreCard[] = trails.map((trail) => {
    const facts = trailFacts(trail);
    return {
      ...exploreTrail(trail, facts),
      facts: [formatDistance(trail.lengthM), trail.stats && t("explore.climb", { climb: formatClimb(trail.stats.gainM) }), facts && formatDuration(facts.timeS)].filter(Boolean).join(" · "),
      metaBase: [t(`family.${trail.family}`), trail.park].filter(Boolean).join(" · "),
      cover: <TrailCover trail={trail} photo={getTrailPhotos(trail.osmId)[0]} points={28} />,
    };
  });
  return (
    <>
      <SeenHome />
      <ExploreView cards={cards} />
    </>
  );
}
