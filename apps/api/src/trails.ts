import { type ApiTrail, apiTrailSchema } from "@trailaroo/core/api";
import { and, asc, type Db, eq, max, or, sql, trails } from "@trailaroo/db";

const columns = {
  data: trails.data,
  photos: trails.photos,
  ratingAvg: trails.ratingAvg,
  ratingCount: trails.ratingCount,
  communityTags: trails.communityTags,
  overrides: trails.overrides,
};
type Row = Pick<typeof trails.$inferSelect, keyof typeof columns>;

/** The imported record with accepted community edits on top, plus ratings and community tags. Checked with Zod on the way out. */
const toApi = (r: Row): ApiTrail => {
  const { descriptionBy, descriptionSuggestion: descriptionId, ...overrides } = r.overrides;
  return apiTrailSchema.parse({
    ...r.data,
    ...overrides,
    descriptionBy,
    descriptionId,
    photos: r.photos,
    rating: { avg: r.ratingAvg === null ? null : Math.round(r.ratingAvg * 10) / 10, count: r.ratingCount },
    communityTags: r.communityTags,
  });
};

export async function listTrails(db: Db): Promise<{ importedAt: string; trails: ApiTrail[] }> {
  const rows = await db.select(columns).from(trails).where(eq(trails.status, "published")).orderBy(asc(trails.slug));
  const [latest] = await db.select({ importedAt: max(trails.importedAt) }).from(trails);
  return { importedAt: latest?.importedAt ?? "1970-01-01", trails: rows.map(toApi) };
}

export async function getTrail(db: Db, slug: string): Promise<ApiTrail | undefined> {
  const [row] = await db
    .select(columns)
    .from(trails)
    .where(and(eq(trails.slug, slug), eq(trails.status, "published")));
  return row && toApi(row);
}

/** Ratings and community tags of every trail that has any: small, so Explore can fetch it fresh on each visit. */
export async function listRatings(db: Db): Promise<{ slug: string; avg: number | null; count: number; tags: string[] }[]> {
  const rows = await db
    .select({ slug: trails.slug, avg: trails.ratingAvg, count: trails.ratingCount, tags: trails.communityTags })
    .from(trails)
    .where(and(eq(trails.status, "published"), or(sql`${trails.ratingCount} > 0`, sql`jsonb_array_length(${trails.communityTags}) > 0`)));
  return rows.map((r) => ({ slug: r.slug, avg: r.avg === null ? null : Math.round(r.avg * 10) / 10, count: r.count, tags: r.tags.map((t) => t.tag) }));
}
