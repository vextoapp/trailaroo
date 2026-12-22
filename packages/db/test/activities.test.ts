import { eq } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Database, openDatabase } from "../src/client";
import { activities, activityPoints, user } from "../src/schema";

let database: Database;
beforeAll(async () => {
  database = await openDatabase(process.env.TEST_DATABASE_URL ?? "pglite://memory");
  await database.migrate();
}, 60_000);
afterAll(() => database.close());

describe("activities tables", () => {
  it("applies defaults, keys points by (activity, seq), and cascades from the user", async () => {
    const { db } = database;
    const userId = `u-${uuidv7()}`;
    await db.insert(user).values({ id: userId, name: "Hiker", email: `${userId}@example.com`, handle: userId });
    const id = uuidv7();
    await db.insert(activities).values({ id, userId, activity: "hiking" });
    const t = new Date("2026-01-01T00:00:00Z");
    await db.insert(activityPoints).values([
      { activityId: id, seq: 0, t, lon: 149.1, lat: -35.3, accuracy: 5 },
      { activityId: id, seq: 1, t, lon: 149.1, lat: -35.3, accuracy: 5 },
    ]);
    const [row] = await db.select().from(activities).where(eq(activities.id, id));
    expect(row).toMatchObject({ pauses: [], autoPauses: [], gaps: [], waypoints: [], source: "web", contributes: true, visibility: "private", license: "CC-BY-SA-4.0" });
    await expect(db.insert(activityPoints).values({ activityId: id, seq: 1, t, lon: 0, lat: 0, accuracy: 1 })).rejects.toThrow();

    await db.delete(user).where(eq(user.id, userId));
    expect(await db.select().from(activities).where(eq(activities.id, id))).toEqual([]);
    expect(await db.select().from(activityPoints).where(eq(activityPoints.activityId, id))).toEqual([]);
  });
});
