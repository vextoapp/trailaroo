import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { FIXTURE_SLUG } from "./fixtures";
import { startGps, walk } from "./gps";

type Position = [lon: number, lat: number];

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
  const trail = (await res.json()) as { lines: Position[][] };
  return trail.lines[0] as Position[];
}

/** The phone's own database: every recording and its points. */
const phoneDb = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<{ recordings: { state: string; gaps: { from: number; to: number }[] }[]; points: { seq: number; t: number; lon: number; lat: number }[] }>((resolve, reject) => {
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
            resolve({ recordings, points } as never);
          }, reject);
        };
      }),
  );

const serious = async (page: Page) =>
  (await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()).violations.filter(
    (v) => v.impact === "serious" || v.impact === "critical",
  );

const distanceStat = (page: Page) => page.locator(".stat", { hasText: "distance" }).locator(".value");
const metres = async (page: Page) => Number.parseFloat((await distanceStat(page).innerText()).replace(/,/g, ""));

// Hundreds of fixes of page-clock time: slow when the whole suite runs at once.
test.setTimeout(120_000);

test("records a walk, keeps every point after a reload, and shows the gap", async ({ page, context }) => {
  const line = await trailLine(page);
  const first = stretch(line, 0, 200);
  const second = stretch(line, 200, 300);
  await startGps(context, page, first[0] as Position);
  await page.goto("/record");
  await page.getByRole("button", { name: "Start recording" }).click();
  await expect(distanceStat(page)).toHaveText("0 m");

  // Count every fix walk() hands the browser (the default activity, hiking, keeps every fix).
  let sent = 0;
  const setGeolocation = context.setGeolocation.bind(context);
  context.setGeolocation = (g) => {
    sent++;
    return setGeolocation(g);
  };

  await walk(context, page, first, { speedMps: 1.4 });
  // Stats refresh at most every 5 s of page time: let one go by.
  await page.clock.runFor(6000);
  await expect.poll(() => metres(page)).toBeGreaterThanOrEqual(190);
  expect(await metres(page)).toBeLessThanOrEqual(210);
  const before = (await phoneDb(page)).points;

  await page.reload();
  // The recorder carries on by itself.
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Start recording" })).toHaveCount(0);
  await walk(context, page, second, { speedMps: 1.4 });
  await page.clock.runFor(6000);

  await page.getByRole("button", { name: "Finish" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Finish" }).click();
  await expect(page.getByRole("heading", { name: "Recording finished" })).toBeVisible();

  // The summary screen is Task 12; until then the same facts come from the phone's database.
  // The summary assertions (distance within 5% of 300 m, one gap listed) move to Task 12's spec.
  const db = await phoneDb(page);
  expect(db.recordings).toHaveLength(1);
  expect(db.recordings[0]?.state).toBe("finished");
  expect(db.recordings[0]?.gaps).toHaveLength(1);
  // Nothing from before the reload was lost: every earlier point is still there, with the same seq and time.
  expect(before.length).toBeGreaterThan(100);
  const have = new Set(db.points.map((p) => `${p.seq}@${p.t}`));
  for (const p of before) expect(have.has(`${p.seq}@${p.t}`)).toBe(true);
  // No point twice, no hole: seq runs 0..n-1.
  const seqs = db.points.map((p) => p.seq).sort((x, y) => x - y);
  expect(seqs).toEqual(seqs.map((_, i) => i));
  // Every fix sent was kept, exactly. Two more are stored than walk() sent, both a position the browser reports when a
  // watch starts (it reads the device position straight away): the one set by startGps before the count began, when the
  // first watch started, and the one standing at the end of the first stretch, when the watch started again after the reload.
  expect(db.points.length).toBe(sent + 2);
  // The recorder resumed with new fixes after the old ones.
  const lastBefore = before.reduce((m, p) => Math.max(m, p.t), 0);
  const firstAfter = db.points.filter((p) => p.seq >= before.length).reduce((m, p) => Math.min(m, p.t), Number.POSITIVE_INFINITY);
  expect(Number.isFinite(firstAfter)).toBe(true);
  expect(firstAfter).toBeGreaterThan(lastBefore);
  // Resuming after a reload always adds a gap (the time away), however short, so it needn't be over 60 s: it runs from the
  // last point before the reload to the first point after it (its length depends on how long the reload takes).
  const gap = db.recordings[0]?.gaps[0];
  expect(gap?.from).toBeGreaterThanOrEqual(lastBefore);
  expect(gap?.to).toBeLessThanOrEqual(firstAfter);
  const pts = db.points.map((p) => [p.lon, p.lat] as Position);
  const walked = pts.slice(1).reduce((sum, p, i) => sum + dist(pts[i] as Position, p), 0);
  expect(walked).toBeGreaterThan(285);
  expect(walked).toBeLessThan(315);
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
  // The summary screen is Task 12: its axe check joins this one there. This is the post-finish state that exists today.
  await expect(page.getByRole("heading", { name: "Recording finished" })).toBeVisible();
  expect(await serious(page)).toEqual([]);
});
