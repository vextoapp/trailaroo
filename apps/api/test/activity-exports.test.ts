import { type Db, sql } from "@trailaroo/db";
import FitParser from "fit-file-parser";
import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { deleteAccount } from "../src/me/routes";
import { browser, signIn, testApi, userId } from "./helpers";

let api: Awaited<ReturnType<typeof testApi>>;
let alex = "";
let sam = "";
let kim = "";
const T0 = Date.UTC(2026, 11, 1, 22, 0, 0);
const N = 100;
const LENGTH_M = 1000;

beforeAll(async () => {
  api = await testApi();
  alex = await signIn(api, "alex.exports@example.com", "192.0.2.90");
  sam = await signIn(api, "sam.exports@example.com", "192.0.2.91");
  kim = await signIn(api, "kim.exports@example.com", "192.0.2.92");
}, 60_000);
afterAll(() => api.database.close());

const call = (cookie: string, method: string, path: string, body?: object) =>
  api.app.request(path, { method, headers: browser({ cookie, ...(method === "GET" ? {} : { "Idempotency-Key": uuidv7() }) }), body: body ? JSON.stringify(body) : undefined });

const points = Array.from({ length: N }, (_, i) => [i, T0 + i * 1000, 149 + (i * LENGTH_M) / (N - 1) / 91_000, -35, 600 + (i % 50), 5, 1]);

/** A finished recording with 100 points, named and of the given activity. */
async function record(cookie: string, activity = "hiking", name: string | null = "Mt Ainslie loop") {
  const id = uuidv7();
  const owner = await userId(api, cookie);
  expect((await call(cookie, "POST", "/v1/activities", { id, owner, activity, trail: null, startedAt: T0 })).status).toBe(201);
  expect((await call(cookie, "POST", `/v1/activities/${id}/points`, { points })).status).toBe(200);
  expect((await call(cookie, "PATCH", `/v1/activities/${id}`, { endedAt: T0 + N * 1000, ...(name && { name }) })).status).toBe(200);
  return id;
}
const parseFit = async (res: Response) => {
  const fit = await new FitParser({ force: false }).parseAsync(Buffer.from(await res.arrayBuffer()));
  return { records: fit.records ?? [], session: fit.sessions?.[0] };
};

describe("GPX and FIT downloads", () => {
  it("serves GPX with every point, as an attachment named for the hike and day", async () => {
    const id = await record(alex);
    const res = await call(alex, "GET", `/v1/activities/${id}/gpx`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/gpx+xml");
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="Mt-Ainslie-loop-2026-12-02.gpx"');
    const gpx = await res.text();
    expect(gpx.match(/<trkpt /g)).toHaveLength(N);
    expect(gpx).toContain("<name>Mt Ainslie loop</name>");
  });

  it("dates the file by the local day in the launch region, not UTC", async () => {
    const id = uuidv7();
    const startedAt = Date.UTC(2026, 11, 17, 21, 30);
    await call(alex, "POST", "/v1/activities", { id, owner: await userId(api, alex), activity: "hiking", trail: null, startedAt });
    await call(alex, "POST", `/v1/activities/${id}/points`, { points: points.map(([seq, , ...rest]) => [seq, startedAt + (seq as number) * 1000, ...rest]) });
    await call(alex, "PATCH", `/v1/activities/${id}`, { endedAt: startedAt + N * 1000, name: "Dawn" });
    const res = await call(alex, "GET", `/v1/activities/${id}/gpx`);
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="Dawn-2026-12-18.gpx"');
  });

  it("falls back to the activity name for the file", async () => {
    const id = await record(alex, "walking", null);
    const res = await call(alex, "GET", `/v1/activities/${id}/fit`);
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="walking-2026-12-02.fit"');
  });

  it("serves a FIT file that parses back to the same track, distance and sport", async () => {
    const id = await record(alex);
    const res = await call(alex, "GET", `/v1/activities/${id}/fit`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/vnd.ant.fit");
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="Mt-Ainslie-loop-2026-12-02.fit"');
    const fit = await parseFit(res);
    expect(fit.records).toHaveLength(N);
    const a = fit.records[0];
    const b = fit.records[N - 1];
    expect(a?.position_lat).toBeCloseTo(-35, 5);
    expect(a?.position_long).toBeCloseTo(points[0]?.[2] as number, 5);
    expect(b?.position_lat).toBeCloseTo(-35, 5);
    expect(b?.position_long).toBeCloseTo(points[N - 1]?.[2] as number, 5);
    const detail = (await (await call(alex, "GET", `/v1/activities/${id}`)).json()) as { distanceM: number };
    expect(Math.abs((fit.session?.total_distance ?? 0) - detail.distanceM)).toBeLessThanOrEqual(1);
    expect(fit.session?.sport).toBe("hiking");
  });

  it("keeps a record's distance in step with the session total across a pause that jumped 1 km", async () => {
    const id = uuidv7();
    const jumped = points.map((p, i) => (i < 50 ? p : [p[0], p[1], (p[2] as number) + 0.011, ...p.slice(3)]));
    await call(alex, "POST", "/v1/activities", { id, owner: await userId(api, alex), activity: "hiking", trail: null, startedAt: T0 });
    await call(alex, "POST", `/v1/activities/${id}/points`, { points: jumped });
    await call(alex, "PATCH", `/v1/activities/${id}`, { endedAt: T0 + N * 1000, pauses: [{ from: T0 + 49_500, to: T0 + 50_500 }] });
    const fit = await parseFit(await call(alex, "GET", `/v1/activities/${id}/fit`));
    const last = fit.records[N - 1]?.distance ?? 0;
    expect(fit.session?.total_distance).toBeLessThan(1100);
    expect(Math.abs(last - (fit.session?.total_distance ?? 0))).toBeLessThanOrEqual(1);
  });

  it("writes heights and speeds outside FIT's plain fields without wrapping them", async () => {
    const id = uuidv7();
    // A shore walk below -500 m (impossible, but accepted) and a fast ride: plain altitude wraps below -500 and speed above 65.5 m/s.
    const odd = points.map((p, i) => [p[0], p[1], p[2], p[3], i === 1 ? -501 : i === 2 ? 13_000 : i === 3 ? 1e30 : 600, 5, i === 1 ? 70 : i === 3 ? 1e30 : 1]);
    await call(alex, "POST", "/v1/activities", { id, owner: await userId(api, alex), activity: "road-biking", trail: null, startedAt: T0 });
    await call(alex, "POST", `/v1/activities/${id}/points`, { points: odd });
    await call(alex, "PATCH", `/v1/activities/${id}`, { endedAt: T0 + N * 1000 });
    const { records } = await parseFit(await call(alex, "GET", `/v1/activities/${id}/fit`));
    const [plain, low, high, huge] = records as { altitude?: number; enhanced_altitude?: number; speed?: number; enhanced_speed?: number }[];
    const height = (r?: { altitude?: number; enhanced_altitude?: number }) => r?.enhanced_altitude ?? r?.altitude;
    const speed = (r?: { speed?: number; enhanced_speed?: number }) => r?.enhanced_speed ?? r?.speed;
    expect(height(plain)).toBeCloseTo(600, 0);
    expect(speed(plain)).toBeCloseTo(1, 2);
    expect(height(low)).toBeUndefined(); // FIT can't hold it: left out, not wrapped round to the top of the range
    expect(speed(low)).toBeCloseTo(70, 2);
    expect(height(high)).toBeCloseTo(13_000, 0);
    expect([height(huge), speed(huge)]).toEqual([undefined, undefined]);
  });

  it.each([["walking", "walking"], ["road-biking", "cycling"]])("a %s recording is %s in FIT", async (activity, sport) => {
    const id = await record(alex, activity);
    expect((await parseFit(await call(alex, "GET", `/v1/activities/${id}/fit`))).session?.sport).toBe(sport);
  });

  it("is 404 for another user, a deleted recording, or one that is not finished, and 401 signed out", async () => {
    const id = await record(alex);
    expect((await call(sam, "GET", `/v1/activities/${id}/gpx`)).status).toBe(404);
    expect((await call(sam, "GET", `/v1/activities/${id}/fit`)).status).toBe(404);
    expect((await call("", "GET", `/v1/activities/${id}/gpx`)).status).toBe(401);
    const open = uuidv7();
    await call(alex, "POST", "/v1/activities", { id: open, owner: await userId(api, alex), activity: "hiking", trail: null, startedAt: T0 });
    expect((await call(alex, "GET", `/v1/activities/${open}/gpx`)).status).toBe(404);
    await call(alex, "DELETE", `/v1/activities/${id}`);
    expect((await call(alex, "GET", `/v1/activities/${id}/gpx`)).status).toBe(404);
    expect((await call(alex, "GET", `/v1/activities/${id}/fit`)).status).toBe(404);
  });
});

describe("account data", () => {
  it("lists finished recordings in the export with points and GPX, and leaves out deleted ones", async () => {
    const keep = await record(sam);
    const gone = await record(sam);
    await call(sam, "DELETE", `/v1/activities/${gone}`);
    const open = uuidv7();
    await call(sam, "POST", "/v1/activities", { id: open, owner: await userId(api, sam), activity: "hiking", trail: null, startedAt: T0 });
    const exported = (await (await call(sam, "GET", "/v1/me/export")).json()) as { activities: { id: string; name: string; points: unknown[]; gpx: string }[] };
    expect(exported.activities.map((a: { id: string }) => a.id)).toEqual([keep]);
    const [a] = exported.activities;
    if (!a) throw new Error("no activity");
    expect(a.name).toBe("Mt Ainslie loop");
    expect(a.points).toHaveLength(N);
    expect(a.gpx).toContain("<trkpt ");
    expect((a.gpx.match(/<trkpt /g) ?? []).length).toBe(N);
  });

  it("deleting the account removes every recording's points and track", async () => {
    const ids = [await record(kim), await record(kim)];
    const open = uuidv7();
    await call(kim, "POST", "/v1/activities", { id: open, owner: await userId(api, kim), activity: "hiking", trail: null, startedAt: T0 });
    await call(kim, "POST", `/v1/activities/${open}/points`, { points: points.slice(0, 5) });
    expect((await call(kim, "DELETE", "/v1/me", { confirm: "delete" })).status).toBe(200);
    const rows = (await api.database.db.execute(sql`select count(*)::int as n from activity_points p join activities a on a.id = p.activity_id where a.user_id = ${await userIdOf("kim.exports@example.com")}`)) as unknown as { rows?: { n: number }[] } | { n: number }[];
    expect((Array.isArray(rows) ? rows : (rows.rows ?? []))[0]?.n).toBe(0);
    const acts = (await api.database.db.execute(sql`select id, geom is null as no_geom, last_position is null as no_pos, deleted_at is not null as deleted, name from activities where id in (${sql.join([...ids, open].map((i) => sql`${i}`), sql`, `)})`)) as unknown as { rows?: Record<string, unknown>[] } | Record<string, unknown>[];
    const list = Array.isArray(acts) ? acts : (acts.rows ?? []);
    expect(list).toHaveLength(3);
    for (const r of list) expect(r).toMatchObject({ no_geom: true, no_pos: true, deleted: true, name: null });
  });
});

describe("reading recordings", () => {
  it("never reads the track or last position where they aren't used", async () => {
    const id = await record(alex);
    api.queries.length = 0;
    expect((await call(alex, "GET", "/v1/me/activities")).status).toBe(200);
    expect((await call(alex, "GET", `/v1/activities/${id}`)).status).toBe(200);
    expect((await call(alex, "GET", `/v1/activities/${id}/gpx`)).status).toBe(200);
    expect((await call(alex, "GET", `/v1/activities/${id}/fit`)).status).toBe(200);
    expect((await call(alex, "GET", "/v1/me/export")).status).toBe(200);
    expect((await call(alex, "PATCH", `/v1/activities/${id}`, { endedAt: T0 + N * 1000 + 1000 })).status).toBe(200);
    const reads = api.queries.filter((q) => /^select/i.test(q) && /"(geom|last_position)"/.test(q));
    expect(reads).toEqual([]);
  });
});

describe("deleting an account with recordings", () => {
  it("clears the recordings in the one transaction that ends the sessions, so a failure leaves the account to try again", async () => {
    const lee = await signIn(api, "lee.exports@example.com", "192.0.2.93");
    const hike = await record(lee);
    const db = api.database.db;
    const pointsLeft = async () => {
      const rows = (await db.execute(sql`select count(*)::int as n from activity_points where activity_id = ${hike}`)) as unknown as { rows?: { n: number }[] } | { n: number }[];
      return (Array.isArray(rows) ? rows : (rows.rows ?? []))[0]?.n;
    };
    // The database fails part way through clearing the hikes.
    await db.execute(sql`create function fail_points_delete() returns trigger language plpgsql as $$ begin raise exception 'disk trouble'; end $$`);
    await db.execute(sql`create trigger fail_points_delete before delete on activity_points for each row execute function fail_points_delete()`);
    try {
      expect((await call(lee, "DELETE", "/v1/me", { confirm: "delete" })).status).toBe(500);
    } finally {
      await db.execute(sql`drop trigger fail_points_delete on activity_points`);
      await db.execute(sql`drop function fail_points_delete`);
    }
    // Nothing of it happened: still signed in, so the same request can be made again.
    expect((await call(lee, "GET", "/v1/me")).status).toBe(200);
    expect(await pointsLeft()).toBe(N);
    expect((await call(lee, "DELETE", "/v1/me", { confirm: "delete" })).status).toBe(200);
    expect((await call(lee, "GET", "/v1/me")).status).toBe(401);
    expect(await pointsLeft()).toBe(0);
  });

  it("refuses a create that was already past sign-in when the account was deleted", async () => {
    const pat = await signIn(api, "pat.exports@example.com", "192.0.2.94");
    const owner = await userId(api, pat);
    const db = api.database.db;
    // The deletion lands between the create's sign-in check and its insert.
    const late = new Proxy(db, {
      get(target, k, receiver) {
        if (k !== "transaction") return Reflect.get(target, k, receiver);
        return async (...args: Parameters<Db["transaction"]>) => {
          await deleteAccount({ db: target, store: api.store }, { id: owner, name: "Pat" });
          return target.transaction(...args);
        };
      },
    });
    const app = createApp({ db: late, auth: api.auth, sendEmail: async () => {}, store: api.store });
    const id = uuidv7();
    const res = await app.request("/v1/activities", { method: "POST", headers: browser({ cookie: pat, "Idempotency-Key": uuidv7() }), body: JSON.stringify({ id, owner, activity: "hiking", trail: null, startedAt: T0 }) });
    expect(res.status).toBe(401);
    const rows = (await db.execute(sql`select count(*)::int as n from activities where id = ${id}`)) as unknown as { rows?: { n: number }[] } | { n: number }[];
    expect((Array.isArray(rows) ? rows : (rows.rows ?? []))[0]?.n).toBe(0);
  });
});

async function userIdOf(email: string): Promise<string> {
  const rows = (await api.database.db.execute(sql`select id from "user" where email = ${email}`)) as unknown as { rows?: { id: string }[] } | { id: string }[];
  return (Array.isArray(rows) ? rows : (rows.rows ?? []))[0]?.id ?? "";
}
