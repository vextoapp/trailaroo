// Ratings and community tags from reviews (SPEC > Feature inventory > Explore, Trail page; Community).

/** What a reviewer can say the trail has. Wildflowers and wildlife come only from reviews (OSM has no evidence; decision 29 Nov 2026). */
export const REVIEW_TAGS = ["views", "wildflowers", "wildlife", "waterfall", "shady", "quiet", "busy"] as const;
export type ReviewTag = (typeof REVIEW_TAGS)[number];
/** Conditions on the day of the hike. */
export const REVIEW_CONDITIONS = ["muddy", "dry", "overgrown", "snow", "fallen-trees", "flooded"] as const;
export type ReviewCondition = (typeof REVIEW_CONDITIONS)[number];
export const DIFFICULTY_FELT = ["easy", "moderate", "hard"] as const;
export const PARKING = ["plenty", "filled-up", "none"] as const;

/** Tags that join a trail's Explore tags once enough different reviewers add them. */
export const COMMUNITY_TAGS = ["wildflowers", "wildlife"] as const;
export type CommunityTagKind = (typeof COMMUNITY_TAGS)[number];
export const isCommunityTag = (tag: string): tag is CommunityTagKind => (COMMUNITY_TAGS as readonly string[]).includes(tag);
/** A tag counts on the trail once this many different reviewers add it. */
export const COMMUNITY_TAG_MIN = 3;

/** Prior for the "Highest rated" sort: as if each trail already had 5 reviews averaging 4.2. */
export const RATING_PRIOR = { mean: 4.2, weight: 5 } as const;

/**
 * A rating that weighs few reviews towards the prior, so one 5-star review doesn't beat 200 at 4.6.
 * Unrated trails sort with no score (last).
 */
export function bayesian(avg: number | null | undefined, count: number, prior = RATING_PRIOR): number | undefined {
  if (avg == null || count <= 0) return undefined;
  return (prior.mean * prior.weight + avg * count) / (prior.weight + count);
}

/** Tags at least `min` reviewers added, most common first. Each inner array is one review's tags. */
export function communityTags(reviewTags: readonly (readonly string[])[], min = COMMUNITY_TAG_MIN): { tag: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const tags of reviewTags) for (const tag of new Set(tags)) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  return [...counts]
    .filter(([, n]) => n >= min)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([tag, count]) => ({ tag, count }));
}

/** Fewer live reviews than this and a trail has no AI review summary (SPEC > AI review summary). */
export const AI_SUMMARY_MIN_REVIEWS = 10;
