// Which AI checks posts and writes review summaries (SPEC > Decisions > AI checks): Cloudflare Workers AI (free tier)
// or Claude Haiku, whichever has its settings. Neither: no AI, posts wait for a person. Both: refused at start.
import Anthropic from "@anthropic-ai/sdk";
import { claudeSummariser, cloudflareSummariser, type Summariser } from "./jobs/summaries";
import { claudeScreener, cloudflareScreener, type Screener } from "./moderation/ai";

export type AiEnv = { ANTHROPIC_API_KEY?: string; CLOUDFLARE_AI_TOKEN?: string; CLOUDFLARE_ACCOUNT_ID?: string };
export type Ai = { screener: Screener; summariser: Summariser; provider: string } | undefined;

export function chooseAi(env: AiEnv): Ai {
  const cloudflare = env.CLOUDFLARE_AI_TOKEN || env.CLOUDFLARE_ACCOUNT_ID;
  if (cloudflare && env.ANTHROPIC_API_KEY) throw new Error("set either the Cloudflare AI settings or ANTHROPIC_API_KEY, not both");
  if (cloudflare) {
    if (!env.CLOUDFLARE_AI_TOKEN || !env.CLOUDFLARE_ACCOUNT_ID) throw new Error("Cloudflare AI needs both CLOUDFLARE_AI_TOKEN and CLOUDFLARE_ACCOUNT_ID");
    const cf = { token: env.CLOUDFLARE_AI_TOKEN, accountId: env.CLOUDFLARE_ACCOUNT_ID };
    return { screener: cloudflareScreener(cf), summariser: cloudflareSummariser(cf), provider: "Cloudflare Workers AI" };
  }
  if (env.ANTHROPIC_API_KEY) {
    const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
    return { screener: claudeScreener(client), summariser: claudeSummariser(client), provider: "Claude Haiku" };
  }
  return undefined;
}
