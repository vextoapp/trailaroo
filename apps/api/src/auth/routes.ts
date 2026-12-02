import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { apiErrorSchema } from "@trailaroo/core/api";
import { type Auth, pendingEmail } from "./auth";
import type { SendEmail, SignInEmail } from "./email";
import { type AppEnv, requireUser } from "./session";

const meSchema = z.object({
  id: z.string(),
  name: z.string(),
  handle: z.string(),
  image: z.string().nullable(),
  trustLevel: z.number().int(),
  role: z.enum(["member", "steward", "staff"]),
});

const emailRoute = createRoute({
  method: "post",
  path: "/v1/auth/email",
  summary: "Email a sign-in code and link (creates the account on first use)",
  request: { body: { content: { "application/json": { schema: z.object({ email: z.email().max(254) }) } } } },
  responses: {
    204: { description: "Sent, if the address can receive email" },
    429: { description: "Too many requests for this address or network", content: { "application/json": { schema: apiErrorSchema } } },
  },
});

const meRoute = createRoute({
  method: "get",
  path: "/v1/me",
  summary: "The signed-in person",
  middleware: [requireUser] as const,
  responses: {
    200: { description: "Signed in", content: { "application/json": { schema: meSchema } } },
    401: { description: "Not signed in", content: { "application/json": { schema: apiErrorSchema } } },
  },
});

/** A small sliding-window limiter in memory (one API instance): 3 emails per address and, by default, 10 per network every 10 minutes. */
function limiter(max: number, windowMs: number) {
  const hits = new Map<string, number[]>();
  return (key: string, now = Date.now()) => {
    const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
    if (recent.length >= max) return false;
    recent.push(now);
    hits.set(key, recent);
    return true;
  };
}

const providersRoute = createRoute({
  method: "get",
  path: "/v1/auth/providers",
  summary: "Which sign-in methods this server offers besides passkeys and email",
  responses: { 200: { description: "Available providers", content: { "application/json": { schema: z.object({ google: z.boolean() }) } } } },
});

export function authRoutes(auth: Auth, sendEmail: SendEmail, providers: { google: boolean }, perNetwork = 10) {
  const app = new OpenAPIHono<AppEnv>();
  const perEmail = limiter(3, 10 * 60_000);
  const perIp = limiter(perNetwork, 10 * 60_000);

  app.on(["GET", "POST"], "/api/auth/*", (c) => auth.handler(c.req.raw));

  app.openapi(emailRoute, async (c) => {
    const email = c.req.valid("json").email.toLowerCase();
    const ip = c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ?? "local";
    if (!perEmail(email) || !perIp(ip)) return c.json({ error: "too_many_requests" }, 429);
    const pending: SignInEmail = { to: email };
    await pendingEmail.run(pending, async () => {
      const headers = c.req.raw.headers;
      await auth.api.signInMagicLink({ body: { email, callbackURL: "/you?signed-in=1", errorCallbackURL: "/you?sign-in-error=1" }, headers });
      await auth.api.sendVerificationOTP({ body: { email, type: "sign-in" }, headers });
    });
    await sendEmail(pending);
    return c.body(null, 204);
  });

  app.openapi(providersRoute, (c) => c.json(providers, 200));

  app.openapi(meRoute, (c) => {
    const u = c.get("user");
    if (!u) return c.json({ error: "sign_in_required" }, 401);
    return c.json({ id: u.id, name: u.name, handle: u.handle, image: u.image, trustLevel: u.trustLevel, role: u.role }, 200);
  });

  return app;
}
