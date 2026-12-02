import { and, type Db, eq, idempotencyKeys, lt, sql } from "@trailaroo/db";
import { createMiddleware } from "hono/factory";
import type { AppEnv } from "../auth/session";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Status of a claimed key whose first request is still running. */
const IN_PROGRESS = 0;
/** A claim this old with no answer means the request died (a crash or restart); a retry may take it over. */
const STALE_CLAIM_S = 60;
/** Answers that mean "try again later", so they're never stored: the same key must be able to run again. */
const retryable = (status: number) => status === 429 || status === 409 || status >= 500;

/**
 * Every write carries an Idempotency-Key (a UUID from the app's outbox). The first request with a key runs;
 * a repeat gets the stored answer, so a double tap or an outbox replay never creates two items.
 * Keys are per person and kept 7 days (the sweep deletes older ones; the outbox never replays past 6 days).
 */
export const idempotent = (db: Db) =>
  createMiddleware<AppEnv>(async (c, next) => {
    const user = c.get("user");
    if (!user) return c.json({ error: "sign_in_required" }, 401);
    const key = c.req.header("idempotency-key") ?? "";
    if (!UUID.test(key)) return c.json({ error: "idempotency_key_required" }, 400);
    const where = and(eq(idempotencyKeys.userId, user.id), eq(idempotencyKeys.key, key));

    // Claim the key first, so two copies of the same request arriving together can't both run.
    let claimed =
      (
        await db
          .insert(idempotencyKeys)
          .values({ key, userId: user.id, method: c.req.method, path: c.req.path, status: IN_PROGRESS })
          .onConflictDoNothing()
          .returning({ key: idempotencyKeys.key })
      ).length > 0;
    if (!claimed) {
      // Take over a claim whose request died before answering.
      claimed =
        (
          await db
            .update(idempotencyKeys)
            .set({ createdAt: sql`now()` })
            .where(and(where, eq(idempotencyKeys.status, IN_PROGRESS), lt(idempotencyKeys.createdAt, sql`now() - make_interval(secs => ${STALE_CLAIM_S})`)))
            .returning({ key: idempotencyKeys.key })
        ).length > 0;
    }
    if (!claimed) {
      const [hit] = await db.select().from(idempotencyKeys).where(where);
      if (!hit) return c.json({ error: "try_again" }, 409);
      if (hit.method !== c.req.method || hit.path !== c.req.path) return c.json({ error: "idempotency_key_reused" }, 422);
      if (hit.status === IN_PROGRESS) return c.json({ error: "in_progress" }, 409);
      c.header("Idempotent-Replay", "true");
      if (hit.body === null || hit.body === undefined) return c.body(null, hit.status as 204);
      return c.json(hit.body, hit.status as 200);
    }

    try {
      await next();
    } catch (error) {
      await db.delete(idempotencyKeys).where(where);
      throw error;
    }
    if (retryable(c.res.status)) {
      await db.delete(idempotencyKeys).where(where);
      return;
    }
    const body: unknown = await c.res
      .clone()
      .json()
      .catch(() => null);
    await db.update(idempotencyKeys).set({ status: c.res.status, body }).where(where);
  });
