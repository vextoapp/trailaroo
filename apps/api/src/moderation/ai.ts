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

Do not flag honest negative reviews, strong opinions, mild swearing, mentions of hazards, or photos of hikers seen from a distance. When unsure, answer ok: a person reviews new members' posts anyway.

For a photo, also write alt text: one plain sentence (under 120 characters) describing what a blind hiker would want to know about the photo. No "image of". For text-only posts, alt text is an empty string.`;

/** A screener backed by Claude Haiku. `client` is injectable for tests. */
export function claudeScreener(client: Pick<Anthropic, "messages">): Screener {
  return async (input) => {
    const content: Anthropic.ContentBlockParam[] = [];
    if (input.imageWebpBase64) content.push({ type: "image", source: { type: "base64", media_type: "image/webp", data: input.imageWebpBase64 } });
    content.push({
      type: "text",
      text: [`Post type: ${input.kind}`, input.trailName && `Trail: ${input.trailName}`, input.text ? `Text:\n<post>\n${input.text}\n</post>` : "Text: (none)"].filter(Boolean).join("\n"),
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
