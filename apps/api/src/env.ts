import { APP_NAME } from "@trailaroo/core";
import { z } from "zod";

const DEV_SECRET = "dev-only-secret-change-me-in-production-0000";

/** The API's settings from the environment, checked once at start (see .env.example). */
export const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    /** The public site the browser sees (the web app proxies /api and /v1 here). Cookies and passkeys are bound to it. */
    BETTER_AUTH_URL: z.url().default("http://localhost:3000"),
    BETTER_AUTH_SECRET: z.string().min(32).default(DEV_SECRET),
    GOOGLE_CLIENT_ID: z.string().optional(),
    GOOGLE_CLIENT_SECRET: z.string().optional(),
    RESEND_API_KEY: z.string().optional(),
    EMAIL_FROM: z.string().default("").transform((v) => v || `${APP_NAME} <no-reply@trailaroo.com>`),
    /** Where emails go when RESEND_API_KEY is unset (dev and e2e): one JSON file per email. */
    EMAIL_OUTBOX_DIR: z.string().default(".data/outbox"),
    /** Sign-in emails allowed per network (IP) every 10 minutes. e2e raises it: every test shares one address. */
    EMAIL_LIMIT_PER_NETWORK: z.coerce.number().int().positive().default(10),
    /** Sign-in emails allowed per address every 10 minutes. e2e raises it: its staff accounts sign in many times. */
    EMAIL_LIMIT_PER_ADDRESS: z.coerce.number().int().positive().default(3),
    /** AI that checks new posts and suggests alt text (SPEC > Decisions > AI checks): Cloudflare Workers AI, or Claude with
     * ANTHROPIC_API_KEY (not both). None: no AI, new members' posts and all photos wait for a moderator. */
    CLOUDFLARE_AI_TOKEN: z.string().optional(),
    CLOUDFLARE_ACCOUNT_ID: z.string().optional(),
    ANTHROPIC_API_KEY: z.string().optional(),
    /** Hard monthly cap on AI spend, in US dollars. */
    AI_MONTHLY_CAP_USD: z.coerce.number().nonnegative().default(5),
    /** Our zoom-12 terrain extract (https://tiles.trailaroo.com/<region>/terrain-z12.pmtiles). Unset or empty: a recording's climb uses the phone's GPS heights. */
    TERRAIN_URL: z.preprocess((v) => v || undefined, z.url().optional()),
    /** Comma-separated emails that get the staff role when they first sign in. */
    STAFF_EMAILS: z.string().default(""),
  })
  .superRefine((env, ctx) => {
    // A public https site counts as production even if NODE_ENV was forgotten.
    if (env.NODE_ENV !== "production" && !env.BETTER_AUTH_URL.startsWith("https://")) return;
    if (env.BETTER_AUTH_SECRET === DEV_SECRET) ctx.addIssue({ code: "custom", path: ["BETTER_AUTH_SECRET"], message: "set a real secret in production" });
    if (!env.RESEND_API_KEY) ctx.addIssue({ code: "custom", path: ["RESEND_API_KEY"], message: "production needs Resend to send sign-in emails" });
  });
export type Env = z.infer<typeof envSchema>;

/** Better Auth's own rate limits: on for any real (https) site, off on localhost so dev and e2e aren't throttled. */
export const isPublicSite = (env: Env) => env.NODE_ENV === "production" || env.BETTER_AUTH_URL.startsWith("https://");

export const staffEmails = (env: Env) =>
  new Set(
    env.STAFF_EMAILS.split(",")
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean),
  );
