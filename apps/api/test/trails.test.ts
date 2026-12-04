import { apiTrailListSchema, apiTrailSchema } from "@trailaroo/core/api";
import { trailFile, trailPhotos } from "@trailaroo/core/trails";
import { type Database, importTrails, openDatabase, trails } from "@trailaroo/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app";

let database: Database;
let app: ReturnType<typeof createApp>;
const first = trailFile.trails[0];
if (!first) throw new Error("no trails");

beforeAll(async () => {
  database = await openDatabase("pglite://memory");
  await database.migrate();
  await importTrails(database.db, trailFile, trailPhotos);
  app = createApp({ db: database.db });
}, 60_000);
afterAll(() => database.close());

describe("GET /v1/trails", () => {
  it("lists every published trail with empty community data, cached for 5 minutes", async () => {
    const res = await app.request("/v1/trails");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("public, max-age=300");
    const body = apiTrailListSchema.parse(await res.json());
    expect(body.importedAt).toBe(trailFile.importedAt);
    expect(body.trails).toHaveLength(trailFile.trails.length);
    expect(body.trails.every((t) => t.rating.count === 0 && t.rating.avg === null && t.communityTags.length === 0)).toBe(true);
  });

  it("leaves out closed trails", async () => {
    await database.db.update(trails).set({ status: "closed" }).where(eq(trails.osmId, first.osmId));
    const body = apiTrailListSchema.parse(await (await app.request("/v1/trails")).json());
    expect(body.trails.some((t) => t.slug === first.slug)).toBe(false);
    expect((await app.request(`/v1/trails/${first.slug}`)).status).toBe(404);
    await database.db.update(trails).set({ status: "published" }).where(eq(trails.osmId, first.osmId));
  });
});

describe("GET /v1/trails/{slug}", () => {
  it("returns the imported record with its photos", async () => {
    const res = await app.request(`/v1/trails/${first.slug}`);
    expect(res.status).toBe(200);
    const body = apiTrailSchema.parse(await res.json());
    expect(body.name).toBe(first.name);
    expect(body.lengthM).toBe(first.lengthM);
    expect(body.photos).toEqual(trailPhotos[String(first.osmId)] ?? []);
  });

  it("applies accepted community edits and rounds the rating", async () => {
    await database.db.update(trails).set({ overrides: { description: "Written by a hiker." }, ratingAvg: 4.26, ratingCount: 3 }).where(eq(trails.osmId, first.osmId));
    const body = apiTrailSchema.parse(await (await app.request(`/v1/trails/${first.slug}`)).json());
    expect(body.description).toBe("Written by a hiker.");
    expect(body.rating).toEqual({ avg: 4.3, count: 3 });
  });

  it("answers 404 JSON for an unknown slug and 400 for a malformed one", async () => {
    const missing = await app.request("/v1/trails/no-such-trail");
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "not_found" });
    expect((await app.request("/v1/trails/Not_A_Slug")).status).toBe(400);
  });
});

describe("service routes", () => {
  it("reports health and serves the OpenAPI document", async () => {
    expect(await (await app.request("/health")).json()).toEqual({ ok: true, db: true });
    const doc = (await (await app.request("/v1/openapi.json")).json()) as { paths: Record<string, unknown> };
    expect(Object.keys(doc.paths)).toEqual(expect.arrayContaining(["/v1/trails", "/v1/trails/{slug}"]));
  });
});
