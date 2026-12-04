import { randomBytes } from "node:crypto";
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { type ApiList, apiErrorSchema, apiListDetailSchema, apiListSchema } from "@trailaroo/core/api";
import { and, asc, count, type Db, desc, eq, isNull, LIST_VISIBILITY, listItems, lists, sql, trails, user } from "@trailaroo/db";
import type { MiddlewareHandler } from "hono";
import { v7 as uuidv7 } from "uuid";
import { type AppEnv, requireUser } from "../auth/session";
import { ruleReasons } from "../moderation/rules";
import { idempotent } from "../writes/idempotency";
import { rateLimit } from "../writes/rate-limit";

const MAX_LISTS = 100;
const MAX_ITEMS = 500;
const newToken = () => randomBytes(18).toString("base64url");
const trailSlug = z.string().regex(/^[a-z0-9-]+$/);
const listId = z.object({ id: z.uuid() });
const slugParam = z.object({ id: z.uuid(), slug: trailSlug });
const ok = z.object({ ok: z.literal(true) });
const err = (description: string) => ({ description, content: { "application/json": { schema: apiErrorSchema } } });
const json = <T extends z.ZodType>(description: string, schema: T) => ({ description, content: { "application/json": { schema } } });

const listInput = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(500).optional(),
  visibility: z.enum(LIST_VISIBILITY).default("private"),
});

const routes = {
  mine: createRoute({
    method: "get",
    path: "/v1/me/lists",
    summary: "Your lists (Favourites first), and whether each holds a trail",
    request: { query: z.object({ trail: trailSlug.optional() }) },
    responses: { 200: json("Your lists", z.array(apiListSchema)), 401: err("Not signed in") },
  }),
  savedSlugs: createRoute({
    method: "get",
    path: "/v1/me/saved",
    summary: "Slugs of every trail in any of your lists (for Save buttons)",
    responses: { 200: json("Saved trail slugs", z.array(z.string())), 401: err("Not signed in") },
  }),
  create: createRoute({
    method: "post",
    path: "/v1/lists",
    summary: "Make a list",
    request: { body: { content: { "application/json": { schema: listInput } } } },
    responses: { 201: json("Made", apiListSchema), 400: err("Bad input or too many lists"), 401: err("Not signed in") },
  }),
  update: createRoute({
    method: "patch",
    path: "/v1/lists/{id}",
    summary: "Rename, describe or share your list",
    request: { params: listId, body: { content: { "application/json": { schema: listInput.partial() } } } },
    responses: { 200: json("Updated", apiListSchema), 400: err("Favourites can't be renamed"), 404: err("No such list of yours") },
  }),
  remove: createRoute({
    method: "delete",
    path: "/v1/lists/{id}",
    summary: "Delete your list (not Favourites)",
    request: { params: listId },
    responses: { 200: json("Deleted", ok), 400: err("Favourites can't be deleted"), 404: err("No such list of yours") },
  }),
  add: createRoute({
    method: "put",
    path: "/v1/lists/{id}/items/{slug}",
    summary: "Add a trail to your list (adding it again changes nothing)",
    request: { params: slugParam },
    responses: { 200: json("In the list", ok), 400: err("List is full"), 404: err("No such list or trail") },
  }),
  drop: createRoute({
    method: "delete",
    path: "/v1/lists/{id}/items/{slug}",
    summary: "Take a trail out of your list",
    request: { params: slugParam },
    responses: { 200: json("Not in the list", ok), 404: err("No such list or trail") },
  }),
  favourite: createRoute({
    method: "put",
    path: "/v1/me/favourites/{slug}",
    summary: "Save a trail to your Favourites (works without knowing the list's id, so the app can queue it offline)",
    request: { params: z.object({ slug: trailSlug }) },
    responses: { 200: json("In Favourites", ok), 404: err("No such trail") },
  }),
  one: createRoute({
    method: "get",
    path: "/v1/lists/{id}",
    summary: "A list and its trails: yours, a public one, or a link-shared one with its token",
    request: { params: listId, query: z.object({ token: z.string().max(64).optional() }) },
    responses: { 200: json("The list", apiListDetailSchema), 404: err("No such list, or not shared with you") },
  }),
};

/** Each person's Favourites, made the first time it's needed. */
export async function favouritesOf(db: Db, ownerId: string): Promise<string> {
  const find = () => db.select({ id: lists.id }).from(lists).where(and(eq(lists.ownerId, ownerId), eq(lists.system, "favourites"), isNull(lists.deletedAt)));
  const [found] = await find();
  if (found) return found.id;
  await db.insert(lists).values({ id: uuidv7(), ownerId, name: "Favourites", system: "favourites" }).onConflictDoNothing();
  const [made] = await find();
  if (!made) throw new Error("couldn't make Favourites");
  return made.id;
}

export function listRoutes({ db }: { db: Db }) {
  const app = new OpenAPIHono<AppEnv>({
    defaultHook: (result, c) => {
      if (!result.success) return c.json({ error: "invalid_request" }, 400);
    },
  });
  const meId = (c: { get: (k: "user") => { id: string } | null }) => c.get("user")?.id ?? "";

  async function trailIdOf(slug: string): Promise<string | undefined> {
    const [t] = await db.select({ id: trails.id }).from(trails).where(eq(trails.slug, slug));
    return t?.id;
  }

  async function myLists(ownerId: string, slug?: string): Promise<ApiList[]> {
    await favouritesOf(db, ownerId);
    const trailId = slug ? await trailIdOf(slug) : undefined;
    const rows = await db
      .select({
        id: lists.id,
        name: lists.name,
        description: lists.description,
        visibility: lists.visibility,
        system: lists.system,
        linkToken: lists.linkToken,
        count: sql<number>`(select count(*)::int from ${listItems} where ${listItems.listId} = ${lists.id})`,
        contains: trailId ? sql<boolean>`exists (select 1 from ${listItems} where ${listItems.listId} = ${lists.id} and ${listItems.trailId} = ${trailId})` : sql<boolean>`false`,
      })
      .from(lists)
      .where(and(eq(lists.ownerId, ownerId), isNull(lists.deletedAt)))
      .orderBy(sql`${lists.system} is null`, desc(lists.updatedAt));
    return rows.map((r) => ({ ...r, ...(slug ? {} : { contains: undefined }) }));
  }

  async function ownList(id: string, ownerId: string) {
    const [l] = await db.select().from(lists).where(and(eq(lists.id, id), eq(lists.ownerId, ownerId), isNull(lists.deletedAt)));
    return l;
  }
  async function toApi(id: string, ownerId: string): Promise<ApiList> {
    const list = (await myLists(ownerId)).find((l) => l.id === id);
    if (!list) throw new Error("list vanished");
    return list;
  }

  const writesOnly = (mw: MiddlewareHandler<AppEnv>): MiddlewareHandler<AppEnv> => async (c, next) => (c.req.method === "GET" ? next() : mw(c, next));
  app.use("/v1/me/*", requireUser);
  app.openapi(routes.mine, async (c) => c.json(await myLists(meId(c), c.req.valid("query").trail), 200));
  app.openapi(routes.savedSlugs, async (c) => {
    const rows = await db
      .selectDistinct({ slug: trails.slug })
      .from(listItems)
      .innerJoin(lists, eq(lists.id, listItems.listId))
      .innerJoin(trails, eq(trails.id, listItems.trailId))
      .where(and(eq(lists.ownerId, meId(c)), isNull(lists.deletedAt)));
    return c.json(rows.map((r) => r.slug), 200);
  });

  // Every write: signed in, idempotent, rate-limited.
  for (const path of ["/v1/lists", "/v1/lists/:id", "/v1/lists/:id/items/:slug"]) {
    app.use(path, writesOnly(requireUser), writesOnly(idempotent(db)), writesOnly(rateLimit(db, "list")));
  }

  app.openapi(routes.create, async (c) => {
    const owner = meId(c);
    const input = c.req.valid("json");
    const [{ n } = { n: 0 }] = await db.select({ n: count() }).from(lists).where(and(eq(lists.ownerId, owner), isNull(lists.deletedAt)));
    if (n >= MAX_LISTS) return c.json({ error: "too_many_lists" }, 400);
    // Names and descriptions of shared lists are public text: the same rules as posts.
    if (input.visibility !== "private" && ruleReasons(`${input.name} ${input.description ?? ""}`).length) return c.json({ error: "text_not_allowed" }, 400);
    const id = uuidv7();
    await db.insert(lists).values({ id, ownerId: owner, name: input.name, description: input.description || null, visibility: input.visibility, linkToken: input.visibility === "link" ? newToken() : null });
    return c.json(await toApi(id, owner), 201);
  });

  app.openapi(routes.update, async (c) => {
    const owner = meId(c);
    const { id } = c.req.valid("param");
    const input = c.req.valid("json");
    const l = await ownList(id, owner);
    if (!l) return c.json({ error: "not_found" }, 404);
    if (l.system && (input.name || input.description !== undefined)) return c.json({ error: "favourites_fixed" }, 400);
    const visibility = input.visibility ?? l.visibility;
    const name = input.name ?? l.name;
    // An empty description clears it; leaving it out keeps it.
    const description = input.description === undefined ? l.description : input.description || null;
    if (visibility !== "private" && ruleReasons(`${name} ${description ?? ""}`).length) return c.json({ error: "text_not_allowed" }, 400);
    await db
      .update(lists)
      .set({ name, description, visibility, linkToken: visibility === "link" ? (l.visibility === "link" ? l.linkToken : newToken()) : null, updatedAt: sql`now()` })
      .where(eq(lists.id, id));
    return c.json(await toApi(id, owner), 200);
  });

  app.openapi(routes.remove, async (c) => {
    const { id } = c.req.valid("param");
    const l = await ownList(id, meId(c));
    if (!l) return c.json({ error: "not_found" }, 404);
    if (l.system) return c.json({ error: "favourites_fixed" }, 400);
    await db.update(lists).set({ deletedAt: sql`now()` }).where(eq(lists.id, id));
    return c.json({ ok: true as const }, 200);
  });

  const target = async (id: string, slug: string, owner: string) => {
    const l = await ownList(id, owner);
    const trailId = await trailIdOf(slug);
    return l && trailId ? { list: l, trailId } : undefined;
  };

  app.use("/v1/me/favourites/:slug", writesOnly(idempotent(db)), writesOnly(rateLimit(db, "list")));
  app.openapi(routes.favourite, async (c) => {
    const owner = meId(c);
    const { slug } = c.req.valid("param");
    const trailId = await trailIdOf(slug);
    if (!trailId) return c.json({ error: "not_found" }, 404);
    const fav = await favouritesOf(db, owner);
    await db.insert(listItems).values({ listId: fav, trailId }).onConflictDoNothing();
    return c.json({ ok: true as const }, 200);
  });

  app.openapi(routes.add, async (c) => {
    const { id, slug } = c.req.valid("param");
    const found = await target(id, slug, meId(c));
    if (!found) return c.json({ error: "not_found" }, 404);
    const [{ n } = { n: 0 }] = await db.select({ n: count() }).from(listItems).where(eq(listItems.listId, id));
    const [already] = await db.select({ listId: listItems.listId }).from(listItems).where(and(eq(listItems.listId, id), eq(listItems.trailId, found.trailId)));
    if (already) return c.json({ ok: true as const }, 200);
    if (n >= MAX_ITEMS) return c.json({ error: "list_full" }, 400);
    await db.insert(listItems).values({ listId: id, trailId: found.trailId, position: n }).onConflictDoNothing();
    await db.update(lists).set({ updatedAt: sql`now()` }).where(eq(lists.id, id));
    return c.json({ ok: true as const }, 200);
  });

  app.openapi(routes.drop, async (c) => {
    const { id, slug } = c.req.valid("param");
    const found = await target(id, slug, meId(c));
    if (!found) return c.json({ error: "not_found" }, 404);
    await db.delete(listItems).where(and(eq(listItems.listId, id), eq(listItems.trailId, found.trailId)));
    return c.json({ ok: true as const }, 200);
  });

  app.openapi(routes.one, async (c) => {
    const { id } = c.req.valid("param");
    const { token } = c.req.valid("query");
    const viewer = c.get("user")?.id;
    const [row] = await db
      .select({ list: lists, ownerName: user.name, ownerHandle: user.handle })
      .from(lists)
      .innerJoin(user, eq(user.id, lists.ownerId))
      .where(and(eq(lists.id, id), isNull(lists.deletedAt), isNull(user.deletedAt)));
    const l = row?.list;
    const mine = Boolean(l && viewer === l.ownerId);
    const visible = l && (mine || l.visibility === "public" || (l.visibility === "link" && token && token === l.linkToken));
    if (!row || !l || !visible) return c.json({ error: "not_found" }, 404);
    const items = await db
      .select({ data: trails.data, photos: trails.photos, overrides: trails.overrides })
      .from(listItems)
      .innerJoin(trails, eq(trails.id, listItems.trailId))
      .where(and(eq(listItems.listId, id), eq(trails.status, "published")))
      .orderBy(asc(listItems.position), asc(listItems.createdAt));
    c.header("Cache-Control", "private, no-store");
    return c.json(
      {
        list: { id: l.id, name: l.name, description: l.description, visibility: l.visibility, system: l.system, count: items.length, linkToken: mine ? l.linkToken : undefined },
        owner: { name: row.ownerName, handle: row.ownerHandle },
        mine,
        trails: items.map((t) => ({
          slug: t.data.slug,
          osmId: t.data.osmId,
          name: t.overrides.name ?? t.data.name,
          lengthM: t.data.lengthM,
          bbox: t.data.bbox,
          lines: t.data.lines,
          park: t.data.park,
          gainM: t.data.stats?.gainM ?? null,
          photos: t.photos.slice(0, 1),
        })),
      },
      200,
    );
  });

  return app;
}
