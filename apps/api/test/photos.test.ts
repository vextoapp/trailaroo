import { readFileSync } from "node:fs";
import { apiReviewListSchema, apiUploadSchema } from "@trailaroo/core/api";
import { trailFile } from "@trailaroo/core/trails";
import { eq, photos } from "@trailaroo/db";
import exifr from "exifr";
import sharp from "sharp";
import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Screener } from "../src/moderation/ai";
import { releasePhoto } from "../src/photos/routes";
import { browser, signIn, testApi } from "./helpers";

const gpsJpeg = readFileSync(new URL("./fixtures/gps.jpg", import.meta.url));
const slug = trailFile.trails[0]?.slug ?? "";
const ok: Screener = async () => ({ verdict: "ok", reasons: [], altText: "Granite tors above snow gums", costUsd: 0.0005 });
let api: Awaited<ReturnType<typeof testApi>>;
let staff = "";
let newbie = "";
beforeAll(async () => {
  api = await testApi({ STAFF_EMAILS: "photostaff@example.com" }, ok);
  staff = await signIn(api, "photostaff@example.com", "192.0.2.60");
  newbie = await signIn(api, "photonew@example.com", "192.0.2.61");
}, 60_000);
afterAll(() => api.database.close());

function upload(cookie: string, bytes: Uint8Array = gpsJpeg, fields: Record<string, string> = {}, type = "image/jpeg") {
  const form = new FormData();
  form.set("file", new File([bytes], "photo.jpg", { type }));
  form.set("trailSlug", slug);
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  return api.app.request("/v1/photos", { method: "POST", headers: { cookie, Origin: "http://localhost:3000", "Idempotency-Key": uuidv7() }, body: form });
}
const uploaded = async (r: Response) => apiUploadSchema.parse(await r.json());
const fileAt = async (url: string) => new Uint8Array(await (await api.app.request(url)).arrayBuffer());

describe("photo uploads", () => {
  it("passes a staff photo's checks with an AI alt text, but keeps it private until a live review shows it", async () => {
    const res = await upload(staff);
    expect(res.status).toBe(201);
    const p = await uploaded(res);
    expect(p).toMatchObject({ state: "live", altText: "Granite tors above snow gums", altSuggested: true, hasLocation: false, width: 1600 });
    expect(p.urls).toBeUndefined();
    expect(await api.store.get("public", `photos/${p.id}/960.webp`)).toBeUndefined();
    const [row] = await api.database.db.select({ point: photos.point, takenAt: photos.takenAt }).from(photos).where(eq(photos.id, p.id));
    expect(row).toEqual({ point: null, takenAt: null }); // location and camera time dropped unless pinned
  });

  it("refuses images over 40 megapixels before decoding them, and bodies over 15 MB while they stream", async () => {
    const huge = await sharp({ create: { width: 8000, height: 6000, channels: 3, background: "#000" } }).png({ compressionLevel: 9 }).toBuffer();
    expect((await upload(staff, huge, {}, "image/png")).status).toBe(413);
    const big = new Uint8Array(16 * 1024 * 1024);
    expect((await upload(staff, big)).status).toBe(413);
  });

  it("keeps the location only when the uploader pins the photo to the trail, and can unpin it", async () => {
    const p = await uploaded(await upload(staff, gpsJpeg, { pinToTrail: "1" }));
    expect(p.hasLocation).toBe(true);
    const unpin = await api.app.request(`/v1/photos/${p.id}`, { method: "PATCH", headers: browser({ cookie: staff, "Idempotency-Key": uuidv7() }), body: JSON.stringify({ pinToTrail: false }) });
    expect(await unpin.json()).toEqual({ ok: true, hasLocation: false });
  });

  it("holds a new member's photo privately: no public copy until a moderator releases it", async () => {
    const p = await uploaded(await upload(newbie));
    expect(p.state).toBe("pending");
    expect(p.urls).toBeUndefined();
    expect(await api.store.get("public", `photos/${p.id}/960.webp`)).toBeUndefined();
    await releasePhoto(api.database.db, api.store, p.id);
    expect(await api.store.get("public", `photos/${p.id}/960.webp`)).toBeDefined();
    expect(await api.store.get("private", `pending/${p.id}/960.webp`)).toBeUndefined();
  });

  it("refuses non-images and formats other than JPEG, PNG and WebP", async () => {
    expect((await upload(staff, new TextEncoder().encode("hello"))).status).toBe(400);
    const gif = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#fff" } }).gif().toBuffer();
    expect((await upload(staff, gif, {}, "image/gif")).status).toBe(415);
  });

  it("needs a session", async () => {
    expect((await upload("")).status).toBe(401);
  });
});

describe("photos on reviews", () => {
  it("attaches your photos to a review, puts them on the CDN without location or camera data, and removes them with the review", async () => {
    const p = await uploaded(await upload(staff));
    const res = await api.app.request(`/v1/trails/${slug}/reviews`, {
      method: "POST",
      headers: browser({ cookie: staff, "Idempotency-Key": uuidv7() }),
      body: JSON.stringify({ rating: 5, body: "Photos!", photoIds: [p.id] }),
    });
    expect(res.status).toBe(201);
    const list = apiReviewListSchema.parse(await (await api.app.request(`/v1/trails/${slug}/reviews`)).json());
    const review = list.reviews.find((r) => r.body === "Photos!");
    expect(review?.photos).toMatchObject([{ id: p.id, alt: "Granite tors above snow gums", license: "CC-BY-SA-4.0" }]);
    const copy = await fileAt(review?.photos[0]?.urls.w960 ?? "");
    expect((await sharp(copy).metadata()).format).toBe("webp");
    expect(await exifr.gps(copy).catch(() => undefined)).toBeUndefined();
    expect(Buffer.from(copy).toString("latin1")).not.toContain("TestCam");

    const del = await api.app.request(`/v1/reviews/${review?.id}`, { method: "DELETE", headers: browser({ cookie: staff }) });
    expect(del.status).toBe(200);
    expect(await api.store.get("public", `photos/${p.id}/960.webp`)).toBeUndefined();
  });

  it("keeps a photo private when its review waits for a moderator", async () => {
    const p = await uploaded(await upload(newbie));
    await api.database.db.update(photos).set({ altText: "Path" }).where(eq(photos.id, p.id));
    const res = await api.app.request(`/v1/trails/${slug}/reviews`, { method: "POST", headers: browser({ cookie: newbie, "Idempotency-Key": uuidv7() }), body: JSON.stringify({ rating: 3, hikedOn: "2026-06-01", photoIds: [p.id] }) });
    expect(res.status).toBe(201);
    expect(await api.store.get("public", `photos/${p.id}/960.webp`)).toBeUndefined();
  });

  it("refuses someone else's photo, a photo used twice, and a photo with no alt text", async () => {
    const theirs = await uploaded(await upload(newbie));
    const post = (cookie: string, photoIds: string[], hikedOn: string) =>
      api.app.request(`/v1/trails/${slug}/reviews`, { method: "POST", headers: browser({ cookie, "Idempotency-Key": uuidv7() }), body: JSON.stringify({ rating: 4, hikedOn, photoIds }) });
    expect(await (await post(staff, [theirs.id], "2026-05-01")).json()).toEqual({ error: "invalid_photos" });
    const used = await uploaded(await upload(staff));
    expect((await post(staff, [used.id], "2026-05-02")).status).toBe(201);
    expect(await (await post(staff, [used.id], "2026-05-03")).json()).toEqual({ error: "invalid_photos" });
    await api.database.db.update(photos).set({ altText: "" }).where(eq(photos.id, theirs.id));
    expect(await (await post(newbie, [theirs.id], "2026-05-04")).json()).toEqual({ error: "alt_text_required" });
  });
});
