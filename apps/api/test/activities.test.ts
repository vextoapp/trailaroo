import { apiActivityDetailSchema, apiActivitySchema, myActivitiesSchema } from "@trailaroo/core/api";
import { distanceM, lineLengthM } from "@trailaroo/core/geo";
import { trailFile } from "@trailaroo/core/trails";
import { sql } from "@trailaroo/db";
import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { browser, signIn, testApi, userId } from "./helpers";

let api: Awaited<ReturnType<typeof testApi>>;
let alex = "";
let sam = "";
const owners = new Map<string, string>();
const T0 = Date.UTC(2026, 11, 1, 22, 0, 0);
const [trail] = trailFile.trails;

beforeAll(async () => {
  api = await testApi();
  alex = await signIn(api, "alex.activities@example.com", "192.0.2.80");
  sam = await signIn(api, "sam.activities@example.com", "192.0.2.81");
}, 60_000);
afterAll(() => api.database.close());

const call = (cookie: string, method: string, path: string, body?: object) =>
  api.app.request(path, { method, headers: browser({ cookie, ...(method === "GET" ? {} : { "Idempotency-Key": uuidv7() }) }), body: body ? JSON.stringify(body) : undefined });

/** A walk along one line of latitude, `n` points a second apart, about `lengthM` long, with a gentle climb. */
const line = (n: number, lengthM = 1000, from = 0, jumpAt = -1, jumpS = 0) =>
  Array.from({ length: n }, (_, k) => {
    const i = from + k;
    const sec = i + (jumpAt >= 0 && i >= jumpAt ? jumpS : 0);
    return [i, T0 + sec * 1000, 149 + (i * lengthM) / (n - 1) / 91_000, -35, 600 + (i % 100), 5, 1] as const;
  });
const start = async (cookie: string, id = uuidv7(), extra: object = {}) => {
  if (!owners.has(cookie)) owners.set(cookie, await userId(api, cookie));
  return call(cookie, "POST", "/v1/activities", { id, owner: owners.get(cookie), activity: "hiking", trail: null, startedAt: T0, ...extra });
};
const sendPoints = (cookie: string, id: string, points: readonly (readonly unknown[])[]) => call(cookie, "POST", `/v1/activities/${id}/points`, { points });
const geomPieces = async (id: string) => {
  const rows = (await api.database.db.execute(sql`select ST_NumGeometries(geom)::int as n from activities where id = ${id}`)) as unknown as { rows?: { n: number }[] } | { n: number }[];
  const list = Array.isArray(rows) ? rows : (rows.rows ?? []);
  return list[0]?.n;
};
const geomPoints = async (id: string) => {
  const rows = (await api.database.db.execute(sql`select ST_NPoints(geom)::int as n from activities where id = ${id}`)) as unknown as { rows?: { n: number }[] } | { n: number }[];
  return (Array.isArray(rows) ? rows : (rows.rows ?? []))[0]?.n;
};
const rowOf = async (id: string) => {
  const rows = (await api.database.db.execute(
    sql`select last_point_at, ST_X(last_position) as lon, ST_Y(last_position) as lat, geom is null as no_geom from activities where id = ${id}`,
  )) as unknown as { rows?: Record<string, unknown>[] } | Record<string, unknown>[];
  return (Array.isArray(rows) ? rows : (rows.rows ?? []))[0];
};

describe("activities", () => {
  it("only the owner can read, change or delete an activity", async () => {
    const id = uuidv7();
    expect((await start(alex, id)).status).toBe(201);
    expect((await call(sam, "GET", `/v1/activities/${id}`)).status).toBe(404);
    expect((await sendPoints(sam, id, line(3))).status).toBe(404);
    expect((await call(sam, "PATCH", `/v1/activities/${id}`, { name: "mine now" })).status).toBe(404);
    expect((await call(sam, "DELETE", `/v1/activities/${id}`)).status).toBe(404);
    // An id that's someone else's is its own answer, never a 404 (which an API without the route gives too).
    const taken = await start(sam, id);
    expect(taken.status).toBe(409);
    expect(await taken.json()).toEqual({ error: "taken" });
    expect((await call("", "GET", `/v1/activities/${id}`)).status).toBe(401);
    expect((await call(alex, "GET", `/v1/activities/${id}`)).status).toBe(200);
  });

  it("refuses a create meant for another account, without storing the answer for that key", async () => {
    const id = uuidv7();
    const key = uuidv7();
    const body = JSON.stringify({ id, owner: await userId(api, alex), activity: "hiking", trail: null, startedAt: T0 });
    const send = (cookie: string) => api.app.request("/v1/activities", { method: "POST", headers: browser({ cookie, "Idempotency-Key": key }), body });
    const wrong = await send(sam);
    expect(wrong.status).toBe(409);
    expect(await wrong.json()).toEqual({ error: "wrong_account" });
    expect(await rowOf(id)).toBeUndefined();
    expect((await send(alex)).status).toBe(201);
    expect((await call(sam, "GET", `/v1/activities/${id}`)).status).toBe(404);
  });

  it("starting twice gives the same activity, and an unknown trail is just left off", async () => {
    const id = uuidv7();
    const first = await start(alex, id, { trail: trail?.slug });
    expect(first.status).toBe(201);
    expect(apiActivitySchema.parse(await first.json())).toMatchObject({ id, trail: { slug: trail?.slug, name: trail?.name }, endedAt: null, pointCount: 0 });
    expect((await start(alex, id)).status).toBe(200);
    const other = apiActivitySchema.parse(await (await start(alex, uuidv7(), { trail: "no-such-trail" })).json());
    expect(other.trail).toBeNull();
  });

  it("stores each point once, however often a chunk is sent or re-cut", async () => {
    const id = uuidv7();
    await start(alex, id);
    const all = line(180);
    expect((await sendPoints(alex, id, all.slice(0, 120))).status).toBe(200);
    expect(await (await sendPoints(alex, id, all.slice(0, 120))).json()).toEqual({ ok: true, pointCount: 120 });
    expect(await (await sendPoints(alex, id, all.slice(60, 180))).json()).toEqual({ ok: true, pointCount: 180 });
  });

  it("keeps the last position for later safety features", async () => {
    const id = uuidv7();
    await start(alex, id);
    const all = line(50);
    await sendPoints(alex, id, all.slice(20, 50));
    await sendPoints(alex, id, all.slice(0, 20)); // an older chunk replayed later must not move it back
    const row = await rowOf(id);
    const last = all[49] as (typeof all)[number];
    expect(new Date(row?.last_point_at as string | Date).getTime()).toBe(last[1]);
    expect(row?.lon).toBeCloseTo(last[2], 6);
    expect(row?.lat).toBeCloseTo(last[3], 6);
  });

  it("works out stats and a track when finished", async () => {
    const id = uuidv7();
    await start(alex, id);
    // 1,000 points about a second apart over 1 km, with a 100 s manual pause in the middle.
    const pts = line(1000, 1000, 0, 500, 100);
    for (let i = 0; i < pts.length; i += 500) await sendPoints(alex, id, pts.slice(i, i + 500));
    const endedAt = T0 + 1099 * 1000;
    const res = await call(alex, "PATCH", `/v1/activities/${id}`, { endedAt, name: "  Morning loop ", pauses: [{ from: T0 + 499_500, to: T0 + 599_500 }] });
    expect(res.status).toBe(200);
    const done = apiActivitySchema.parse(await res.json());
    expect(done).toMatchObject({ name: "Morning loop", climbSource: "gps", durationS: 1099, pointCount: 1000 });
    expect(done.movingS).toBe((done.durationS as number) - 100);
    expect(Math.abs((done.distanceM as number) - 1000)).toBeLessThan(10);
    expect(done.gainM).toBeGreaterThan(0);
    expect(await geomPieces(id)).toBe(2);
    const detail = apiActivityDetailSchema.parse(await (await call(alex, "GET", `/v1/activities/${id}`)).json());
    expect(detail.points).toHaveLength(1000);
    expect(detail.points[0]).toEqual([T0, 149, -35, 600, 5]);
  });

  it("counts points that arrive after the finish in the stats", async () => {
    const id = uuidv7();
    await start(alex, id);
    const pts = line(3, 1000);
    await sendPoints(alex, id, pts.slice(0, 2));
    const done = apiActivitySchema.parse(await (await call(alex, "PATCH", `/v1/activities/${id}`, { endedAt: T0 + 2000 })).json());
    expect(Math.abs((done.distanceM as number) - 500)).toBeLessThan(10);
    expect((await sendPoints(alex, id, pts)).status).toBe(200); // seq 2 is new; 0 and 1 are a retry
    const after = apiActivitySchema.parse(await (await call(alex, "GET", `/v1/activities/${id}`)).json());
    expect(after.pointCount).toBe(3);
    expect(Math.abs((after.distanceM as number) - 1000)).toBeLessThan(10);
  });

  it("finishes a 12-hour recording in under 10 s", async () => {
    const id = uuidv7();
    const long = await signIn(api, "long.activities@example.com", "192.0.2.82");
    await start(long, id);
    // 43,200 points, a second apart. New accounts may make 120 writes an hour, so the chunks are the largest allowed.
    const pts = line(43_200, 30_000);
    for (let i = 0; i < pts.length; i += 600) expect((await sendPoints(long, id, pts.slice(i, i + 600))).status).toBe(200);
    const began = performance.now();
    const res = await call(long, "PATCH", `/v1/activities/${id}`, { endedAt: T0 + 43_199_000 });
    const tookMs = performance.now() - began;
    expect(res.status).toBe(200);
    expect(apiActivitySchema.parse(await res.json())).toMatchObject({ pointCount: 43_200, durationS: 43_199 });
    expect(await geomPieces(id)).toBe(1);
    expect(tookMs).toBeLessThan(10_000);
  }, 120_000);

  it("answers 410 to a late replay after the activity was deleted", async () => {
    const id = uuidv7();
    await start(alex, id);
    await sendPoints(alex, id, line(10));
    await call(alex, "PATCH", `/v1/activities/${id}`, { endedAt: T0 + 9000, name: "Secret place", note: "behind the shed", waypoints: [{ id: uuidv7(), t: T0, lon: 149, lat: -35 }] });
    expect((await call(alex, "DELETE", `/v1/activities/${id}`)).status).toBe(200);
    expect(await (await call(alex, "POST", `/v1/activities/${id}/points`, { points: line(3) })).json()).toEqual({ error: "deleted" });
    expect((await sendPoints(alex, id, line(3))).status).toBe(410);
    expect((await start(alex, id)).status).toBe(410);
    expect((await call(alex, "PATCH", `/v1/activities/${id}`, { name: "back" })).status).toBe(410);
    expect((await call(alex, "GET", `/v1/activities/${id}`)).status).toBe(404);
    const row = await rowOf(id);
    expect(row).toMatchObject({ no_geom: true, lon: null });
    const left = (await api.database.db.execute(sql`select (select count(*)::int from activity_points where activity_id = ${id}) as points, name, note, waypoints, deleted_at is not null as gone from activities where id = ${id}`)) as unknown as { rows?: Record<string, unknown>[] } | Record<string, unknown>[];
    expect((Array.isArray(left) ? left : (left.rows ?? []))[0]).toMatchObject({ points: 0, name: null, note: null, waypoints: [], gone: true });
  });

  it("leaves nothing behind when a delete lands at the same moment as a points upload or a finish", async () => {
    const racer = await signIn(api, "racer.activities@example.com", "192.0.2.84");
    // PGlite runs one query at a time, so the race is fired in both orders, many times; every ordering must end clean.
    for (let round = 0; round < 8; round++) {
      const id = uuidv7();
      await start(racer, id);
      await sendPoints(racer, id, line(5));
      const calls = [
        () => sendPoints(racer, id, line(5, 100, 5)),
        () => call(racer, "PATCH", `/v1/activities/${id}`, { endedAt: T0 + 9000 }),
        () => call(racer, "DELETE", `/v1/activities/${id}`),
      ];
      if (round % 2) calls.reverse();
      await Promise.all(calls.map((f) => f()));
      const left = (await api.database.db.execute(sql`select (select count(*)::int from activity_points where activity_id = ${id}) as points, last_position is null as no_pos, geom is null as no_geom, distance_m from activities where id = ${id}`)) as unknown as { rows?: Record<string, unknown>[] } | Record<string, unknown>[];
      expect((Array.isArray(left) ? left : (left.rows ?? []))[0]).toMatchObject({ points: 0, no_pos: true, no_geom: true, distance_m: null });
    }
  }, 60_000);

  it("refuses a finish time before the start", async () => {
    const id = uuidv7();
    await start(alex, id);
    const res = await call(alex, "PATCH", `/v1/activities/${id}`, { endedAt: T0 - 1000 });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_request" });
    expect(apiActivitySchema.parse(await (await call(alex, "GET", `/v1/activities/${id}`)).json()).endedAt).toBeNull();
  });

  it("refuses a finish so far from the start that its duration can't be stored", async () => {
    const id = uuidv7();
    await start(alex, id);
    const res = await call(alex, "PATCH", `/v1/activities/${id}`, { endedAt: T0 + 2_147_483_648_000 });
    expect(res.status).toBe(400);
    expect(apiActivitySchema.parse(await (await call(alex, "GET", `/v1/activities/${id}`)).json()).endedAt).toBeNull();
  });

  it("lists only your finished activities, newest first", async () => {
    const mine = await signIn(api, "lister.activities@example.com", "192.0.2.83");
    const ids = [uuidv7(), uuidv7(), uuidv7()];
    for (const [i, id] of ids.entries()) {
      await start(mine, id, { startedAt: T0 + i * 86_400_000 });
      await sendPoints(mine, id, line(5, 100).map((p) => [p[0], p[1] + i * 86_400_000, p[2], p[3], p[4], p[5], p[6]]));
    }
    await call(mine, "PATCH", `/v1/activities/${ids[0]}`, { endedAt: T0 + 4000 });
    await call(mine, "PATCH", `/v1/activities/${ids[1]}`, { endedAt: T0 + 86_400_000 + 4000 });
    // ids[2] is still being recorded, so it is not listed.
    const list = myActivitiesSchema.parse(await (await call(mine, "GET", "/v1/me/activities")).json());
    expect(list.activities.map((a) => a.id)).toEqual([ids[1], ids[0]]);
    // The list names whose it is, so the phone never takes another account's list as this one's.
    expect(list.account).toBe(await userId(api, mine));
    const theirs = myActivitiesSchema.parse(await (await call(sam, "GET", "/v1/me/activities")).json());
    expect(theirs.account).toBe(await userId(api, sam));
    expect(theirs.activities.some((a) => ids.includes(a.id))).toBe(false);
    expect((await call("", "GET", "/v1/me/activities")).status).toBe(401);
  });

  it("refuses points in the wrong shape", async () => {
    const id = uuidv7();
    await start(alex, id);
    const bad = async (points: unknown[]) => {
      const res = await call(alex, "POST", `/v1/activities/${id}/points`, { points });
      expect(await res.json()).toEqual({ error: "invalid_request" });
      expect(res.status).toBe(400);
    };
    await bad([[0, T0, 149, -35, null, 5]]); // 6 values
    await bad([[0, T0, 200, -35, null, 5, null]]); // longitude out of range
    await bad([[0, T0, 149, -95, null, 5, null]]); // latitude out of range
    await bad([[-1, T0, 149, -35, null, 5, null]]); // negative seq
    await bad([[0, T0, 149, -35, null, -1, null]]); // negative accuracy
    await bad([[0, T0, 149, -35, null, 5, 1e39]]); // a speed Postgres' real can't hold
    await bad([[0, T0, 149, -35, -1e39, 5, null]]); // and a height
    await bad([[0, T0, 149, -35, null, 1e39, null]]); // and an accuracy
    await bad([]);
    await bad(line(601).map((p) => [...p]));
  });

  it("lists the new routes in the OpenAPI document", async () => {
    const doc = (await (await api.app.request("/v1/openapi.json")).json()) as { paths: Record<string, object> };
    expect(Object.keys(doc.paths)).toEqual(expect.arrayContaining(["/v1/activities", "/v1/activities/{id}", "/v1/activities/{id}/points", "/v1/me/activities"]));
    for (const [path, method] of [["/v1/activities/{id}", "patch"], ["/v1/activities/{id}/points", "post"]] as const) expect(doc.paths[path]).toHaveProperty([method, "responses", "409"]);
  });

  describe("repairing gaps", () => {
    /** Two stretches of the trail with the walk between them missing: `gapAt` is where it stops and starts again, in points of the line. */
    const along = trail?.lines[0] as [number, number][];
    const gapPoints = (a: number, b: number) =>
      [a - 1, a, b, b + 1].map((k, i) => [i, T0 + (i < 2 ? i : 598 + i) * 1000, along[k]?.[0], along[k]?.[1], 600, 5, 1] as const);
    const gapOf = (a: number, b: number, extra: object) => ({ from: T0 + 1000, to: T0 + 600_000, fromAt: along[a], toAt: along[b], ...extra });
    const walked = (a: number, b: number) => lineLengthM(along.slice(a, b + 1));
    const finish = (id: string, gaps: object[]) => call(alex, "PATCH", `/v1/activities/${id}`, { endedAt: T0 + 601_000, pauses: [], autoPauses: [], gaps });
    const recorded = async (slug: string | null = trail?.slug ?? null) => {
      const id = uuidv7();
      await start(alex, id, { trail: slug });
      await sendPoints(alex, id, gapPoints(2, 12));
      return id;
    };

    it("a gap repaired along the trail adds its length as estimated distance", async () => {
      const id = await recorded();
      // What the phone says it adds is never used.
      const res = await finish(id, [gapOf(2, 12, { repair: "trail", addedM: 999_999 })]);
      expect(res.status).toBe(200);
      const a = apiActivitySchema.parse(await res.json());
      expect(Math.abs((a.estimatedM ?? 0) - walked(2, 12))).toBeLessThan(5);
      expect(a.gaps[0]).toMatchObject({ repair: "trail" });
      expect(Math.abs((a.gaps[0]?.addedM ?? 0) - walked(2, 12))).toBeLessThan(5);
      expect(a.distanceM).toBeLessThan(200);
      // The track follows the trail over the gap, in one piece; the recorded points are untouched.
      expect(await geomPieces(id)).toBe(1);
      expect(await geomPoints(id)).toBeGreaterThan(8);
      const detail = apiActivityDetailSchema.parse(await (await call(alex, "GET", `/v1/activities/${id}`)).json());
      expect(detail.points).toHaveLength(4);
    });

    it("sending the same finish again changes nothing, whatever length the phone gives", async () => {
      const id = await recorded();
      const first = apiActivitySchema.parse(await (await finish(id, [gapOf(2, 12, { repair: "trail", addedM: 1 })])).json());
      const again = apiActivitySchema.parse(await (await finish(id, [gapOf(2, 12, { repair: "trail", addedM: 2 })])).json());
      expect(again.gaps).toEqual(first.gaps);
      expect(again.estimatedM).toBe(first.estimatedM);
    });

    it("works out a straight line itself, and adds nothing for a gap left as it is", async () => {
      const id = await recorded(null);
      const straight = distanceM(along[2] as [number, number], along[12] as [number, number]);
      const a = apiActivitySchema.parse(await (await finish(id, [gapOf(2, 12, { repair: "straight", addedM: 5 })])).json());
      expect(Math.abs((a.estimatedM ?? 0) - straight)).toBeLessThan(1);
      const b = apiActivitySchema.parse(await (await finish(id, [gapOf(2, 12, { repair: "none", addedM: 5 })])).json());
      expect(b.estimatedM).toBe(0);
      expect(await geomPieces(id)).toBe(2);
    });

    it("leaves a gap open when it can't be followed along the trail", async () => {
      for (const [slug, fromAt] of [[null, along[2]], [trail?.slug ?? null, [150, -34]]] as const) {
        const id = await recorded(slug);
        const a = apiActivitySchema.parse(await (await finish(id, [gapOf(2, 12, { repair: "trail", addedM: 700, fromAt })])).json());
        expect(a.estimatedM).toBe(0);
        expect(a.gaps[0]?.addedM).toBeUndefined();
        expect(await geomPieces(id)).toBe(2);
      }
    });

    describe("one choice at a time (gapRepairs)", () => {
      const twoGaps = [gapOf(2, 12, {}), gapOf(12, 20, { from: T0 + 600_500, to: T0 + 600_900 })];
      const choose = (id: string, ...gapRepairs: object[]) => call(alex, "PATCH", `/v1/activities/${id}`, { gapRepairs });
      const read = async (res: Response) => {
        expect(res.status).toBe(200);
        return apiActivitySchema.parse(await res.json());
      };

      it("changes only the gap it names, so two phones' choices for two gaps both stay", async () => {
        const id = await recorded();
        await finish(id, twoGaps);
        await read(await choose(id, { from: T0 + 1000, repair: "trail" }));
        const a = await read(await choose(id, { from: T0 + 600_500, repair: "straight" }));
        expect(a.gaps.map((g) => g.repair)).toEqual(["trail", "straight"]);
        expect(Math.abs((a.gaps[0]?.addedM ?? 0) - walked(2, 12))).toBeLessThan(5);
        expect(a.estimatedM).toBe(Math.round((a.gaps[0]?.addedM ?? 0) + (a.gaps[1]?.addedM ?? 0)));
        // Changed back: its length goes with it.
        const b = await read(await choose(id, { from: T0 + 1000, repair: "none" }));
        expect(b.gaps[0]).toEqual({ ...twoGaps[0], repair: "none" });
        expect(b.gaps[1]?.repair).toBe("straight");
      });

      it("ignores a gap that isn't there, and works nothing out again for it or for the same choice", async () => {
        const id = await recorded();
        await finish(id, twoGaps);
        const before = await read(await choose(id, { from: T0 + 1000, repair: "straight" }));
        // A mark on the stats that working them out again would write over.
        await api.database.db.execute(sql`update activities set distance_m = 123456 where id = ${id}`);
        const after = await read(await choose(id, { from: T0 + 1000, repair: "straight" }, { from: T0 + 7, repair: "trail" }));
        expect(after.gaps).toEqual(before.gaps);
        expect(after.distanceM).toBe(123_456);
        expect((await read(await choose(id, { from: T0 + 1000, repair: "none" }))).distanceM).not.toBe(123_456);
      });

      it("sent with a whole list, is applied to that list", async () => {
        const id = await recorded();
        await finish(id, [gapOf(2, 12, { repair: "none" })]);
        const a = await read(await call(alex, "PATCH", `/v1/activities/${id}`, { gaps: twoGaps, gapRepairs: [{ from: T0 + 600_500, repair: "straight" }] }));
        expect(a.gaps.map((g) => g.repair)).toEqual([undefined, "straight"]);
      });

      it("refuses anything but a gap's start and a choice", async () => {
        const id = await recorded();
        await finish(id, twoGaps);
        for (const bad of [{ from: T0 + 1000 }, { from: T0 + 1000, repair: "walk" }, { from: "1", repair: "none" }, { from: T0 + 1000, repair: "straight", addedM: 5 }]) expect((await choose(id, bad)).status).toBe(400);
        expect((await choose(id, ...Array.from({ length: 501 }, (_, k) => ({ from: k, repair: "none" })))).status).toBe(400);
      });
    });

    it("never stores the length the phone gives, even before the finish works it out", async () => {
      const id = await recorded();
      const res = await call(alex, "PATCH", `/v1/activities/${id}`, { gaps: [gapOf(2, 12, { repair: "trail", addedM: 999_999 })] });
      expect(apiActivitySchema.parse(await res.json()).gaps).toEqual([gapOf(2, 12, { repair: "trail" })]);
    });

    it("refuses a gap that isn't on Earth", async () => {
      const id = await recorded(null);
      for (const at of [[181, -34], [-181, -34], [150, 91], [150, -91], [1e308, 0]]) {
        expect((await finish(id, [gapOf(2, 12, { repair: "straight", fromAt: at })])).status).toBe(400);
        expect((await finish(id, [gapOf(2, 12, { repair: "straight", toAt: at })])).status).toBe(400);
      }
    });

    it("caps an estimated distance too long to store", async () => {
      const id = await recorded(null);
      const round = { repair: "straight", fromAt: [0, 0], toAt: [180, 0] };
      const res = await finish(id, Array.from({ length: 500 }, (_, k) => gapOf(2, 12, { ...round, from: T0 + 1000 + k, to: T0 + 1001 + k })));
      expect(res.status).toBe(200);
      expect(apiActivitySchema.parse(await res.json()).estimatedM).toBe(2_147_483_647);
    });

    it("breaks the GPX track at a gap filled along the trail, so nobody follows a line across country", async () => {
      const id = await recorded();
      const segments = async () => ((await (await call(alex, "GET", `/v1/activities/${id}/gpx`)).text()).match(/<trkseg>/g) ?? []).length;
      await finish(id, [gapOf(2, 12, { repair: "trail" })]);
      expect(await segments()).toBe(2);
      await finish(id, [gapOf(2, 12, { repair: "straight" })]);
      expect(await segments()).toBe(1);
      await finish(id, [gapOf(2, 12, { repair: "none" })]);
      expect(await segments()).toBe(2);
    });

    it("repairs 500 gaps on a long trail without holding up other requests", async () => {
      const long = trailFile.trails.toSorted((a, b) => b.lengthM - a.lengthM)[0];
      const id = uuidv7();
      await start(alex, id, { trail: long?.slug });
      await sendPoints(alex, id, gapPoints(2, 12));
      const ends = { fromAt: long?.lines[0]?.[0], toAt: long?.lines.at(-1)?.at(-1) };
      const gaps = Array.from({ length: 500 }, (_, k) => gapOf(2, 12, { ...ends, repair: "trail", from: T0 + 1000 + k, to: T0 + 1001 + k }));
      let longest = 0, last = performance.now();
      const beat = setInterval(() => { longest = Math.max(longest, performance.now() - last); last = performance.now(); }, 5);
      const res = await finish(id, gaps);
      clearInterval(beat);
      expect(res.status).toBe(200);
      expect(longest).toBeLessThan(500);
    });
  });
});
