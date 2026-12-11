import { AsyncLocalStorage } from "node:async_hooks";
import { passkey } from "@better-auth/passkey";
import { APP_NAME } from "@trailaroo/core";
import { account, type Db, eq, passkey as passkeyTable, session, user, verification } from "@trailaroo/db";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { isAPIError } from "better-auth/api";
import { emailOTP, magicLink } from "better-auth/plugins";
import { v7 as uuidv7 } from "uuid";
import { type Env, isPublicSite, staffEmails } from "../env";
import { reportError } from "../sentry";
import type { SendEmail, SignInEmail } from "./email";

/** Codes and links last 10 minutes; 3 wrong codes and that code is spent. */
const CODE_TTL_S = 600;

/** A readable, unique handle: the name or the email's local part, lower case, then a number if it's taken. */
async function uniqueHandle(db: Db, from: string): Promise<string> {
  const base =
    from
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "")
      .slice(0, 20) || "hiker";
  for (let i = 0; i < 50; i++) {
    const handle = i === 0 ? base : `${base}${Math.floor(Math.random() * 10_000)}`;
    const [taken] = await db.select({ id: user.id }).from(user).where(eq(user.handle, handle));
    if (!taken) return handle;
  }
  return `${base}${uuidv7().slice(-8)}`;
}

/** Collects the magic link and the code for one request, so they go out in a single email. */
export const pendingEmail = new AsyncLocalStorage<SignInEmail>();

export function createAuth({ db, env, sendEmail }: { db: Db; env: Env; sendEmail: SendEmail }) {
  const staff = staffEmails(env);
  const site = new URL(env.BETTER_AUTH_URL);
  const collect = async (part: Partial<SignInEmail> & { to: string }) => {
    const pending = pendingEmail.getStore();
    if (pending && pending.to === part.to) Object.assign(pending, part);
    else await sendEmail(part); // called outside our combined endpoint: send just this part
  };

  return betterAuth({
    appName: APP_NAME,
    baseURL: env.BETTER_AUTH_URL,
    basePath: "/api/auth",
    secret: env.BETTER_AUTH_SECRET,
    trustedOrigins: [site.origin],
    // Off over HTTP only (our own code still calls them through auth.api). The email senders: all sign-in email goes through
    // /v1/auth/email and its limits. update-user: profile edits go through PATCH /v1/me, which refuses banned accounts.
    disabledPaths: ["/email-otp/send-verification-otp", "/sign-in/magic-link", "/forget-password/email-otp", "/update-user"],
    database: drizzleAdapter(db, { provider: "pg", schema: { user, session, account, verification, passkey: passkeyTable } }),
    // Origin and CSRF checks stay on everywhere, tests included (Better Auth skips them under Vitest by default).
    advanced: { cookiePrefix: "ta", disableOriginCheck: false, disableCSRFCheck: false, database: { generateId: () => uuidv7() } },
    // Better Auth answers its own errors, so they never reach the app's onError. Refusals (4xx) are normal and not reported.
    onAPIError: {
      onError: (err) => {
        if (isAPIError(err)) {
          if (err.statusCode < 500) return;
          console.error(err); // Better Auth already logs every other kind
        }
        reportError(err, "ALL", "/api/auth/*");
      },
    },
    rateLimit: { enabled: isPublicSite(env) },
    session: { expiresIn: 60 * 60 * 24 * 60, updateAge: 60 * 60 * 24 },
    user: {
      additionalFields: {
        handle: { type: "string", required: false, input: false },
        bio: { type: "string", required: false, input: false },
        trustLevel: { type: "number", required: false, input: false, defaultValue: 0 },
        role: { type: "string", required: false, input: false, defaultValue: "member" },
        deletedAt: { type: "date", required: false, input: false },
        bannedAt: { type: "date", required: false, input: false },
      },
    },
    databaseHooks: {
      user: {
        create: {
          before: async (u) => {
            const email = u.email.toLowerCase();
            const name = u.name?.trim() || email.split("@")[0] || "";
            // Staff only for a verified address, so nobody can pre-claim a staff email through an unverified provider.
            const role = u.emailVerified && staff.has(email) ? "staff" : "member";
            return { data: { ...u, name: name || "Hiker", handle: await uniqueHandle(db, name), role } };
          },
        },
      },
    },
    socialProviders:
      env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET ? { google: { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET } } : {},
    plugins: [
      passkey({ rpID: site.hostname, rpName: APP_NAME, origin: site.origin }),
      magicLink({ expiresIn: CODE_TTL_S, sendMagicLink: ({ email, url }) => collect({ to: email, url }) }),
      emailOTP({
        expiresIn: CODE_TTL_S,
        allowedAttempts: 3,
        storeOTP: "hashed",
        sendVerificationOTP: ({ email, otp, type }) => (type === "sign-in" ? collect({ to: email, code: otp }) : Promise.resolve()),
      }),
    ],
  });
}
export type Auth = ReturnType<typeof createAuth>;
