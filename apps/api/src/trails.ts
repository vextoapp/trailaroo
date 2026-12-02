import { type ApiTrail, apiTrailSchema } from "@trailaroo/core/api";
import { type Db, trails } from "@trailaroo/db";
import { and, asc, eq, max } from "@trailaroo/db";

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
const toApi = (r: Row): ApiTrail =>
  apiTrailSchema.parse({
  ...r.data,
  ...r.overrides,
  photos: r.photos,
  rating: { avg: r.ratingAvg === null ? null : Math.round(r.ratingAvg * 10) / 10, count: r.ratingCount },
  communityTags: r.communityTags,
  });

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
