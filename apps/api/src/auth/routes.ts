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

/** Keys past this many are pruned, so a flood of new addresses can't grow memory without bound. */
const MAX_KEYS = 50_000;

/** A small sliding-window limiter in memory (one API instance): 3 emails per address and, by default, 10 per network every 10 minutes. */
export function limiter(max: number, windowMs: number) {
  const hits = new Map<string, number[]>();
  return (key: string, now = Date.now()) => {
    if (hits.size > MAX_KEYS) {
      for (const [k, times] of hits) if (times.every((t) => now - t >= windowMs)) hits.delete(k);
      if (hits.size > MAX_KEYS) hits.clear(); // everyone recent: start over rather than run out of memory
    }
    const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
    if (recent.length >= max) return false;
    recent.push(now);
    hits.set(key, recent);
    return true;
  };
}

/** The network a request came from: IPv4 as is, IPv6 by its /64 (one household or phone gets one budget). */
export function networkOf(ip: string): string {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped?.[1]) return mapped[1];
  if (!ip.includes(":")) return ip;
  const [head = "", tail = ""] = ip.toLowerCase().split("::");
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const groups = ip.includes("::") ? [...h, ...Array<string>(Math.max(0, 8 - h.length - t.length)).fill("0"), ...t] : h;
  return `${groups.slice(0, 4).join(":")}::/64`;
}

/** Better Auth endpoints that send email on their own; all sign-in email goes through /v1/auth/email and its limits instead. */
const BLOCKED_AUTH_PATHS = new Set(["/api/auth/email-otp/send-verification-otp", "/api/auth/sign-in/magic-link", "/api/auth/forget-password/email-otp"]);

const providersRoute = createRoute({
  method: "get",
  path: "/v1/auth/providers",
  summary: "Which sign-in methods this server offers besides passkeys and email",
  responses: { 200: { description: "Available providers", content: { "application/json": { schema: z.object({ google: z.boolean() }) } } } },
});

export function authRoutes(auth: Auth, sendEmail: SendEmail, providers: { google: boolean }, perNetwork = 10, perAddress = 3) {
  const app = new OpenAPIHono<AppEnv>();
  const perEmail = limiter(perAddress, 10 * 60_000);
  const perIp = limiter(perNetwork, 10 * 60_000);

  app.on(["GET", "POST"], "/api/auth/*", (c) => (BLOCKED_AUTH_PATHS.has(c.req.path) ? c.json({ error: "not_found" }, 404) : auth.handler(c.req.raw)));

  app.openapi(emailRoute, async (c) => {
    const email = c.req.valid("json").email.toLowerCase();
    // The web proxy sets x-forwarded-for to the one client address the edge saw; the API isn't reachable from outside.
    const ip = c.req.header("x-forwarded-for")?.trim();
    if (!ip) console.error("sign-in email without a client address: the per-network limit can't apply");
    if (!perEmail(email) || (ip && !perIp(networkOf(ip)))) return c.json({ error: "too_many_requests" }, 429);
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
