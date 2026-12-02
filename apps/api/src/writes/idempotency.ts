import { and, type Db, eq, idempotencyKeys } from "@trailaroo/db";
import { createMiddleware } from "hono/factory";
import type { AppEnv } from "../auth/session";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Status of a claimed key whose first request is still running. */
const IN_PROGRESS = 0;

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
    const claimed = await db
      .insert(idempotencyKeys)
      .values({ key, userId: user.id, method: c.req.method, path: c.req.path, status: IN_PROGRESS })
      .onConflictDoNothing()
      .returning({ key: idempotencyKeys.key });
    if (claimed.length === 0) {
      const [hit] = await db.select().from(idempotencyKeys).where(where);
      if (!hit) return c.json({ error: "try_again" }, 409);
      if (hit.method !== c.req.method || hit.path !== c.req.path) return c.json({ error: "idempotency_key_reused" }, 422);
      if (hit.status === IN_PROGRESS) return c.json({ error: "in_progress" }, 409);
      c.header("Idempotent-Replay", "true");
      return c.json(hit.body ?? null, hit.status as 200);
    }

    try {
      await next();
    } catch (error) {
      await db.delete(idempotencyKeys).where(where);
      throw error;
    }
    if (c.res.status >= 500) {
      await db.delete(idempotencyKeys).where(where); // a server failure may be retried with the same key
      return;
    }
    const body: unknown = await c.res
      .clone()
      .json()
      .catch(() => null);
    await db.update(idempotencyKeys).set({ status: c.res.status, body }).where(where);
  });
