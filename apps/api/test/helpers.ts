import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { trailFile, trailPhotos } from "@trailaroo/core/trails";
import { type Database, importTrails, type Logger, openDatabase } from "@trailaroo/db";
import type { Terrain } from "../src/activities/terrain";
import { createApp } from "../src/app";
import { createAuth } from "../src/auth/auth";
import type { SignInEmail } from "../src/auth/email";
import { envSchema } from "../src/env";
import type { Screener } from "../src/moderation/ai";
import { localStore } from "../src/photos/storage";

/**
 * Refuses a query parameter that PGlite takes but real Postgres can't. The postgres-js driver turns off its own date
 * serialiser (Drizzle's columns send ISO strings), so a Date inside raw sql`` makes every such request fail in
 * production; a plain object would be sent as "[object Object]".
 */
const postgresParams = (queries: string[]): Logger => ({
  logQuery(query, params) {
    const bad = params.find((p) => p instanceof Date || (p !== null && typeof p === "object" && !Array.isArray(p) && !(p instanceof Uint8Array)));
    if (bad !== undefined) throw new Error(`real Postgres can't take this parameter (${Object.prototype.toString.call(bad)}): ${query}`);
    queries.push(query);
  },
});

/** An API on a fresh in-memory database with every trail imported; emails are collected instead of sent. `queries` has every query run. */
export async function testApi(env: Record<string, string> = {}, screener?: Screener, terrain?: Terrain) {
  const queries: string[] = [];
  const database: Database = await openDatabase("pglite://memory", { logger: postgresParams(queries) });
  await database.migrate();
  await importTrails(database.db, trailFile, trailPhotos);
  const emails: SignInEmail[] = [];
  const sendEmail = async (e: SignInEmail) => {
    emails.push(e);
  };
  const parsed = envSchema.parse({ NODE_ENV: "test", BETTER_AUTH_URL: "http://localhost:3000", ...env });
  const auth = createAuth({ db: database.db, env: parsed, sendEmail });
  const store = localStore(mkdtempSync(join(tmpdir(), "trailaroo-photos-")));
  const app = createApp({ db: database.db, auth, sendEmail, store, screener, terrain });
  return { app, auth, database, emails, store, queries };
}

/** JSON request headers as the browser sends them through the web app's same-origin proxy. */
export const browser = (extra: Record<string, string> = {}) => ({ "Content-Type": "application/json", Origin: "http://localhost:3000", ...extra });

/** Signs in by email code and returns the session cookie. */
export async function signIn(api: Awaited<ReturnType<typeof testApi>>, email: string, ip = "203.0.113.1"): Promise<string> {
  const sent = await api.app.request("/v1/auth/email", { method: "POST", headers: browser({ "x-forwarded-for": ip }), body: JSON.stringify({ email }) });
  if (sent.status !== 204) throw new Error(`email sign-in answered ${sent.status}`);
  const code = api.emails.at(-1)?.code;
  const res = await api.app.request("/api/auth/sign-in/email-otp", { method: "POST", headers: browser(), body: JSON.stringify({ email, otp: code }) });
  if (res.status !== 200) throw new Error(`code sign-in answered ${res.status}: ${await res.text()}`);
  return res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
}

/** The signed-in person's user id (what a recording's create carries as its owner). */
export async function userId(api: Awaited<ReturnType<typeof testApi>>, cookie: string): Promise<string> {
  const res = await api.app.request("/v1/me", { headers: browser({ cookie }) });
  const me = (await res.json()) as { id?: string };
  if (!me.id) throw new Error(`/v1/me answered ${res.status}`);
  return me.id;
}
