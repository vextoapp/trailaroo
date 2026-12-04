import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { type ApiPhoto, apiErrorSchema, apiPhotoSchema, apiUploadSchema } from "@trailaroo/core/api";
import { and, type Db, eq, inArray, isNull, PHOTO_LICENCES, photos, sql, trails } from "@trailaroo/db";
import exifr from "exifr";
import { bodyLimit } from "hono/body-limit";
import { v7 as uuidv7 } from "uuid";
import { type AppEnv, requireUser } from "../auth/session";
import type { Screener } from "../moderation/ai";
import { ruleReasons } from "../moderation/rules";
import { screenPost } from "../moderation/screen";
import { idempotent } from "../writes/idempotency";
import { rateLimit } from "../writes/rate-limit";
import { approvedCount } from "../writes/trust";
import { MAX_BYTES, originalKey, PhotoError, pendingKey, processPhoto, variantKey, WIDTHS } from "./process";
import { type PhotoStore, PhotosUnavailable } from "./storage";

export type PhotoDeps = { db: Db; store: PhotoStore; screener?: Screener; capUsd: number; serveLocalFiles: boolean };

const ERRORS: Record<PhotoError["code"], { status: 400 | 413 | 415; error: string }> = {
  too_large: { status: 413, error: "too_large" },
  too_many_pixels: { status: 413, error: "too_large" },
  unsupported_type: { status: 415, error: "unsupported_type" },
  unreadable: { status: 400, error: "unreadable" },
};

/** The public URLs of a live photo's copies. */
export const photoUrls = (store: PhotoStore, id: string) => ({ w400: store.publicUrl(variantKey(id, 400)), w960: store.publicUrl(variantKey(id, 960)), w1600: store.publicUrl(variantKey(id, 1600)) });

/** Live photos attached to these parents, for review and report responses. */
export async function livePhotosOf(db: Db, store: PhotoStore, parentType: "review" | "condition", parentIds: string[]): Promise<Map<string, ApiPhoto[]>> {
  const out = new Map<string, ApiPhoto[]>();
  if (!parentIds.length) return out;
  const rows = await db
    .select()
    .from(photos)
    .where(and(eq(photos.parentType, parentType), inArray(photos.parentId, parentIds), eq(photos.moderationState, "live"), isNull(photos.deletedAt)));
  for (const p of rows) {
    if (!p.parentId) continue;
    const list = out.get(p.parentId) ?? [];
    list.push({ id: p.id, width: p.width, height: p.height, alt: p.altText, license: p.license, placeholder: p.placeholder, urls: photoUrls(store, p.id) });
    out.set(p.parentId, list);
  }
  return out;
}

/**
 * Hides a photo again (its review is deleted, hidden or removed). Its public copies move back to private, so a
 * moderator can still see it and a restore can publish it again; a deleted photo's copies are removed for good.
 */
export async function withdrawPhoto(db: Db, store: PhotoStore, id: string, deleted = false): Promise<void> {
  for (const w of WIDTHS) {
    const bytes = deleted ? undefined : await store.get("public", variantKey(id, w));
    if (bytes) await store.put("private", pendingKey(id, w), bytes, "image/webp");
    await store.remove("public", variantKey(id, w));
  }
  if (deleted) {
    for (const w of WIDTHS) await store.remove("private", pendingKey(id, w));
    await db.update(photos).set({ deletedAt: sql`now()` }).where(eq(photos.id, id));
  }
}

/** Puts a checked photo's copies on the public CDN and marks it live (when its review goes live, or a moderator approves it). */
export async function releasePhoto(db: Db, store: PhotoStore, id: string): Promise<void> {
  for (const w of WIDTHS) {
    const bytes = await store.get("private", pendingKey(id, w));
    if (bytes) {
      await store.put("public", variantKey(id, w), bytes, "image/webp");
      await store.remove("private", pendingKey(id, w));
    }
  }
  await db.update(photos).set({ moderationState: "live" }).where(eq(photos.id, id));
}

const uploadRoute = createRoute({
  method: "post",
  path: "/v1/photos",
  summary: "Upload a photo (multipart: file, trailSlug, optional altText, license, pinToTrail)",
  request: {
    body: {
      content: {
        "multipart/form-data": {
          schema: z.object({
            file: z.file().openapi({ type: "string", format: "binary" }),
            trailSlug: z.string().regex(/^[a-z0-9-]+$/),
            altText: z.string().trim().max(250).optional(),
            license: z.enum(PHOTO_LICENCES).optional(),
            pinToTrail: z.enum(["1", "0"]).optional(),
          }),
        },
      },
    },
  },
  responses: {
    201: { description: "Stored, with its location and camera data removed from every public copy", content: { "application/json": { schema: apiUploadSchema } } },
    400: { description: "Not an image", content: { "application/json": { schema: apiErrorSchema } } },
    401: { description: "Not signed in", content: { "application/json": { schema: apiErrorSchema } } },
    404: { description: "No such trail", content: { "application/json": { schema: apiErrorSchema } } },
    413: { description: "Over 15 MB", content: { "application/json": { schema: apiErrorSchema } } },
    415: { description: "Not JPEG, PNG or WebP", content: { "application/json": { schema: apiErrorSchema } } },
    503: { description: "Photo uploads aren't set up on this server", content: { "application/json": { schema: apiErrorSchema } } },
  },
});

const patchRoute = createRoute({
  method: "patch",
  path: "/v1/photos/{id}",
  summary: "Change your photo's alt text, licence, or whether it's pinned to the trail",
  request: {
    params: z.object({ id: z.uuid() }),
    body: { content: { "application/json": { schema: z.object({ altText: z.string().trim().min(1).max(250).optional(), license: z.enum(PHOTO_LICENCES).optional(), pinToTrail: z.boolean().optional() }) } } },
  },
  responses: {
    200: { description: "Updated", content: { "application/json": { schema: z.object({ ok: z.literal(true), hasLocation: z.boolean() }) } } },
    404: { description: "No such photo of yours", content: { "application/json": { schema: apiErrorSchema } } },
  },
});

const deleteRoute = createRoute({
  method: "delete",
  path: "/v1/photos/{id}",
  summary: "Delete your photo",
  request: { params: z.object({ id: z.uuid() }) },
  responses: {
    200: { description: "Deleted", content: { "application/json": { schema: z.object({ ok: z.literal(true) }) } } },
    404: { description: "No such photo of yours", content: { "application/json": { schema: apiErrorSchema } } },
  },
});

const pointSql = (gps: [number, number]) => sql`ST_SetSRID(ST_MakePoint(${gps[0]}, ${gps[1]}), 4326)`;

export function photoRoutes({ db, store, screener, capUsd, serveLocalFiles }: PhotoDeps) {
  const app = new OpenAPIHono<AppEnv>({
    defaultHook: (result, c) => {
      if (!result.success) return c.json({ error: "invalid_request" }, 400);
    },
  });

  if (serveLocalFiles) {
    // Dev and tests only: on Railway the CDN serves the public bucket.
    app.get("/v1/photos/files/*", async (c) => {
      const key = c.req.path.slice("/v1/photos/files/".length);
      const bytes = await store.get("public", key).catch(() => undefined);
      if (!bytes) return c.json({ error: "not_found" }, 404);
      return c.body(bytes as Uint8Array<ArrayBuffer>, 200, { "Content-Type": "image/webp", "Cache-Control": "public, max-age=31536000, immutable" });
    });
  }

  // Refuse an oversized upload while it streams in (chunked uploads have no Content-Length), before anything else.
  app.use("/v1/photos", bodyLimit({ maxSize: MAX_BYTES + 64 * 1024, onError: (c) => c.json({ error: "too_large" }, 413) }));
  app.use("/v1/photos", requireUser, idempotent(db), rateLimit(db, "photo"));
  app.openapi(uploadRoute, async (c) => {
    const me = c.get("user");
    if (!me) return c.json({ error: "sign_in_required" }, 401);
    const form = c.req.valid("form");
    const [trail] = await db.select({ id: trails.id, name: sql<string>`${trails.data}->>'name'` }).from(trails).where(eq(trails.slug, form.trailSlug));
    if (!trail) return c.json({ error: "not_found" }, 404);
    const original = new Uint8Array(await form.file.arrayBuffer());
    let processed: Awaited<ReturnType<typeof processPhoto>>;
    try {
      processed = await processPhoto(original);
    } catch (error) {
      if (!(error instanceof PhotoError)) throw error;
      const { status, error: code } = ERRORS[error.code];
      return c.json({ error: code }, status);
    }
    const small = processed.variants[0]?.webp;
    const screened = await screenPost(
      { db, screener, capUsd },
      { kind: "photo", text: form.altText, imageWebpBase64: small?.toString("base64"), trailName: trail.name },
      { ...me, approved: await approvedCount(db, me.id) },
    );
    const id = uuidv7();
    try {
      await store.put("private", originalKey(id), original, form.file.type || "application/octet-stream");
    } catch (error) {
      if (error instanceof PhotosUnavailable) return c.json({ error: "photos_unavailable" }, 503);
      throw error;
    }
    // Every copy starts private. It goes public only when a live review shows it (releasePhoto), so a photo
    // that's picked and then removed, or attached to a review that waits, is never public.
    for (const v of processed.variants) await store.put("private", pendingKey(id, v.width), v.webp, "image/webp");
    const pin = form.pinToTrail === "1" && processed.gps;
    const altText = form.altText || screened.altText || "";
    await db.insert(photos).values({
      id,
      ownerId: me.id,
      trailId: trail.id,
      width: processed.width,
      height: processed.height,
      placeholder: processed.placeholder,
      altText,
      license: form.license ?? "CC-BY-SA-4.0",
      point: pin ? pointSql(processed.gps as [number, number]) : null,
      takenAt: pin ? (processed.takenAt ?? null) : null, // camera time only with the location the uploader chose to share
      moderationState: screened.state,
      moderationReasons: screened.reasons,
    });
    return c.json(
      {
        id,
        state: screened.state,
        altText,
        altSuggested: !form.altText && Boolean(screened.altText),
        width: processed.width,
        height: processed.height,
        placeholder: processed.placeholder,
        hasLocation: Boolean(pin),
        urls: undefined,
      },
      201,
    );
  });

  app.use("/v1/photos/:id", async (c, next) => (c.req.method === "GET" ? next() : requireUser(c, next)));
  app.use("/v1/photos/:id", async (c, next) => (c.req.method === "PATCH" ? idempotent(db)(c, next) : next()));
  app.openapi(patchRoute, async (c) => {
    const me = c.get("user");
    const { id } = c.req.valid("param");
    const input = c.req.valid("json");
    const own = and(eq(photos.id, id), eq(photos.ownerId, me?.id ?? ""), isNull(photos.deletedAt));
    const [photo] = await db.select({ id: photos.id, point: photos.point, state: photos.moderationState, parentId: photos.parentId }).from(photos).where(own);
    if (!photo) return c.json({ error: "not_found" }, 404);
    let point: ReturnType<typeof pointSql> | null | undefined;
    if (input.pinToTrail === false) point = null;
    if (input.pinToTrail === true) {
      const original = await store.get("private", originalKey(id));
      const gps = original ? await exifr.gps(original).catch(() => undefined) : undefined;
      point = gps && Number.isFinite(gps.longitude) && Number.isFinite(gps.latitude) ? pointSql([gps.longitude, gps.latitude]) : null;
    }
    // New alt text on a public photo is checked again; flagged text takes the photo back to the moderation queue.
    if (input.altText && photo.state === "live" && ruleReasons(input.altText).length) {
      for (const w of WIDTHS) {
        const bytes = await store.get("public", variantKey(id, w));
        if (bytes) await store.put("private", pendingKey(id, w), bytes, "image/webp");
        await store.remove("public", variantKey(id, w));
      }
      await db.update(photos).set({ moderationState: "pending", moderationReasons: ruleReasons(input.altText) }).where(own);
    }
    await db
      .update(photos)
      .set({ ...(input.altText ? { altText: input.altText } : {}), ...(input.license ? { license: input.license } : {}), ...(point !== undefined ? { point } : {}) })
      .where(own);
    const [after] = await db.select({ point: photos.point }).from(photos).where(eq(photos.id, id));
    return c.json({ ok: true as const, hasLocation: Boolean(after?.point) }, 200);
  });

  app.openapi(deleteRoute, async (c) => {
    const me = c.get("user");
    const { id } = c.req.valid("param");
    const [gone] = await db
      .update(photos)
      .set({ deletedAt: sql`now()` })
      .where(and(eq(photos.id, id), eq(photos.ownerId, me?.id ?? ""), isNull(photos.deletedAt)))
      .returning({ id: photos.id });
    if (!gone) return c.json({ error: "not_found" }, 404);
    for (const w of WIDTHS) {
      await store.remove("public", variantKey(id, w));
      await store.remove("private", pendingKey(id, w));
    }
    return c.json({ ok: true as const }, 200);
  });

  return app;
}

export { apiPhotoSchema };
