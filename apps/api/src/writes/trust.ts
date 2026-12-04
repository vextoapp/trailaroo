import { type TrustLevel, trustLevel } from "@trailaroo/core/trust";
import { and, count, type Db, eq, reputationEvents, user } from "@trailaroo/db";

/** How many of this person's contributions a moderator approved (or that went live). */
export async function approvedCount(db: Db, userId: string): Promise<number> {
  return (await db.select({ n: count() }).from(reputationEvents).where(and(eq(reputationEvents.userId, userId), eq(reputationEvents.kind, "approved"))))[0]?.n ?? 0;
}

/** Recomputes a person's trust level from their account and reputation, saves it if it changed, and returns it. */
export async function refreshTrust(db: Db, userId: string, now = new Date()): Promise<TrustLevel> {
  const [u] = await db.select({ emailVerified: user.emailVerified, createdAt: user.createdAt, trustLevel: user.trustLevel }).from(user).where(eq(user.id, userId));
  if (!u) return 0;
  const tally = async (kind: "approved" | "upheld_report") =>
    (await db.select({ n: count() }).from(reputationEvents).where(and(eq(reputationEvents.userId, userId), eq(reputationEvents.kind, kind))))[0]?.n ?? 0;
  const level = trustLevel({
    emailVerified: u.emailVerified,
    accountAgeDays: (now.getTime() - u.createdAt.getTime()) / 86_400_000,
    approved: await tally("approved"),
    upheldReports: await tally("upheld_report"),
  });
  if (level !== u.trustLevel) await db.update(user).set({ trustLevel: level, updatedAt: now }).where(eq(user.id, userId));
  return level;
}
