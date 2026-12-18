import { publishesInstantly } from "@trailaroo/core/trust";
import { and, count, type Db, eq, gt, rateEvents, sql } from "@trailaroo/db";
import { createMiddleware } from "hono/factory";
import { v7 as uuidv7 } from "uuid";
import type { AppEnv } from "../auth/session";

export type WriteKind = "review" | "photo" | "report" | "list" | "edit" | "condition" | "vote" | "activity";

/** Writes per hour by kind. New accounts get half (SPEC: "rate limits and new-account limits"). */
export const PER_HOUR: Record<WriteKind, number> = { review: 10, photo: 20, report: 20, list: 60, edit: 10, condition: 20, vote: 60, activity: 240 };

/** Refuses a write past the hourly limit with 429 and Retry-After; counts it otherwise. Put after `idempotent`, so replays don't count. */
export const rateLimit = (db: Db, kind: WriteKind) =>
  createMiddleware<AppEnv>(async (c, next) => {
    const user = c.get("user");
    if (!user) return c.json({ error: "sign_in_required" }, 401);
    const limit = publishesInstantly(user.trustLevel as 0 | 1 | 2, user.role) ? PER_HOUR[kind] : Math.ceil(PER_HOUR[kind] / 2);
    // Count and record under a per-person lock, so writes sent in parallel can't all slip under the limit.
    const allowed = await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`rate:${user.id}:${kind}`}))`);
      const [row] = await tx
        .select({ n: count() })
        .from(rateEvents)
        .where(and(eq(rateEvents.userId, user.id), eq(rateEvents.kind, kind), gt(rateEvents.createdAt, sql`now() - interval '1 hour'`)));
      if ((row?.n ?? 0) >= limit) return false;
      await tx.insert(rateEvents).values({ id: uuidv7(), userId: user.id, kind });
      return true;
    });
    if (!allowed) {
      c.header("Retry-After", "3600");
      return c.json({ error: "too_many_requests" }, 429);
    }
    await next();
  });
