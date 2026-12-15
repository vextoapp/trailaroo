import type { ErrorEvent } from "@sentry/nextjs";
import { describe, expect, it } from "vitest";
import { scrubEvent } from "./sentry";

describe("scrubEvent", () => {
  it("drops query strings, fragments and breadcrumbs", () => {
    const event = scrubEvent({
      type: undefined,
      request: { url: "https://trailaroo.com/explore?lat=-35.3&lng=149.1#map", query_string: "lat=-35.3" },
      breadcrumbs: [{ message: "clicked" }],
    } as ErrorEvent);
    expect(event.request?.url).toBe("https://trailaroo.com/explore");
    expect(event.request?.query_string).toBeUndefined();
    expect(event.breadcrumbs).toBeUndefined();
  });

  it("removes SyntaxError messages, which can quote stored data", () => {
    const event = scrubEvent({
      type: undefined,
      exception: { values: [{ type: "SyntaxError", value: 'Unexpected token in JSON at "my secret"' }, { type: "React ErrorBoundary SyntaxError", value: 'Unexpected token in JSON at "my secret"' }, { type: "TypeError", value: "x is undefined" }] },
    } as ErrorEvent);
    expect(event.exception?.values?.map((v) => v.value)).toEqual(["SyntaxError (message removed)", "SyntaxError (message removed)", "x is undefined"]);
  });

  it("drops event details, the timezone and the language", () => {
    const event = scrubEvent({
      type: undefined,
      extra: { arguments: [{ type: "click", target: 'button[aria-label="Delete my hike"]' }] },
      contexts: { culture: { timezone: "Australia/Sydney", locale: "en-AU" }, react: { version: "19" } },
    } as ErrorEvent);
    expect(event.extra).toBeUndefined();
    expect(event.contexts).toEqual({ react: { version: "19" } });
  });
});
