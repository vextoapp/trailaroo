import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { z } from "zod";
import { FIXTURE_SLUG } from "./fixtures";
import { startGps, walk } from "./gps";

const positionSchema = z.tuple([z.number(), z.number()]);
type Position = z.infer<typeof positionSchema>;
const trailSchema = z.object({ lines: z.array(z.array(positionSchema)).min(1) });
const phoneDbSchema = z.object({
  recordings: z.array(z.object({ state: z.string(), gaps: z.array(z.object({ from: z.number(), to: z.number() })) })),
  points: z.array(z.object({ seq: z.number(), t: z.number(), lon: z.number(), lat: z.number() })),
});

const M_PER_DEG = 111_195.08;
const dist = (a: Position, b: Position) => Math.hypot((b[0] - a[0]) * Math.cos((a[1] * Math.PI) / 180), b[1] - a[1]) * M_PER_DEG;

/** The part of `line` from `fromM` to `toM` metres along it. */
function stretch(line: Position[], fromM: number, toM: number): Position[] {
  const out: Position[] = [];
  let run = 0;
  const point = (a: Position, b: Position, at: number): Position => {
    const f = at / dist(a, b);
    return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
  };
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1] as Position;
    const b = line[i] as Position;
    const len = dist(a, b);
    if (len === 0) continue;
    if (run + len > fromM && run < toM) {
      if (out.length === 0) out.push(point(a, b, Math.max(0, fromM - run)));
      out.push(run + len >= toM ? point(a, b, toM - run) : b);
    }
    run += len;
  }
  return out;
}

async function trailLine(page: Page): Promise<Position[]> {
  const res = await page.request.get(`/v1/trails/${FIXTURE_SLUG}`);
  expect(res.ok()).toBe(true);
  return trailSchema.parse(await res.json()).lines[0] as Position[];
}

/** The phone's own database: every recording and its points. */
const phoneDb = async (page: Page) =>
  phoneDbSchema.parse(
    await page.evaluate(
    () =>
      new Promise<{ recordings: unknown[]; points: unknown[] }>((resolve, reject) => {
        const open = indexedDB.open("trailaroo-rec");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const all = (store: string) =>
            new Promise<unknown[]>((res, rej) => {
              const r = db.transaction(store).objectStore(store).getAll();
              r.onsuccess = () => res(r.result);
              r.onerror = () => rej(r.error);
            });
          void Promise.all([all("recordings"), all("points")]).then(([recordings, points]) => {
            db.close();
            resolve({ recordings, points });
          }, reject);
        };
      }),
    ),
  );

const serious = async (page: Page) =>
  (await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()).violations.filter(
    (v) => v.impact === "serious" || v.impact === "critical",
  );

const distanceStat = (page: Page) => page.locator(".stat", { hasText: "distance" }).locator(".value");
const metres = async (page: Page) => Number.parseFloat((await distanceStat(page).innerText()).replace(/,/g, ""));

// Hundreds of fixes of page-clock time: slow when the whole suite runs at once.
test.setTimeout(120_000);

test("records a walk, keeps every point after leaving the page, and shows the gap", async ({ page, context }) => {
  const line = await trailLine(page);
  const first = stretch(line, 0, 200);
  // The 100 m between the two stretches is walked while no page is open: a gap, never distance.
  const second = stretch(line, 300, 400);
  expect(second.length).toBeGreaterThan(1);
  // Counts the positions the page is given, not the ones sent: the browser can give two that are alike as one.
  await page.addInitScript(() => {
    const watch = Geolocation.prototype.watchPosition;
    Geolocation.prototype.watchPosition = function (given, ...rest) {
      return watch.call(this, (p) => {
        sessionStorage.setItem("given", String(Number(sessionStorage.getItem("given")) + 1)); // it outlives the page
        sessionStorage.setItem("givenLast", `${p.coords.longitude},${p.coords.latitude}`);
        given(p);
      }, ...rest);
    };
  });
  const arrived = (at: Position) => expect.poll(() => page.evaluate(() => sessionStorage.getItem("givenLast")), { intervals: [5, 10, 20, 50] }).toBe(at.join());
  await startGps(context, page, first[0] as Position);
  await page.goto("/record");
  await page.getByRole("button", { name: "Start recording" }).click();
  await expect(distanceStat(page)).toHaveText("0 m");

  // A brisk 3 m/s keeps the fix count (and CI time) down; hiking still keeps every fix at that speed.
  await walk(context, page, first, { speedMps: 3, arrived });
  // Stats refresh at most every 5 s of page time: let one go by.
  await page.clock.runFor(6000);
  await expect.poll(() => metres(page)).toBeGreaterThanOrEqual(190);
  expect(await metres(page)).toBeLessThanOrEqual(210);
  const before = (await phoneDb(page)).points;

  await page.goto("about:blank");
  await context.setGeolocation({ longitude: (second[0] as Position)[0], latitude: (second[0] as Position)[1], accuracy: 5 });
  await page.goto("/record");
  // The recorder carries on by itself.
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Start recording" })).toHaveCount(0);
  await walk(context, page, second, { speedMps: 3, arrived });
  await page.clock.runFor(6000);
  // The app's own distance: both stretches, not the 100 m moved while away.
  expect(await metres(page)).toBeGreaterThan(285);
  expect(await metres(page)).toBeLessThan(315);

  await page.getByRole("button", { name: "Finish" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Finish" }).click();
  await expect(page.getByRole("heading", { name: "Hike summary" })).toBeVisible();
  // The summary: about 300 m (the jump across the time away isn't counted), and the one gap listed.
  const shown = Number.parseFloat(await page.locator(".big-stats .stat", { hasText: "Distance" }).locator(".value").innerText());
  expect(shown).toBeGreaterThan(285);
  expect(shown).toBeLessThan(315);
  await expect(page.getByRole("heading", { name: "Gaps" })).toBeVisible();
  await expect(page.getByText("Gap 1", { exact: true })).toBeVisible();
  await expect(page.getByText("Gap 2", { exact: true })).toHaveCount(0);

  // The same facts, from the phone's database.
  const db = await phoneDb(page);
  expect(db.recordings).toHaveLength(1);
  expect(db.recordings[0]?.state).toBe("finished");
  expect(db.recordings[0]?.gaps).toHaveLength(1);
  // Nothing from before leaving was lost: every earlier point is still there, with the same seq and time.
  expect(before.length).toBeGreaterThan(60);
  const have = new Set(db.points.map((p) => `${p.seq}@${p.t}`));
  for (const p of before) expect(have.has(`${p.seq}@${p.t}`)).toBe(true);
  // No point twice, no hole: seq runs 0..n-1.
  const seqs = db.points.map((p) => p.seq).sort((x, y) => x - y);
  expect(seqs).toEqual(seqs.map((_, i) => i));
  // Every position the page was given is stored, exactly (the default activity, hiking, keeps them all).
  expect(db.points.length).toBe(await page.evaluate(() => Number(sessionStorage.getItem("given"))));
  // The recorder resumed with new fixes after the old ones.
  const lastBefore = before.reduce((m, p) => Math.max(m, p.t), 0);
  const firstAfter = db.points.filter((p) => p.seq >= before.length).reduce((m, p) => Math.min(m, p.t), Number.POSITIVE_INFINITY);
  expect(Number.isFinite(firstAfter)).toBe(true);
  expect(firstAfter).toBeGreaterThan(lastBefore);
  // Resuming after the page was away always adds a gap (the time away), however short, so it needn't be over 60 s: it runs from the
  // last point before leaving to the first point after coming back (its length depends on how long that takes).
  const gap = db.recordings[0]?.gaps[0];
  expect(gap?.from).toBeGreaterThanOrEqual(lastBefore);
  expect(gap?.to).toBeLessThanOrEqual(firstAfter);
  // The replay path itself: the stored points walk both stretches, with one ~100 m jump across the time away.
  const pts = [...db.points].sort((a, b) => a.seq - b.seq).map((p) => [p.lon, p.lat] as Position);
  const legs = pts.slice(1).map((p, i) => dist(pts[i] as Position, p));
  const jump = legs[before.length - 1] as number;
  expect(jump).toBeGreaterThan(90);
  const walked = legs.reduce((sum, d) => sum + d, 0) - jump;
  expect(walked).toBeGreaterThan(285);
  expect(walked).toBeLessThan(315);
});

test("keeps every position when the phone is busy and they come late, in a bunch", async ({ page, context }) => {
  await startGps(context, page, [149.1, -35.3]);
  // One on time, then 20 more a second apart, 3 m each, all handed over at once at the end.
  await page.addInitScript(() => {
    // On the object itself, so it wins over startGps whichever runs first.
    navigator.geolocation.watchPosition = (given) => {
      const began = Date.now();
      const give = (i: number) => {
        const coords = { longitude: 149.1, latitude: -35.3 + (i * 3) / 111_195, accuracy: 5, altitude: null, altitudeAccuracy: null, heading: null, speed: null };
        given({ coords: { ...coords, toJSON: () => coords }, timestamp: began + i * 1000, toJSON: () => coords });
      };
      setTimeout(() => give(0), 100);
      setTimeout(() => {
        for (let i = 1; i <= 20; i++) give(i);
      }, 20_500);
      return 1;
    };
  });
  await page.goto("/record");
  await page.getByRole("button", { name: "Start recording" }).click();
  await expect(distanceStat(page)).toHaveText("0 m");
  await page.clock.runFor(27_000);
  await expect.poll(async () => (await phoneDb(page)).points.length).toBe(21);
  expect((await phoneDb(page)).recordings[0]?.gaps).toEqual([]);
  await page.getByRole("button", { name: "Finish" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Finish" }).click();
  await expect(page.locator(".big-stats .stat", { hasText: "Distance" }).locator(".value")).toHaveText(/^60\b/);
});

test("a new fix redraws only what moved on the map, and only for a frame or two", async ({ page, context }) => {
  const path = stretch(await trailLine(page), 0, 20);
  // MapLibre hands each changed map source to its worker as an "LD" message, and then draws every tile in view again.
  // Each frame it draws clears the canvas.
  await page.addInitScript(() => {
    const w = window as unknown as { drawn: { sources: number; frames: number } };
    w.drawn = { sources: 0, frames: 0 };
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, ...a: unknown[]) {
      if ((a[0] as { type?: string } | null)?.type === "LD") w.drawn.sources++;
      return (post as (...x: unknown[]) => void).apply(this, a);
    };
    const clear = WebGL2RenderingContext.prototype.clear;
    WebGL2RenderingContext.prototype.clear = function (this: WebGL2RenderingContext, mask: number) {
      w.drawn.frames++;
      clear.call(this, mask);
    };
  });
  const drawn = () => page.evaluate(() => ({ ...(window as unknown as { drawn: { sources: number; frames: number } }).drawn }));
  await startGps(context, page, path[0] as Position);
  await page.goto("/record");
  await page.getByRole("button", { name: "Start recording" }).click();
  await expect(async () => {
    await page.clock.runFor(1000);
    expect((await drawn()).sources).toBeGreaterThan(0);
  }).toPass();
  await walk(context, page, path, { speedMps: 1 });
  const before = await drawn();
  await walk(context, page, path.toReversed(), { speedMps: 1 });
  const after = await drawn();
  // 21 fixes: where they are each time, and the track every other second.
  const sources = (after.sources - before.sources) / 21, frames = (after.frames - before.frames) / 21;
  expect(sources).toBeGreaterThan(1);
  expect(sources).toBeLessThan(2);
  expect(frames).toBeGreaterThan(0);
  expect(frames).toBeLessThan(6);
});

test("auto-pauses when you stop, and moving time leaves the stop out", async ({ page, context }) => {
  const line = await trailLine(page);
  const path = stretch(line, 0, 60);
  await startGps(context, page, path[0] as Position);
  await page.goto("/record");
  await page.getByRole("button", { name: "Start recording" }).click();
  const end = await walk(context, page, path, { speedMps: 1.4 });
  // Stand still: the same fix again, a second at a time.
  for (let i = 0; i < 60; i++) {
    await context.setGeolocation({ longitude: end[0], latitude: end[1], accuracy: 5 });
    await page.clock.runFor(1000);
  }
  await page.clock.runFor(6000);
  await expect(page.getByText("Paused: not moving. Moving time is stopped.")).toBeVisible();
  const clock = (label: string) => page.locator(".stat", { hasText: label }).locator(".value").innerText();
  const secs = (t: string) => t.split(":").reduce((a, p) => a * 60 + Number(p), 0);
  const elapsed = secs(await clock("time"));
  const moving = secs(await clock("moving"));
  expect(elapsed).toBeGreaterThan(100);
  // Roughly 43 s of walking, then 60 s standing: moving time leaves out most of the stop.
  expect(moving).toBeLessThan(elapsed - 25);
});

test("the record screen passes axe in every state", async ({ page, context }) => {
  const line = await trailLine(page);
  const path = stretch(line, 0, 50);
  await startGps(context, page, path[0] as Position);
  await page.goto("/record");
  await expect(page.getByRole("button", { name: "Start recording" })).toBeVisible();
  expect(await serious(page)).toEqual([]);

  await page.getByRole("button", { name: "Start recording" }).click();
  await walk(context, page, path, { speedMps: 1.4 });
  await page.clock.runFor(6000);
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
  expect(await serious(page)).toEqual([]);

  await page.getByRole("button", { name: "Pocket" }).click();
  await expect(page.getByText("Tap to show the map")).toBeVisible();
  expect(await serious(page)).toEqual([]);
  await page.getByText("Tap to show the map").click();

  await page.getByRole("button", { name: "Finish" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  expect(await serious(page)).toEqual([]);
  await page.getByRole("dialog").getByRole("button", { name: "Finish" }).click();
  // The summary after Finish (record-upload.spec.ts checks it signed in and out too).
  await expect(page.getByRole("heading", { name: "Hike summary" })).toBeVisible();
  expect(await serious(page)).toEqual([]);
});
