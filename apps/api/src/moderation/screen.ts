import { publishesInstantly } from "@trailaroo/core/trust";
import { aiUsage, type Db, eq, sql } from "@trailaroo/db";
import type { SessionUser } from "../auth/session";
import type { Reason, Screener, ScreenInput } from "./ai";
import { ruleReasons } from "./rules";

export type ScreenDeps = { db: Db; screener?: Screener; capUsd: number; now?: () => Date };
export type ScreenResult = { state: "live" | "pending"; reasons: (Reason | "new_member" | "ai_unavailable")[]; altText?: string };

const monthOf = (d: Date) => d.toISOString().slice(0, 7);

/** True when this month's AI spend is under the cap (and counts this call), false when the cap is reached. */
async function reserveAi(db: Db, month: string, capUsd: number): Promise<boolean> {
  await db.insert(aiUsage).values({ month }).onConflictDoNothing();
  const [row] = await db.select({ usd: aiUsage.usd }).from(aiUsage).where(eq(aiUsage.month, month));
  return (row?.usd ?? 0) < capUsd;
}

async function chargeAi(db: Db, month: string, usd: number): Promise<void> {
  await db
    .update(aiUsage)
    .set({ usd: sql`${aiUsage.usd} + ${usd}`, calls: sql`${aiUsage.calls} + 1`, updatedAt: sql`now()` })
    .where(eq(aiUsage.month, month));
}

/**
 * Decides whether a post goes live now or waits for a moderator (SPEC > Content pipeline):
 * - text rules first (links, spam phrases, phone numbers and emails);
 * - then Claude Haiku, while this month's spend is under the cap; it also suggests alt text for photos;
 * - anything flagged waits; an AI failure waits ("fail closed");
 * - New members' posts always wait; Members and above go live when nothing is flagged, with or without AI.
 */
export async function screenPost(deps: ScreenDeps, input: ScreenInput, author: Pick<SessionUser, "trustLevel" | "role">): Promise<ScreenResult> {
  const reasons: ScreenResult["reasons"] = ruleReasons(input.text);
  let altText: string | undefined;
  const month = monthOf(deps.now?.() ?? new Date());
  if (deps.screener && (await reserveAi(deps.db, month, deps.capUsd))) {
    const verdict = await deps.screener(input);
    await chargeAi(deps.db, month, verdict.costUsd);
    altText = verdict.altText;
    if (verdict.verdict === "flag") reasons.push(...verdict.reasons);
    if (verdict.verdict === "error") reasons.push("ai_unavailable");
  }
  if (!publishesInstantly(author.trustLevel as 0 | 1 | 2, author.role)) reasons.push("new_member");
  return { state: reasons.length ? "pending" : "live", reasons: [...new Set(reasons)], altText };
}
