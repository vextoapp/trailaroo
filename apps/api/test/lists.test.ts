import { apiListDetailSchema, apiListSchema } from "@trailaroo/core/api";
import { trailFile } from "@trailaroo/core/trails";
import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { browser, signIn, testApi } from "./helpers";

let api: Awaited<ReturnType<typeof testApi>>;
let alex = "";
let sam = "";
const [a, b] = trailFile.trails;
beforeAll(async () => {
  api = await testApi();
  alex = await signIn(api, "alex.lists@example.com", "192.0.2.70");
  sam = await signIn(api, "sam.lists@example.com", "192.0.2.71");
}, 60_000);
afterAll(() => api.database.close());

const call = (cookie: string, method: string, path: string, body?: object) =>
  api.app.request(path, { method, headers: browser({ cookie, ...(method === "GET" ? {} : { "Idempotency-Key": uuidv7() }) }), body: body ? JSON.stringify(body) : undefined });
const myLists = async (cookie: string, trail?: string) => z.array(apiListSchema).parse(await (await call(cookie, "GET", `/v1/me/lists${trail ? `?trail=${trail}` : ""}`)).json());

describe("lists", () => {
  it("gives everyone a Favourites list, which can't be renamed or deleted", async () => {
    const [fav] = await myLists(alex);
    expect(fav).toMatchObject({ name: "Favourites", system: "favourites", count: 0, visibility: "private" });
    expect((await call(alex, "PATCH", `/v1/lists/${fav?.id}`, { name: "Mine" })).status).toBe(400);
    expect((await call(alex, "DELETE", `/v1/lists/${fav?.id}`)).status).toBe(400);
  });

  it("saves a trail once even if added twice, says which lists hold it, and removes it", async () => {
    const [fav] = await myLists(alex);
    for (let i = 0; i < 2; i++) expect((await call(alex, "PUT", `/v1/lists/${fav?.id}/items/${a?.slug}`)).status).toBe(200);
    expect((await myLists(alex, a?.slug))[0]).toMatchObject({ count: 1, contains: true });
    expect(await (await call(alex, "GET", "/v1/me/saved")).json()).toEqual([a?.slug]);
    expect((await call(alex, "DELETE", `/v1/lists/${fav?.id}/items/${a?.slug}`)).status).toBe(200);
    expect((await myLists(alex, a?.slug))[0]).toMatchObject({ count: 0, contains: false });
  });

  it("keeps a private list private, shares a link list only with its token, and shows public lists to anyone", async () => {
    const made = apiListSchema.parse(await (await call(alex, "POST", "/v1/lists", { name: "Winter walks", visibility: "private" })).json());
    await call(alex, "PUT", `/v1/lists/${made.id}/items/${b?.slug}`);
    expect((await call(sam, "GET", `/v1/lists/${made.id}`)).status).toBe(404);
    expect((await call("", "GET", `/v1/lists/${made.id}`)).status).toBe(404);
    const own = apiListDetailSchema.parse(await (await call(alex, "GET", `/v1/lists/${made.id}`)).json());
    expect(own).toMatchObject({ mine: true, trails: [{ slug: b?.slug }] });

    const linked = apiListSchema.parse(await (await call(alex, "PATCH", `/v1/lists/${made.id}`, { visibility: "link" })).json());
    expect(linked.linkToken).toBeTruthy();
    expect((await call(sam, "GET", `/v1/lists/${made.id}`)).status).toBe(404);
    expect((await call(sam, "GET", `/v1/lists/${made.id}?token=wrong`)).status).toBe(404);
    const shared = apiListDetailSchema.parse(await (await call(sam, "GET", `/v1/lists/${made.id}?token=${linked.linkToken}`)).json());
    expect(shared).toMatchObject({ mine: false, owner: { handle: "alexlists" } });
    expect(shared.list.linkToken).toBeUndefined();

    await call(alex, "PATCH", `/v1/lists/${made.id}`, { visibility: "public" });
    expect((await call("", "GET", `/v1/lists/${made.id}`)).status).toBe(200);
    // Making it private again ends the old link.
    await call(alex, "PATCH", `/v1/lists/${made.id}`, { visibility: "private" });
    expect((await call(sam, "GET", `/v1/lists/${made.id}?token=${linked.linkToken}`)).status).toBe(404);
  });

  it("won't let anyone else change or fill your list", async () => {
    const [fav] = await myLists(alex);
    expect((await call(sam, "PUT", `/v1/lists/${fav?.id}/items/${a?.slug}`)).status).toBe(404);
    expect((await call(sam, "PATCH", `/v1/lists/${fav?.id}`, { visibility: "public" })).status).toBe(404);
    expect((await call("", "POST", "/v1/lists", { name: "x" })).status).toBe(401);
  });

  it("saves to Favourites by trail alone, for writes queued offline", async () => {
    for (let i = 0; i < 2; i++) expect((await call(sam, "PUT", `/v1/me/favourites/${b?.slug}`)).status).toBe(200);
    expect((await myLists(sam, b?.slug))[0]).toMatchObject({ system: "favourites", count: 1, contains: true });
  });

  it("clears a description sent empty, and keeps it when left out", async () => {
    const l = apiListSchema.parse(await (await call(alex, "POST", "/v1/lists", { name: "Notes", description: "Old" })).json());
    expect(apiListSchema.parse(await (await call(alex, "PATCH", `/v1/lists/${l.id}`, { visibility: "private" })).json()).description).toBe("Old");
    expect(apiListSchema.parse(await (await call(alex, "PATCH", `/v1/lists/${l.id}`, { description: "" })).json()).description).toBeNull();
  });

  it("refuses spammy names on shared lists", async () => {
    expect((await call(alex, "POST", "/v1/lists", { name: "Buy now www.cheap.shop", visibility: "public" })).status).toBe(400);
  });
});
