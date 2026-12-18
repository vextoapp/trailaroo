import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { apiErrorSchema, apiTrailListSchema, apiTrailSchema } from "@trailaroo/core/api";
import { type Db, sql } from "@trailaroo/db";
import { compress } from "hono/compress";
import { HTTPException } from "hono/http-exception";
import { routePath } from "hono/route";
import { activityRoutes } from "./activities/routes";
import type { Terrain } from "./activities/terrain";
import type { Auth } from "./auth/auth";
import type { SendEmail } from "./auth/email";
import { authRoutes } from "./auth/routes";
import { type AppEnv, sessionMiddleware } from "./auth/session";
import { reviewRoutes } from "./community/reviews";
import { conditionRoutes } from "./conditions/routes";
import { editRoutes } from "./edits/routes";
import { listRoutes } from "./lists/routes";
import { meRoutes } from "./me/routes";
import type { Screener } from "./moderation/ai";
import { moderationRoutes } from "./moderation/routes";
import { photoRoutes } from "./photos/routes";
import { localStore, type PhotoStore } from "./photos/storage";
import { reportError } from "./sentry";
import { getTrail, listRatings, listTrails } from "./trails";

export type Deps = {
  db: Db;
  auth: Auth;
  sendEmail: SendEmail;
  providers?: { google: boolean };
  emailsPerNetwork?: number;
  emailsPerAddress?: number;
  /** Claude Haiku checks; absent when there is no API key. */
  screener?: Screener;
  aiCapUsd?: number;
  /** Where photos go: R2 in production, a local folder in dev and tests. */
  store?: PhotoStore;
  /** Ground heights for the climb of a finished recording; absent means the phone's GPS heights are used. */
  terrain?: Terrain;
};

/** Public reads are cached for 5 minutes by browsers, the CDN and the web app's revalidation. */
const PUBLIC_CACHE = "public, max-age=300";

const trailListRoute = createRoute({
  method: "get",
  path: "/v1/trails",
  summary: "Every published trail, with ratings and community tags",
  responses: { 200: { description: "All published trails (ODbL)", content: { "application/json": { schema: apiTrailListSchema } } } },
});

const ratingsRoute = createRoute({
  method: "get",
  path: "/v1/ratings",
  summary: "Ratings and community tags of every trail that has any",
  responses: {
    200: {
      description: "Trails with reviews or community tags",
      content: { "application/json": { schema: z.array(z.object({ slug: z.string(), avg: z.number().nullable(), count: z.number().int(), tags: z.array(z.string()) })) } },
    },
  },
});

const trailRoute = createRoute({
  method: "get",
  path: "/v1/trails/{slug}",
  summary: "One published trail",
  request: { params: z.object({ slug: z.string().regex(/^[a-z0-9-]+$/) }) },
  responses: {
    200: { description: "The trail (ODbL)", content: { "application/json": { schema: apiTrailSchema } } },
    404: { description: "No published trail has this slug", content: { "application/json": { schema: apiErrorSchema } } },
  },
});

export function createApp({ db, auth, sendEmail, providers = { google: false }, emailsPerNetwork, emailsPerAddress, screener, aiCapUsd = 5, store = localStore(), terrain }: Deps) {
  const app = new OpenAPIHono<AppEnv>({
    defaultHook: (result, c) => {
      if (!result.success) return c.json({ error: "invalid_request" }, 400);
    },
  });

  app.use(compress());
  // Anything not explicitly public is personal or a write: never cache it anywhere (a CDN, the browser, the service worker).
  app.use(async (c, next) => {
    await next();
    if (!c.res.headers.has("Cache-Control")) c.res.headers.set("Cache-Control", "private, no-store");
  });
  app.use(sessionMiddleware(auth));
  app.route("/", authRoutes(auth, sendEmail, providers, emailsPerNetwork, emailsPerAddress));
  app.route("/", reviewRoutes({ db, store, screener, capUsd: aiCapUsd }));
  app.route("/", listRoutes({ db }));
  app.route("/", activityRoutes({ db, terrain }));
  app.route("/", editRoutes({ db, store, screener, capUsd: aiCapUsd }));
  app.route("/", conditionRoutes({ db, screener, capUsd: aiCapUsd }));
  app.route("/", moderationRoutes({ db, store }));
  app.route("/", meRoutes({ db, store }));
  app.route("/", photoRoutes({ db, store, screener, capUsd: aiCapUsd, serveLocalFiles: store.where.startsWith("local") }));

  app.get("/health", async (c) => {
    const ok = await db.execute(sql`select 1`).then(
      () => true,
      () => false,
    );
    return c.json({ ok, db: ok }, ok ? 200 : 503);
  });

  app.openapi(trailListRoute, async (c) => {
    const list = await listTrails(db); // read first: an error must not carry the public cache header
    c.header("Cache-Control", PUBLIC_CACHE);
    return c.json(list, 200);
  });

  app.openapi(ratingsRoute, async (c) => {
    c.header("Cache-Control", "public, max-age=60");
    return c.json(await listRatings(db), 200);
  });

  app.openapi(trailRoute, async (c) => {
    const trail = await getTrail(db, c.req.valid("param").slug);
    if (!trail) return c.json({ error: "not_found" }, 404);
    c.header("Cache-Control", PUBLIC_CACHE);
    return c.json(trail, 200);
  });

  app.doc31("/v1/openapi.json", {
    openapi: "3.1.0",
    info: { title: "Trailaroo public API", version: "1", license: { name: "Data: ODbL-1.0; code: AGPL-3.0", url: "https://opendatacommons.org/licenses/odbl/1-0/" } },
  });
  app.notFound((c) => c.json({ error: "not_found" }, 404));
  app.onError((err, c) => {
    console.error(err);
    if (!(err instanceof HTTPException && err.status < 500)) reportError(err, c.req.method, routePath(c, -1));
    return c.json({ error: "server_error" }, 500);
  });
  return app;
}
