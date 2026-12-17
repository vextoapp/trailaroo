import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { trailFile, trailPhotos } from "@trailaroo/core/trails";
import { type Database, importTrails, openDatabase } from "@trailaroo/db";
import type { Terrain } from "../src/activities/terrain";
import { createApp } from "../src/app";
import { createAuth } from "../src/auth/auth";
import type { SignInEmail } from "../src/auth/email";
import { envSchema } from "../src/env";
import type { Screener } from "../src/moderation/ai";
import { localStore } from "../src/photos/storage";

/** An API on a fresh in-memory database with every trail imported; emails are collected instead of sent. */
export async function testApi(env: Record<string, string> = {}, screener?: Screener, terrain?: Terrain) {
  const database: Database = await openDatabase("pglite://memory");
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
  return { app, auth, database, emails, store };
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
