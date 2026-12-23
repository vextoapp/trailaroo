import { activities, eq } from "@trailaroo/db";
import sharp from "sharp";
import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { finishActivity } from "../src/activities/finish";
import { createTerrain, type Terrain } from "../src/activities/terrain";
import { browser, signIn, testApi, userId } from "./helpers";

// Zoom-12 tile 3744/2477 covers Canberra's south (about 149.06 to 149.15 E). Its pixels rise 1 m per pixel west to east.
const TILE = { x: 3744, y: 2477 };
const WIDE = 256;
const terrarium = async () => {
  const raw = Buffer.alloc(WIDE * WIDE * 3);
  for (let py = 0; py < WIDE; py++)
    for (let px = 0; px < WIDE; px++) {
      const v = 1000 + px + 32768;
      raw.set([Math.floor(v / 256), v % 256, 0], (py * WIDE + px) * 3);
    }
  return new Uint8Array(await sharp(raw, { raw: { width: WIDE, height: WIDE, channels: 3 } }).png().toBuffer());
};
const lonOfPixel = (px: number) => ((TILE.x + (px + 0.5) / WIDE) / 4096) * 360 - 180;
const LAT = (() => {
  const n = 4096, y = TILE.y + 0.5;
  return (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI;
})();

let api: Awaited<ReturnType<typeof testApi>>;
let cookie = "";
let png: Uint8Array;
const T0 = Date.UTC(2026, 11, 2, 22, 0, 0);
const loadTile = (z: number, x: number, y: number) => Promise.resolve(z === 12 && x === TILE.x && y === TILE.y ? png : null);

/** The API's terrain: the tile, counted, unless a test swaps in another for a while. */
let reads = 0;
let swapped: Terrain | undefined;
beforeAll(async () => {
  png = await terrarium();
  const tile = createTerrain(loadTile);
  api = await testApi({}, undefined, {
    elevationAt: (p) => {
      reads++;
      return (swapped ?? tile).elevationAt(p);
    },
  });
  cookie = await signIn(api, "terrain.walker@example.com", "192.0.2.90");
}, 60_000);
afterAll(() => api.database.close());

const call = (method: string, path: string, body?: object) =>
  api.app.request(path, { method, headers: browser({ cookie, "Idempotency-Key": uuidv7() }), body: body ? JSON.stringify(body) : undefined });
/** Walks east across the tile from pixel 20 to pixel 220 (about 1.7 km at 1 m of rise per pixel), a point every 10 s. GPS heights say flat 600. */
const walk = () => Array.from({ length: 41 }, (_, i) => [i, T0 + i * 10_000, lonOfPixel(20 + 5 * i), LAT, 600, 5, 1]);
const walkAndFinish = async (points = walk()) => {
  const id = uuidv7();
  await call("POST", "/v1/activities", { id, owner: await userId(api, cookie), activity: "hiking", trail: null, startedAt: T0 });
  expect((await call("POST", `/v1/activities/${id}/points`, { points })).status).toBe(200);
  expect((await call("PATCH", `/v1/activities/${id}`, { endedAt: T0 + 400_000 })).status).toBe(200);
  return id;
};
const rowOf = async (id: string) => (await api.database.db.select().from(activities).where(eq(activities.id, id)))[0];

describe("createTerrain", () => {
  it("reads heights from the tile, and gives null where there is none", async () => {
    const t = createTerrain(loadTile);
    expect(await t.elevationAt([lonOfPixel(100), LAT])).toBeCloseTo(1100, 0);
    expect(await t.elevationAt([lonOfPixel(200), LAT])).toBeCloseTo(1200, 0);
    expect(await t.elevationAt([lonOfPixel(100) + 1, LAT])).toBeNull();
  });

  it("keeps the most recently used tiles and drops the least recently used", async () => {
    let reads = 0;
    const t = createTerrain(
      (z, x, y) => {
        reads++;
        return loadTile(z, x, y);
      },
      { cacheTiles: 2 },
    );
    const a: [number, number] = [lonOfPixel(100), LAT];
    const b: [number, number] = [lonOfPixel(100) + 1, LAT];
    const c: [number, number] = [lonOfPixel(100) + 2, LAT];
    await t.elevationAt(a);
    await t.elevationAt(b);
    await t.elevationAt(a); // A is now the more recently used
    expect(reads).toBe(2);
    await t.elevationAt(c); // pushes out B, not A
    expect(reads).toBe(3);
    await t.elevationAt(a);
    expect(reads).toBe(3); // A is still cached
    await t.elevationAt(b);
    expect(reads).toBe(4); // B was dropped
  });
});

describe("climb from terrain", () => {
  it("uses the terrain's heights when every place has them", async () => {
    const row = await rowOf(await walkAndFinish());
    expect(row?.climbSource).toBe("terrain");
    expect(Math.abs((row?.gainM ?? 0) - 200)).toBeLessThanOrEqual(5);
    expect(row?.lossM).toBe(0);
  });

  it("leaves out points too inaccurate to count for distance", async () => {
    // One fix 200 m out, far up the slope at pixel 250 (a GPS jump): it must not add 130 m up and down.
    const points = walk();
    points[10] = [10, T0 + 100_000, lonOfPixel(250), LAT, 600, 200, 1];
    const row = await rowOf(await walkAndFinish(points));
    expect(row?.climbSource).toBe("terrain");
    expect(Math.abs((row?.gainM ?? 0) - 200)).toBeLessThanOrEqual(5);
    expect(row?.lossM).toBe(0);
  });

  it("changing a finished hike's name, note or type doesn't measure it again", async () => {
    const id = await walkAndFinish();
    const before = reads;
    expect((await call("PATCH", `/v1/activities/${id}`, { name: "Renamed", note: "lovely", activity: "walking" })).status).toBe(200);
    // The phone sends its whole finish again with each edit: the same end time, pauses and gaps change nothing either.
    expect((await call("PATCH", `/v1/activities/${id}`, { endedAt: T0 + 400_000, name: "Renamed again", pauses: [], autoPauses: [], gaps: [] })).status).toBe(200);
    expect(reads).toBe(before);
    expect(await rowOf(id)).toMatchObject({ climbSource: "terrain", name: "Renamed again" });
  });

  it("keeps the terrain climb when it is worked out again and the terrain can't be read", async () => {
    const id = await walkAndFinish();
    const gain = (await rowOf(id))?.gainM;
    swapped = { elevationAt: () => Promise.reject(new Error("R2 is down")) };
    try {
      expect((await call("PATCH", `/v1/activities/${id}`, { endedAt: T0 + 390_000 })).status).toBe(200);
    } finally {
      swapped = undefined;
    }
    expect(await rowOf(id)).toMatchObject({ climbSource: "terrain", gainM: gain, durationS: 390 });
  });

  it("measures again from the GPS when the pauses or gaps change and the terrain can't be read", async () => {
    // A pause across the climb breaks the track there: the climb worked out for the unbroken track no longer fits.
    const id = await walkAndFinish();
    swapped = { elevationAt: () => Promise.reject(new Error("R2 is down")) };
    try {
      expect((await call("PATCH", `/v1/activities/${id}`, { endedAt: T0 + 400_000, pauses: [{ from: T0 + 100_000, to: T0 + 300_000 }] })).status).toBe(200);
    } finally {
      swapped = undefined;
    }
    expect((await rowOf(id))?.climbSource).toBe("gps");
  });

  it("marks the stats out of date with the change, so a retry after a failed finish works them out again", async () => {
    const id = await walkAndFinish();
    let release = () => {};
    let asked = () => {};
    const askedNow = new Promise<void>((r) => (asked = r));
    const tile = createTerrain(loadTile);
    swapped = {
      elevationAt: async (p) => {
        asked();
        await new Promise<void>((r) => (release = r));
        swapped = undefined;
        return tile.elevationAt(p);
      },
    };
    const finishing = call("PATCH", `/v1/activities/${id}`, { endedAt: T0 + 390_000 });
    await askedNow;
    // The new end time is committed and the stats aren't worked out yet: they say so, rather than look current.
    expect((await rowOf(id))?.durationS).toBeNull();
    release();
    expect((await finishing).status).toBe(200);
    expect((await rowOf(id))?.durationS).toBe(390);
  });

  it("reads the terrain without holding the hike's row, so other requests aren't kept waiting", async () => {
    const id = uuidv7();
    await call("POST", "/v1/activities", { id, owner: await userId(api, cookie), activity: "hiking", trail: null, startedAt: T0 });
    await call("POST", `/v1/activities/${id}/points`, { points: walk() });
    let release = () => {};
    let asked = () => {};
    const askedNow = new Promise<void>((r) => (asked = r));
    const tile = createTerrain(loadTile);
    swapped = {
      elevationAt: async (p) => {
        asked();
        await new Promise<void>((r) => (release = r));
        swapped = undefined;
        return tile.elevationAt(p);
      },
    };
    const finishing = call("PATCH", `/v1/activities/${id}`, { endedAt: T0 + 400_000 });
    await askedNow;
    const other = await Promise.race([Promise.resolve(call("GET", `/v1/activities/${id}`)).then((r) => r.status), new Promise((r) => setTimeout(() => r("waiting"), 2000))]);
    release();
    expect(other).toBe(200);
    expect((await finishing).status).toBe(200);
    expect((await rowOf(id))?.climbSource).toBe("terrain");
  });

  it("asks to try again, not success, when the hike keeps changing as it's worked out, and the same request then finishes it", async () => {
    const db = api.database.db;
    const tile = createTerrain(loadTile);
    const id = await walkAndFinish();
    let end = 0;
    /** Every try to work it out meets another change. */
    const churn: Terrain = {
      elevationAt: async (p) => {
        await db.update(activities).set({ autoPauses: [{ from: T0, to: T0 + ++end }] }).where(eq(activities.id, id));
        return tile.elevationAt(p);
      },
    };
    const send = (method: string, path: string, body: object, key: string) => api.app.request(path, { method, headers: browser({ cookie, "Idempotency-Key": key }), body: JSON.stringify(body) });
    for (const [method, path, body] of [
      ["PATCH", `/v1/activities/${id}`, { endedAt: T0 + 390_000 }],
      ["POST", `/v1/activities/${id}/points`, { points: [[41, T0 + 385_000, lonOfPixel(226), LAT, 641, 5, 1]] }],
    ] as const) {
      const key = uuidv7();
      swapped = churn;
      try {
        const res = await send(method, path, body, key);
        expect(res.status).toBe(409);
        expect(await res.json()).toEqual({ error: "try_again" });
      } finally {
        swapped = undefined;
      }
      expect((await rowOf(id))?.durationS).toBeNull();
      // The outbox sends the same request, with the same key, again.
      const res = await send(method, path, body, key);
      expect(res.status).toBe(200);
      expect(res.headers.get("Idempotent-Replay")).toBeNull();
      expect((await rowOf(id))?.durationS).toBe(390);
    }
  });

  it("doesn't read the terrain for a track too long to sample, so one finish can't tie up the API", async () => {
    // 600 points back and forth across the tile: about 4,800 km, which would be some 190,000 terrain reads.
    const points = Array.from({ length: 600 }, (_, i) => [i, T0 + i * 1000, lonOfPixel(i % 2 ? 250 : 5), LAT, 600 + (i % 2), 5, 1]);
    const before = reads;
    const row = await rowOf(await walkAndFinish(points));
    expect(reads).toBe(before);
    expect(row?.climbSource).toBe("gps");
  });

  it("falls back to the phone's heights when a tile is missing", async () => {
    const bare = await testApi({}, undefined, createTerrain(() => Promise.resolve(null)));
    const walker = await signIn(bare, "terrain.bare@example.com", "192.0.2.91");
    const id = uuidv7();
    const send = (method: string, path: string, body: object) => bare.app.request(path, { method, headers: browser({ cookie: walker, "Idempotency-Key": uuidv7() }), body: JSON.stringify(body) });
    await send("POST", "/v1/activities", { id, owner: await userId(bare, walker), activity: "hiking", trail: null, startedAt: T0 });
    await send("POST", `/v1/activities/${id}/points`, { points: Array.from({ length: 41 }, (_, i) => [i, T0 + i * 10_000, lonOfPixel(20 + 5 * i), LAT, 600 + i, 5, 1]) });
    expect((await send("PATCH", `/v1/activities/${id}`, { endedAt: T0 + 400_000 })).status).toBe(200);
    const [row] = await bare.database.db.select().from(activities).where(eq(activities.id, id));
    expect(row?.climbSource).toBe("gps");
    await bare.database.close();
  }, 60_000);

  it("falls back to the phone's heights when the terrain read fails or hangs", async () => {
    const db = api.database.db;
    const broken: Terrain = { elevationAt: () => Promise.reject(new Error("R2 is down")) };
    swapped = broken;
    let id: string;
    try {
      id = await walkAndFinish();
    } finally {
      swapped = undefined;
    }
    expect((await rowOf(id))?.climbSource).toBe("gps");

    await finishActivity(db, id, createTerrain(loadTile)); // and to terrain once it can be read: finishing is safe to repeat
    expect((await rowOf(id))?.climbSource).toBe("terrain");

    const hung: Terrain = { elevationAt: () => new Promise(() => {}) };
    const fresh = uuidv7();
    await call("POST", "/v1/activities", { id: fresh, owner: await userId(api, cookie), activity: "hiking", trail: null, startedAt: T0 });
    await call("POST", `/v1/activities/${fresh}/points`, { points: walk() });
    await db.update(activities).set({ endedAt: new Date(T0 + 400_000) }).where(eq(activities.id, fresh));
    const started = Date.now();
    await finishActivity(db, fresh, hung, 50);
    expect(Date.now() - started).toBeLessThan(2000);
    expect((await rowOf(fresh))?.climbSource).toBe("gps");
  });
});
