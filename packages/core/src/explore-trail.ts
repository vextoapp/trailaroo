import { type Difficulty, difficulty, estimateTimeS } from "./difficulty";
import { type ExploreTrail, SURFACE_CHIPS } from "./explore";
import { COMMUNITY_TAGS, type CommunityTagKind } from "./ratings";
import { surfaceBreakdown } from "./surface";
import { firstSeenMs, type Trail } from "./trail";

/** What the API adds to a trail: its rating and the tags enough reviewers agree on. */
type Community = { rating?: { avg: number | null; count: number }; communityTags?: readonly { tag: string; count: number }[] };
const isCommunityTag = (t: string): t is CommunityTagKind => (COMMUNITY_TAGS as readonly string[]).includes(t);

/** Difficulty and estimated time, derived from the stored stats so the models can change without re-importing. */
export function trailFacts(trail: Trail): { difficulty: Difficulty; timeS: number } | undefined {
  if (!trail.stats) return undefined;
  return {
    difficulty: difficulty(trail.family, trail.lengthM, trail.stats.gainM, trail.osmTags),
    timeS: estimateTimeS(trail.family, trail.lengthM, trail.stats.gainM),
  };
}

export function exploreTrail(trail: Trail & Community, facts?: { difficulty: Difficulty; timeS: number }): ExploreTrail {
  let surfaces: ExploreTrail["surfaces"] = [];
  if (trail.surface) {
    const metres = surfaceBreakdown(trail.surface);
    const total = Object.values(metres).reduce((a, b) => a + b, 0);
    surfaces = SURFACE_CHIPS.filter((k) => total > 0 && metres[k] / total >= 0.5);
  }
  return {
    slug: trail.slug,
    name: trail.name,
    park: trail.park,
    family: trail.family,
    difficulty: facts?.difficulty,
    lengthM: trail.lengthM,
    gainM: trail.stats?.gainM,
    timeS: facts?.timeS,
    routeType: trail.stats?.routeType,
    tags: [...(trail.tags ?? []).map((t) => t.tag), ...(trail.communityTags ?? []).map((t) => t.tag).filter(isCommunityTag)],
    rating: trail.rating?.avg != null && trail.rating.count > 0 ? { avg: trail.rating.avg, count: trail.rating.count } : undefined,
    surfaces,
    start: trail.start,
    bbox: trail.bbox,
    fireDistricts: trail.fireDistricts,
    firstSeenMs: firstSeenMs(trail.id),
  };
}
