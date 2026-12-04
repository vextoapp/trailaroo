import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { claudeScreener, SCREEN_MODEL } from "../src/moderation/ai";

type ParseArgs = Parameters<Anthropic["messages"]["parse"]>[0];
const fakeClient = (reply: (args: ParseArgs) => unknown) => ({ messages: { parse: async (args: ParseArgs) => reply(args) } }) as unknown as Pick<Anthropic, "messages">;
const usage = { input_tokens: 1000, output_tokens: 200 };

describe("claudeScreener", () => {
  it("asks claude-haiku-5-5 at low effort with the photo first, and prices the call", async () => {
    let seen: ParseArgs | undefined;
    const screen = claudeScreener(
      fakeClient((args) => {
        seen = args;
        return { stop_reason: "end_turn", usage, parsed_output: { verdict: "ok", reasons: [], altText: " Granite tors above snow gums " } };
      }),
    );
    const r = await screen({ kind: "photo", imageWebpBase64: "AAAA", trailName: "Gibraltar Peak" });
    expect(seen?.model).toBe(SCREEN_MODEL);
    expect(seen?.output_config?.effort).toBe("low");
    const content = seen?.messages[0]?.content;
    expect(Array.isArray(content) && content[0]?.type).toBe("image");
    expect(r).toEqual({ verdict: "ok", reasons: [], altText: "Granite tors above snow gums", costUsd: 1000 * 0.1e-6 + 200 * 0.5e-6 });
  });

  it("treats a refusal, an unparsed answer or an API error as an error (the post waits for a person)", async () => {
    expect((await claudeScreener(fakeClient(() => ({ stop_reason: "refusal", usage, parsed_output: null })))({ kind: "review", text: "x" })).verdict).toBe("error");
    expect((await claudeScreener(fakeClient(() => ({ stop_reason: "end_turn", usage, parsed_output: null })))({ kind: "review", text: "x" })).verdict).toBe("error");
    const failing = claudeScreener(
      fakeClient(() => {
        throw new Error("overloaded");
      }),
    );
    expect(await failing({ kind: "review", text: "x" })).toEqual({ verdict: "error", reasons: [], costUsd: 0 });
  });
});
