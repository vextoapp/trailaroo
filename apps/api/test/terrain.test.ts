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

beforeAll(async () => {
  png = await terrarium();
  api = await testApi({}, undefined, createTerrain(loadTile));
  cookie = await signIn(api, "terrain.walker@example.com", "192.0.2.90");
}, 60_000);
afterAll(() => api.database.close());

const call = (method: string, path: string, body?: object) =>
  api.app.request(path, { method, headers: browser({ cookie, "Idempotency-Key": uuidv7() }), body: body ? JSON.stringify(body) : undefined });
/** Walks east across the tile from pixel 20 to pixel 220 (about 1.7 km at 1 m of rise per pixel), a point every 10 s. GPS heights say flat 600. */
const walkAndFinish = async () => {
  const id = uuidv7();
  await call("POST", "/v1/activities", { id, owner: await userId(api, cookie), activity: "hiking", trail: null, startedAt: T0 });
  const points = Array.from({ length: 41 }, (_, i) => [i, T0 + i * 10_000, lonOfPixel(20 + 5 * i), LAT, 600, 5, 1]);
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
  });

  it("falls back to the phone's heights when the terrain read fails or hangs", async () => {
    const id = await walkAndFinish();
    const db = api.database.db;
    const broken: Terrain = { elevationAt: () => Promise.reject(new Error("R2 is down")) };
    await finishActivity(db, id, broken);
    expect((await rowOf(id))?.climbSource).toBe("gps");

    await finishActivity(db, id, createTerrain(loadTile)); // and back again: finishing is safe to repeat
    expect((await rowOf(id))?.climbSource).toBe("terrain");

    const hung: Terrain = { elevationAt: () => new Promise(() => {}) };
    const started = Date.now();
    await finishActivity(db, id, hung, 50);
    expect(Date.now() - started).toBeLessThan(2000);
    expect((await rowOf(id))?.climbSource).toBe("gps");
  });
});
