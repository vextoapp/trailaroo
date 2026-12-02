import { apiProfileSchema, apiTrailSchema, FORMER_MEMBER } from "@trailaroo/core/api";
import { trailFile } from "@trailaroo/core/trails";
import { eq, photos, reviews, trails, user } from "@trailaroo/db";
import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { browser, signIn, testApi } from "./helpers";

let api: Awaited<ReturnType<typeof testApi>>;
const slug = trailFile.trails[20]?.slug ?? "";
let ip = 10;
const fresh = async (tag: string) => {
  const email = `${tag}-${Math.random().toString(36).slice(2, 7)}@example.com`;
  const cookie = await signIn(api, email, `198.51.100.${ip++}`);
  const [u] = await api.database.db.select({ id: user.id, handle: user.handle }).from(user).where(eq(user.email, email));
  return { cookie, id: u?.id ?? "", handle: u?.handle ?? "" };
};
beforeAll(async () => {
  api = await testApi({ STAFF_EMAILS: "editor@example.com" });
}, 60_000);
afterAll(() => api.database.close());

const send = (cookie: string, method: string, path: string, body?: object) =>
  api.app.request(path, { method, headers: browser({ cookie, "Idempotency-Key": uuidv7() }), body: body ? JSON.stringify(body) : undefined });
const profile = async (handle: string) => api.app.request(`/v1/users/${handle}`);

describe("public profile", () => {
  it("shows live reviews and public lists, never private or link-shared ones", async () => {
    const me = await fresh("pub");
    for (const [name, visibility] of [["Open list", "public"], ["Secret list", "private"], ["Friends list", "link"]] as const) {
      const r = await send(me.cookie, "POST", "/v1/lists", { name, visibility });
      expect(r.status).toBe(201);
    }
    const res = await profile(me.handle);
    expect(res.status).toBe(200);
    const p = apiProfileSchema.parse(await res.json());
    expect(p.lists.map((l) => l.name)).toEqual(["Open list"]);
    expect(p.handle).toBe(me.handle);
  });

  it("404s for someone who doesn't exist", async () => {
    expect((await profile("nobody_here_xyz")).status).toBe(404);
  });
});

describe("edit profile", () => {
  it("changes name, handle and bio; refuses a taken or malformed handle", async () => {
    const me = await fresh("edit");
    const other = await fresh("other");
    const ok = await send(me.cookie, "PATCH", "/v1/me", { name: "Sam Walker", handle: `sam_${me.id.slice(-6)}`, bio: "Slow on the climbs." });
    expect(ok.status).toBe(200);
    expect(apiProfileSchema.parse(await (await profile(`sam_${me.id.slice(-6)}`)).json())).toMatchObject({ name: "Sam Walker", bio: "Slow on the climbs." });
    expect((await send(me.cookie, "PATCH", "/v1/me", { handle: other.handle })).status).toBe(422);
    expect((await send(me.cookie, "PATCH", "/v1/me", { handle: "No Spaces!" })).status).toBe(400);
  });
});

describe("export", () => {
  it("has everything the person made and nothing of anyone else's", async () => {
    const me = await fresh("exp");
    const other = await fresh("oth");
    const mine = await send(me.cookie, "POST", `/v1/trails/${slug}/reviews`, { rating: 4, body: "Mine, for the export.", hikedOn: "2026-04-01" });
    await send(other.cookie, "POST", `/v1/trails/${slug}/reviews`, { rating: 2, body: "Not mine.", hikedOn: "2026-04-01" });
    await send(me.cookie, "POST", "/v1/lists", { name: "Export list", visibility: "private" });
    await send(me.cookie, "POST", "/v1/reports", { targetType: "trail", targetId: slug, reason: "other", note: "Export report" });
    await send(me.cookie, "POST", `/v1/trails/${slug}/conditions`, { type: "muddy" });
    const photo = uuidv7();
    await api.database.db.insert(photos).values({ id: photo, ownerId: me.id, width: 1, height: 1, placeholder: "", altText: "A view" });
    await api.store.put("private", `originals/${photo}`, new Uint8Array([7, 7]), "image/jpeg");

    const res = await api.app.request("/v1/me/export", { headers: browser({ cookie: me.cookie }) });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toContain("attachment");
    const data = (await res.json()) as Record<string, { body?: string; name?: string; note?: string; type?: string; original?: string }[]>;
    expect(data.reviews?.map((r) => r.body)).toEqual([((await mine.json()) as { body: string }).body]);
    expect(data.lists?.map((l) => l.name)).toContain("Export list");
    expect(data.reportsMade?.map((r) => r.note)).toEqual(["Export report"]);
    expect(data.conditionReports?.map((r) => r.type)).toEqual(["muddy"]);
    expect(data.photos?.[0]?.original).toMatch(new RegExp(`/v1/me/photos/${photo}/original$`));
    expect(JSON.stringify(data)).not.toContain("Not mine.");
    expect(JSON.stringify(data)).not.toMatch(/decidedBy|clearedBy/);

    const original = await api.app.request(`/v1/me/photos/${photo}/original`, { headers: browser({ cookie: me.cookie }) });
    expect([...new Uint8Array(await original.arrayBuffer())]).toEqual([7, 7]);
    expect((await api.app.request(`/v1/me/photos/${photo}/original`, { headers: browser({ cookie: other.cookie }) })).status).toBe(404);
  });
});

describe("delete account", () => {
  it("needs confirming; then signs out everywhere, hides the profile and reviews, recounts the rating and credits descriptions to a former member", async () => {
    const me = await fresh("bye");
    const staff = await signIn(api, "editor@example.com", "192.0.2.77");
    await send(me.cookie, "PATCH", "/v1/me", { name: "Leaving Hiker" });
    const posted = await send(me.cookie, "POST", `/v1/trails/${slug}/reviews`, { rating: 1, body: "One star from me.", hikedOn: "2026-05-05" });
    const { id: reviewId } = (await posted.json()) as { id: string };
    await send(staff, "POST", `/v1/moderation/review/${reviewId}`, { action: "approve" });
    // Pretend they wrote the community description, accepted by a moderator.
    const s = await send(me.cookie, "POST", `/v1/trails/${slug}/suggestions`, { field: "description", value: "A description by the leaver." });
    const { id: sid } = (await s.json()) as { id: string };
    await send(staff, "POST", `/v1/moderation/suggestion/${sid}`, { action: "accept" });
    // Renamed after writing it: the credit follows the new name, so leaving still removes it.
    await send(me.cookie, "PATCH", "/v1/me", { name: "Renamed Leaver" });
    expect(apiTrailSchema.parse(await (await api.app.request(`/v1/trails/${slug}`)).json()).descriptionBy).toEqual(["Renamed Leaver"]);
    const before = await api.database.db.select({ n: trails.ratingCount }).from(trails).where(eq(trails.slug, slug));

    expect((await send(me.cookie, "DELETE", "/v1/me", {})).status).toBe(400);
    expect((await send(me.cookie, "DELETE", "/v1/me", { confirm: "delete" })).status).toBe(200);

    expect((await api.app.request("/v1/me", { headers: browser({ cookie: me.cookie }) })).status).toBe(401);
    expect((await profile(me.handle)).status).toBe(404);
    const [r] = await api.database.db.select({ d: reviews.deletedAt }).from(reviews).where(eq(reviews.id, reviewId));
    expect(r?.d).not.toBeNull();
    const after = await api.database.db.select({ n: trails.ratingCount }).from(trails).where(eq(trails.slug, slug));
    expect(after[0]?.n).toBe((before[0]?.n ?? 0) - 1);
    const trail = apiTrailSchema.parse(await (await api.app.request(`/v1/trails/${slug}`)).json());
    expect(trail).toMatchObject({ description: "A description by the leaver.", descriptionBy: [FORMER_MEMBER] });
  });
});
