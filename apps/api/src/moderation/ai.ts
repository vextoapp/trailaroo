// Automatic content checks with Claude Haiku (SPEC > Decisions > AI checks on community posts, 2 Dec 2026).
// One call per post: is it spam, abusive, unsafe or private, and (for a photo) a suggested alt text.
// Fails closed: any error, refusal or unparseable answer means "a person checks it", never "publish".
import type Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";

export const SCREEN_MODEL = "claude-haiku-5-5";
/** US$ per token for claude-haiku-5-5 (prompts under 100K tokens): $0.10 / $0.50 per million. */
const PRICE = { input: 0.1 / 1_000_000, output: 0.5 / 1_000_000 } as const;

export const REASONS = ["spam", "abuse", "hate", "sexual", "violence", "private_info", "off_topic", "unsafe_advice", "person_identifiable"] as const;
export type Reason = (typeof REASONS)[number];

const verdictSchema = z.object({
  verdict: z.enum(["ok", "flag"]),
  reasons: z.array(z.enum(REASONS)),
  /** One plain sentence describing the photo for screen-reader users; empty when there's no photo. */
  altText: z.string(),
});

export type Screening = { verdict: "ok" | "flag" | "error"; reasons: Reason[]; altText?: string; costUsd: number };
export type ScreenInput = { kind: "review" | "photo" | "condition" | "description" | "list"; text?: string; imageWebpBase64?: string; trailName?: string };
export type Screener = (input: ScreenInput) => Promise<Screening>;

const SYSTEM = `You check posts on a free community hiking app before they are published. Hikers post trail reviews, trail photos, condition reports (mud, closures, fallen trees), water reports and trail descriptions.

Flag a post when it is: spam or advertising; abusive, harassing or hateful; sexual; graphic violence; sharing someone's private information (phone numbers, home addresses, licence plates, full names of private people); clearly not about a trail or the outdoors; advice that could get someone hurt (for example telling people to ignore a closure or a fire ban); or, for photos, a close, clearly identifiable face of someone who may not have agreed to be posted.

Do not flag honest negative reviews, strong opinions, mild swearing, mentions of hazards, or photos of hikers seen from a distance. When unsure whether something breaks these rules, answer ok.

For a photo, also write alt text: one plain sentence (under 120 characters) describing what a blind hiker would want to know about the photo. No "image of". For text-only posts, alt text is an empty string.`;

/** The post as the model reads it, after the photo (the same for every provider). */
const postText = (input: ScreenInput) =>
  [`Post type: ${input.kind}`, input.trailName && `Trail: ${input.trailName}`, input.text ? `Text:\n<post>\n${input.text}\n</post>` : "Text: (none)"].filter(Boolean).join("\n");

/** A screener backed by Claude Haiku. `client` is injectable for tests. */
export function claudeScreener(client: Pick<Anthropic, "messages">): Screener {
  return async (input) => {
    const content: Anthropic.ContentBlockParam[] = [];
    if (input.imageWebpBase64) content.push({ type: "image", source: { type: "base64", media_type: "image/webp", data: input.imageWebpBase64 } });
    content.push({
      type: "text",
      text: postText(input),
    });
    try {
      const response = await client.messages.parse({
        model: SCREEN_MODEL,
        max_tokens: 1024,
        system: SYSTEM,
        output_config: { effort: "low", format: zodOutputFormat(verdictSchema) },
        messages: [{ role: "user", content }],
      });
      const costUsd = response.usage.input_tokens * PRICE.input + response.usage.output_tokens * PRICE.output;
      const parsed = response.parsed_output;
      if (response.stop_reason === "refusal" || !parsed) return { verdict: "error", reasons: [], costUsd };
      return { verdict: parsed.verdict, reasons: parsed.reasons, altText: parsed.altText.trim() || undefined, costUsd };
    } catch (error) {
      console.error(`ai screen failed: ${error instanceof Error ? error.message : String(error)}`);
      return { verdict: "error", reasons: [], costUsd: 0 };
    }
  };
}

// Cloudflare Workers AI (SPEC > Decisions > AI checks, 5 Dec 2026): free up to 10,000 neurons a day, then calls fail
// (on the free plan), which the callers already treat as "a person checks it".
export const CLOUDFLARE_MODEL = "@cf/meta/llama-4-scout-17b-16e-instruct";
/** US$ per token for Llama 4 Scout at Workers Paid rates, so the monthly cap still means something if the plan changes. */
const CF_PRICE = { input: 0.27 / 1_000_000, output: 0.85 / 1_000_000 } as const;
const CF_TIMEOUT_MS = 30_000;

export type CloudflareAi = { accountId: string; token: string; fetch?: typeof fetch };
type ChatContent = string | ({ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } })[];

const chatReplySchema = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string().nullable() }) })).min(1),
  usage: z.object({ prompt_tokens: z.number(), completion_tokens: z.number() }).optional(),
});

/**
 * One chat call on Workers AI's OpenAI-compatible endpoint with a JSON-schema answer, parsed with `schema`.
 * Throws when nothing was answered (HTTP error, timeout, JSON mode not met). An answer that isn't JSON or doesn't fit
 * `schema` gives `value: undefined` with its real cost, so the monthly cap counts what was spent.
 */
export async function cloudflareChat<T>(cf: CloudflareAi, system: string, user: ChatContent, schema: z.ZodType<T>, name: string): Promise<{ value?: T; costUsd: number }> {
  const res = await (cf.fetch ?? fetch)(`https://api.cloudflare.com/client/v4/accounts/${cf.accountId}/ai/v1/chat/completions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${cf.token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: CLOUDFLARE_MODEL,
      max_tokens: 512,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      response_format: { type: "json_schema", json_schema: { name, schema: z.toJSONSchema(schema) } },
    }),
    signal: AbortSignal.timeout(CF_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Workers AI HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const reply = chatReplySchema.parse(await res.json());
  const costUsd = reply.usage ? reply.usage.prompt_tokens * CF_PRICE.input + reply.usage.completion_tokens * CF_PRICE.output : 0;
  try {
    return { value: schema.parse(JSON.parse(reply.choices[0]?.message.content ?? "")), costUsd };
  } catch (error) {
    console.error(`Workers AI answer rejected: ${error instanceof Error ? error.message.slice(0, 200) : String(error)}`);
    return { costUsd };
  }
}

/** Llama lists reasons without end unless the schema caps them (seen live: 15 repeated reasons, then a timeout on a photo). */
const cfVerdictSchema = verdictSchema.extend({ reasons: z.array(z.enum(REASONS)).max(3) });
/** Llama picks reasons by their order in the list unless each is spelled out (seen live: a fire-ban post as "sexual"). */
const CF_SYSTEM = `${SYSTEM}

When you flag, give only the reasons that apply (usually one): spam = advertising or spam; abuse = insults or harassment;
hate = hate speech; sexual = sexual content; violence = graphic violence; private_info = someone's private details;
off_topic = not about a trail or the outdoors; unsafe_advice = advice that could get someone hurt, such as ignoring a
closure or a fire ban; person_identifiable = a close, identifiable face in a photo. When the verdict is ok, reasons is empty.`;

/** A screener backed by Llama 4 Scout on Cloudflare Workers AI. Same prompt, reasons and fail-closed rule as Claude's. */
export function cloudflareScreener(cf: CloudflareAi): Screener {
  return async (input) => {
    const content: ChatContent = [];
    if (input.imageWebpBase64) content.push({ type: "image_url", image_url: { url: `data:image/webp;base64,${input.imageWebpBase64}` } });
    content.push({
      type: "text",
      text: postText(input),
    });
    try {
      const { value, costUsd } = await cloudflareChat(cf, CF_SYSTEM, content, cfVerdictSchema, "verdict");
      if (!value) return { verdict: "error", reasons: [], costUsd };
      return { verdict: value.verdict, reasons: [...new Set(value.reasons)], altText: value.altText.trim() || undefined, costUsd };
    } catch (error) {
      console.error(`ai screen failed: ${error instanceof Error ? error.message : String(error)}`);
      return { verdict: "error", reasons: [], costUsd: 0 };
    }
  };
}
