import Anthropic from "@anthropic-ai/sdk";
import { serve } from "@hono/node-server";
import { trailFile, trailPhotos } from "@trailaroo/core/trails";
import { importTrails, openDatabase } from "@trailaroo/db";
import { z } from "zod";
import { createApp } from "./app";
import { createAuth } from "./auth/auth";
import { emailSender } from "./auth/email";
import { envSchema } from "./env";
import { claudeScreener } from "./moderation/ai";
import { chooseStore } from "./photos/storage";

// Local dev needs no setup: an in-process PGlite database in .data/pglite. Production must name its Postgres.
const url = process.env.DATABASE_URL || (process.env.NODE_ENV === "production" ? undefined : "pglite://.data/pglite");
if (!url) throw new Error("DATABASE_URL is not set (see .env.example)");
const database = await openDatabase(url);

// Local PGlite: this process owns the database, so it migrates and imports itself. On Postgres the deploy does that first.
if (url.startsWith("pglite://")) {
  await database.migrate();
  const r = await importTrails(database.db, trailFile, trailPhotos);
  console.log(`trails: ${r.added} added, ${r.updated} updated, ${r.closed} closed, ${r.unchanged} unchanged`);
}

const port = z.coerce.number().int().min(1).max(65_535).default(3200).parse(process.env.PORT || undefined);
const env = envSchema.parse(process.env);
const sendEmail = emailSender(env);
const auth = createAuth({ db: database.db, env, sendEmail });
const providers = { google: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET) };
const screener = env.ANTHROPIC_API_KEY ? claudeScreener(new Anthropic({ apiKey: env.ANTHROPIC_API_KEY })) : undefined;
if (!screener) console.log("no ANTHROPIC_API_KEY: automatic checks off; new members' posts and all photos wait for a moderator");
const store = chooseStore(process.env);
console.log(`photos: ${store.where}`);
const app = createApp({ store, db: database.db, auth, sendEmail, providers, emailsPerNetwork: env.EMAIL_LIMIT_PER_NETWORK, emailsPerAddress: env.EMAIL_LIMIT_PER_ADDRESS, screener, aiCapUsd: env.AI_MONTHLY_CAP_USD });
const server = serve({ fetch: app.fetch, port }, () => console.log(`api listening on http://localhost:${port}`));
const stop = () => {
  server.close(() => void database.close().then(() => process.exit(0)));
  // Keep-alive sockets from the web app would otherwise hold the process open until the platform kills it.
  if ("closeIdleConnections" in server) server.closeIdleConnections();
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
