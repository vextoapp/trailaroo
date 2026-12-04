import { readFileSync } from "node:fs";
import { type TrailFile, trailFileSchema, trailPhotosSchema } from "@trailaroo/core";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Database, openDatabase } from "../src/client";
import { importTrails } from "../src/import-trails";
import { trails, trailVersions } from "../src/schema";

const read = (p: string) => JSON.parse(readFileSync(new URL(`../../core/data/${p}`, import.meta.url), "utf8")) as unknown;
const file = trailFileSchema.parse(read("trails.json"));
const photos = trailPhotosSchema.parse(read("trail-photos.json"));
const small: TrailFile = { ...file, trails: file.trails.slice(0, 5) };

let database: Database;
beforeAll(async () => {
  database = await openDatabase(process.env.TEST_DATABASE_URL ?? "pglite://memory");
  await database.migrate();
  await database.db.execute(sql`TRUNCATE trail_versions, trails CASCADE`);
}, 60_000);
afterAll(() => database.close());

describe("importTrails", () => {
  it("imports every trail with PostGIS geometry", async () => {
    const r = await importTrails(database.db, file, photos);
    expect(r).toEqual({ added: file.trails.length, updated: 0, unchanged: 0, closed: 0 });
    const first = file.trails[0];
    if (!first) throw new Error("no trails");
    const [row] = await database.db
      .select({ slug: trails.slug, len: sql<number>`ST_Length(${trails.geom}::geography)`, srid: sql<number>`ST_SRID(${trails.start})` })
      .from(trails)
      .where(eq(trails.osmId, first.osmId));
    expect(row?.slug).toBe(first.slug);
    expect(row?.srid).toBe(4326);
    // Lines are simplified for display, so their length is close to, not exactly, the measured length.
    expect(Math.abs((row?.len ?? 0) - first.lengthM) / first.lengthM).toBeLessThan(0.05);
  }, 60_000);

  it("changes nothing on a second identical import", async () => {
    expect(await importTrails(database.db, file, photos)).toEqual({ added: 0, updated: 0, unchanged: file.trails.length, closed: 0 });
  }, 60_000);

  it("moves the import date when a rebuild changes no trail", async () => {
    const r = await importTrails(database.db, { ...file, importedAt: "2099-01-01" }, photos);
    expect(r.updated).toBe(0);
    const [row] = await database.db.select({ d: trails.importedAt }).from(trails).limit(1);
    expect(row?.d).toBe("2099-01-01");
    await importTrails(database.db, file, photos);
  }, 60_000);

  it("keeps community data, versions a changed trail and closes vanished ones", async () => {
    const first = small.trails[0];
    if (!first) throw new Error("no trails");
    await database.db.update(trails).set({ ratingAvg: 4.5, ratingCount: 2, overrides: { description: "Written by a hiker." } }).where(eq(trails.osmId, first.osmId));
    const changed: TrailFile = { ...small, trails: [{ ...first, name: `${first.name} (renamed)` }, ...small.trails.slice(1)] };
    const r = await importTrails(database.db, changed, photos);
    expect(r.updated).toBe(1);
    expect(r.closed).toBe(file.trails.length - small.trails.length);
    const [row] = await database.db.select().from(trails).where(eq(trails.osmId, first.osmId));
    expect(row?.data.name).toBe(`${first.name} (renamed)`);
    expect(row?.ratingAvg).toBe(4.5);
    expect(row?.overrides).toEqual({ description: "Written by a hiker." });
    const versions = await database.db.select().from(trailVersions).where(eq(trailVersions.trailId, first.id));
    expect(versions).toHaveLength(1);
    expect(versions[0]?.previous.data?.name).toBe(first.name);
    const [{ closed } = { closed: 0 }] = await database.db.select({ closed: sql<number>`count(*)::int` }).from(trails).where(eq(trails.status, "closed"));
    expect(closed).toBe(file.trails.length - small.trails.length);
  }, 60_000);

  it("reopens a closed trail that comes back", async () => {
    const r = await importTrails(database.db, file, photos);
    expect(r.updated).toBe(file.trails.length - small.trails.length + 1);
    const [{ open } = { open: 0 }] = await database.db.select({ open: sql<number>`count(*)::int` }).from(trails).where(eq(trails.status, "published"));
    expect(open).toBe(file.trails.length);
  }, 60_000);
});
