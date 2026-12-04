import { canModerate, HELD_FIRST, publishesInstantly } from "@trailaroo/core/trust";
import { aiUsage, and, type Db, eq, sql } from "@trailaroo/db";
import type { SessionUser } from "../auth/session";
import type { Reason, Screener, ScreenInput } from "./ai";
import { ruleReasons } from "./rules";

export type ScreenDeps = { db: Db; screener?: Screener; capUsd: number; now?: () => Date };
export type ScreenResult = { state: "live" | "pending"; reasons: (Reason | "new_member" | "ai_unavailable")[]; altText?: string };
export type Author = Pick<SessionUser, "trustLevel" | "role"> & { /** Contributions a moderator approved so far. */ approved: number };

export const monthOf = (d: Date) => d.toISOString().slice(0, 7);

/** Set aside before each call, so posts screened in parallel can't spend past the cap. Corrected to the real cost after. */
export const AI_ESTIMATE_USD = 0.002;

/** Reserves the estimate for one call if it fits under this month's cap (atomically); false once the cap is reached. */
export async function reserveAi(db: Db, month: string, capUsd: number): Promise<boolean> {
  await db.insert(aiUsage).values({ month }).onConflictDoNothing();
  const reserved = await db
    .update(aiUsage)
    .set({ usd: sql`${aiUsage.usd} + ${AI_ESTIMATE_USD}`, calls: sql`${aiUsage.calls} + 1`, updatedAt: sql`now()` })
    .where(and(eq(aiUsage.month, month), sql`${aiUsage.usd} + ${AI_ESTIMATE_USD} <= ${capUsd}`))
    .returning({ month: aiUsage.month });
  return reserved.length > 0;
}

/** Swaps the estimate for the real cost. A failed call keeps the estimate: it may still have been billed. */
export async function settleAi(db: Db, month: string, usd: number): Promise<void> {
  if (usd <= 0) return;
  await db
    .update(aiUsage)
    .set({ usd: sql`${aiUsage.usd} - ${AI_ESTIMATE_USD} + ${usd}`, updatedAt: sql`now()` })
    .where(eq(aiUsage.month, month));
}

/**
 * Decides whether a post goes live now or waits for a moderator (SPEC > Content pipeline):
 * - text rules first (links, spam phrases, phone numbers and emails);
 * - then Claude Haiku, while this month's spend is under the cap; it also suggests alt text for photos;
 * - anything flagged waits; an AI failure waits ("fail closed");
 * - a New member's first 3 posts wait; Members and above go live when nothing is flagged;
 * - a photo never goes live unchecked: with no AI (no key, cap spent) it waits for a person, unless that person
 *   is a steward or staff (they are the people who would check it);
 * - condition and water reports are safety information: a New member's go live (shown as unconfirmed) unless flagged.
 */
export async function screenPost(deps: ScreenDeps, input: ScreenInput, author: Author): Promise<ScreenResult> {
  const reasons: ScreenResult["reasons"] = ruleReasons(input.text);
  let altText: string | undefined;
  const month = monthOf(deps.now?.() ?? new Date());
  if (deps.screener && (await reserveAi(deps.db, month, deps.capUsd))) {
    const verdict = await deps.screener(input);
    await settleAi(deps.db, month, verdict.costUsd);
    altText = verdict.altText;
    if (verdict.verdict === "flag") reasons.push(...verdict.reasons);
    if (verdict.verdict === "error") reasons.push("ai_unavailable");
  } else if (input.imageWebpBase64 && !canModerate(author.role)) {
    reasons.push("ai_unavailable");
  }
  const held = !publishesInstantly(author.trustLevel as 0 | 1 | 2, author.role) && author.approved < HELD_FIRST;
  if (held && input.kind !== "condition") reasons.push("new_member");
  return { state: reasons.length ? "pending" : "live", reasons: [...new Set(reasons)], altText };
}
