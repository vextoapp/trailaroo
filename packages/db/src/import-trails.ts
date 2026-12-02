import type { Trail, TrailFile, TrailPhotos } from "@trailaroo/core";
import { and, eq, ne, sql } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import type { Db } from "./client";
import { trails, trailVersions } from "./schema";

export type ImportResult = { added: number; updated: number; unchanged: number; closed: number };

const multiLine = (trail: Trail) =>
  sql`ST_SetSRID(ST_GeomFromGeoJSON(${JSON.stringify({ type: "MultiLineString", coordinates: trail.lines })}), 4326)`;
const point = (trail: Trail) => sql`ST_SetSRID(ST_MakePoint(${trail.start[0]}, ${trail.start[1]}), 4326)`;
/** jsonb reorders object keys, so compare with keys sorted. */
function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (!v || typeof v !== "object") return v;
  const entries = Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1));
  return Object.fromEntries(entries.map(([k, x]) => [k, canonical(x)]));
}
const same = (a: unknown, b: unknown) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

/**
 * Upserts the pipeline's trails.json into Postgres by OSM id, in one transaction.
 * The import owns `data`, `photos`, geometry and slug; ratings, community tags and overrides are never touched.
 * A changed trail keeps its old data in trail_versions. A trail that left the file is marked closed, not deleted.
 */
export async function importTrails(db: Db, file: TrailFile, photos: TrailPhotos): Promise<ImportResult> {
  const result: ImportResult = { added: 0, updated: 0, unchanged: 0, closed: 0 };
  await db.transaction(async (tx) => {
    const existing = new Map(
      (await tx.select({ id: trails.id, osmId: trails.osmId, data: trails.data, photos: trails.photos, status: trails.status }).from(trails)).map((r) => [r.osmId, r]),
    );
    const seen = new Set<number>();
    for (const trail of file.trails) {
      seen.add(trail.osmId);
      const trailPhotos = photos[String(trail.osmId)] ?? [];
      const row = existing.get(trail.osmId);
      const values = { slug: trail.slug, data: trail, photos: trailPhotos, geom: multiLine(trail), start: point(trail), importedAt: file.importedAt, status: "published" as const };
      if (!row) {
        await tx.insert(trails).values({ id: trail.id, osmId: trail.osmId, ...values });
        result.added++;
        continue;
      }
      const dataChanged = !same(row.data, trail);
      if (dataChanged || !same(row.photos, trailPhotos) || row.status !== "published") {
        if (dataChanged) await tx.insert(trailVersions).values({ id: uuidv7(), trailId: row.id, previous: { data: row.data }, reason: "osm-import" });
        await tx.update(trails).set({ ...values, updatedAt: sql`now()` }).where(eq(trails.id, row.id));
        result.updated++;
      } else {
        result.unchanged++;
      }
    }
    // A rebuild with no trail changes still moves the import date ("Data updated …" on trail pages).
    await tx.update(trails).set({ importedAt: file.importedAt }).where(and(eq(trails.status, "published"), ne(trails.importedAt, file.importedAt)));
    for (const row of existing.values()) {
      if (seen.has(row.osmId) || row.status === "closed") continue;
      await tx.update(trails).set({ status: "closed", updatedAt: sql`now()` }).where(eq(trails.id, row.id));
      result.closed++;
    }
  });
  return result;
}
