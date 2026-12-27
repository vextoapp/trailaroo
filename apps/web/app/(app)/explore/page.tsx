import { DEFAULT_LOCALE, exploreTrail, formatClimb, formatDistance, formatDuration, t, trailFacts } from "@trailaroo/core";
import { closuresMessages } from "@trailaroo/core/trail-i18n";
import type { Metadata } from "next";
import { PhotoCarousel } from "@/components/photo-carousel";
import { SeenHome } from "@/components/seen-home";
import { asPhoto, TrailCover } from "@/components/trail-cover";
import { listTrails } from "@/lib/trails";
import { type ExploreCard, ExploreView } from "../explore-view";

export const metadata: Metadata = { title: t("explore.title"), alternates: { canonical: "/explore" } };

export const revalidate = 300;

export default async function ExplorePage() {
  const { trails } = await listTrails();
  const cards: ExploreCard[] = trails.map((trail) => {
    const facts = trailFacts(trail);
    const photos = trail.photos.slice(0, 3);
    return {
      ...exploreTrail(trail, facts),
      facts: [formatDistance(trail.lengthM), trail.stats && t("explore.climb", { climb: formatClimb(trail.stats.gainM) }), facts && formatDuration(facts.timeS)].filter(Boolean).join(" · "),
      metaBase: [t(`family.${trail.family}`), trail.park].filter(Boolean).join(" · "),
      cover: photos.length >= 2 ? <PhotoCarousel photos={photos.map(asPhoto)} label={trail.name} variant="card" /> : <TrailCover trail={trail} photo={photos[0]} points={28} />,
    };
  });
  return (
    <>
      <SeenHome />
      <ExploreView cards={cards} closuresMessages={closuresMessages()} locale={DEFAULT_LOCALE} />
    </>
  );
}
