import * as Sentry from "@sentry/node";
import { sql } from "@trailaroo/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { scrubEvent, startSentry } from "../src/sentry";
import { browser, testApi } from "./helpers";

/** Everything the SDK would have sent, as the raw text on the wire. */
const sent: string[] = [];
const events = async () => {
  await Sentry.flush(2000);
  return sent.filter((body) => body.includes('"type":"event"'));
};

const EMAIL = "private.person@example.com";
const post = (path: string, body: unknown) => [`${path}?token=secret-token`, { method: "POST", headers: browser({ "x-forwarded-for": "203.0.113.77", cookie: "ta.x=secret-cookie" }), body: JSON.stringify(body) }] as const;

describe("error reports", () => {
  let api: Awaited<ReturnType<typeof testApi>>;
  beforeAll(async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    api = await testApi();
    startSentry("https://key@example.ingest.de.sentry.io/1", "api", (options) =>
      Sentry.createTransport(options, async (request) => {
        sent.push(typeof request.body === "string" ? request.body : new TextDecoder().decode(request.body));
        return { statusCode: 200 };
      }),
    );
  }, 60_000);
  beforeEach(() => void sent.splice(0));
  afterAll(async () => {
    await Sentry.close();
    vi.restoreAllMocks();
    await api.database.close();
  });

  it("sends nothing for refusals: not found, invalid input, wrong code", async () => {
    expect((await api.app.request("/v1/trails/no-such-trail")).status).toBe(404);
    expect((await api.app.request(...post("/v1/auth/email", { email: "nope" }))).status).toBe(400);
    expect((await api.app.request(...post("/api/auth/sign-in/email-otp", { email: EMAIL, otp: "000000" }))).status).toBe(400);
    expect(await events()).toEqual([]);
  });

  it.each([
    ["our own route", "/v1/auth/email", { email: EMAIL }, "/v1/auth/email"],
    ["a Better Auth route", "/api/auth/sign-in/email-otp", { email: EMAIL, otp: "123456" }, "/api/auth/*"],
  ])("reports a database failure in %s once, with nothing personal in it", async (_name, path, body, route) => {
    await api.database.db.execute(sql`alter table verification rename to verification_gone`);
    try {
      expect((await api.app.request(...post(path, body))).status).toBe(500);
    } finally {
      await api.database.db.execute(sql`alter table verification_gone rename to verification`);
    }
    const [event, ...more] = await events();
    expect(more).toEqual([]);
    expect(event).toContain("Failed query");
    expect(event).toContain(`"route":"${route}"`);
    expect(event).toContain('"service":"api"');
    for (const secret of ["private.person", "203.0.113.77", "secret-token", "secret-cookie", "params:"]) expect(event).not.toContain(secret);
  });
});

describe("scrubEvent", () => {
  const scrub = (type: string, value: string) => scrubEvent({ type: undefined, exception: { values: [{ type, value }] } }).exception?.values?.[0]?.value;

  it("keeps the useful part of a message and drops the personal part", () => {
    expect(scrub("Error", "Failed query: select $1\nparams: a@b.co,\nmore")).toBe("Failed query: select $1");
    expect(scrub("error", 'invalid input syntax for type uuid: "someone\'s text"')).toBe("invalid input syntax for type uuid: [removed]");
    expect(scrub("Error", "GET https://x.test/verify?token=abc failed for a.b@c.co")).toBe("GET https://x.test/verify failed for [email]");
    expect(scrub("SyntaxError", "Unexpected token in my private note")).toBe("SyntaxError (message removed)");
    expect(scrub("Error", "Resend answered 500")).toBe("Resend answered 500");
  });
});
