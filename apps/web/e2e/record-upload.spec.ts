import AxeBuilder from "@axe-core/playwright";
import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import FitParser from "fit-file-parser";
import { z } from "zod";
import { newEmail, signInByEmail } from "./auth";
import { FIXTURE_SLUG } from "./fixtures";
import { startGps, walk } from "./gps";

const positionSchema = z.tuple([z.number(), z.number()]);
type Position = z.infer<typeof positionSchema>;
const trailSchema = z.object({ lines: z.array(z.array(positionSchema)).min(1) });
const phoneDbSchema = z.object({
  recordings: z.array(z.object({ id: z.string(), state: z.string() })),
  points: z.array(z.object({ seq: z.number() })),
});
const activitySchema = z.object({ id: z.string(), pointCount: z.number(), name: z.string().nullable() });

const M_PER_DEG = 111_195.08;
const dist = (a: Position, b: Position) => Math.hypot((b[0] - a[0]) * Math.cos((a[1] * Math.PI) / 180), b[1] - a[1]) * M_PER_DEG;

/** The first `toM` metres of the fixture trail. */
async function trailStart(page: Page, toM: number): Promise<Position[]> {
  const res = await page.request.get(`/v1/trails/${FIXTURE_SLUG}`);
  expect(res.ok()).toBe(true);
  const line = trailSchema.parse(await res.json()).lines[0] as Position[];
  const out: Position[] = [line[0] as Position];
  let run = 0;
  for (let i = 1; i < line.length && run < toM; i++) {
    const a = line[i - 1] as Position;
    const b = line[i] as Position;
    const len = dist(a, b);
    if (len === 0) continue;
    const f = Math.min(1, (toM - run) / len);
    out.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]);
    run += len;
  }
  return out;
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

/** Records a short walk along the fixture trail (fast, to keep tests short) and finishes it. `gps` must already be started. */
async function recordWalk(context: BrowserContext, page: Page, path: Position[], during?: () => Promise<void>) {
  await page.goto("/record");
  await page.getByRole("button", { name: "Start recording" }).click();
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
  await during?.();
  await walk(context, page, path, { speedMps: 3 });
  await page.getByRole("button", { name: "Finish" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Finish" }).click();
  await expect(page.getByRole("heading", { name: "Hike summary" })).toBeVisible();
}

/** The summary's visible save line, and its one live region (it changes only when the save state does). */
const saveLine = (page: Page) => page.locator(".save-status .status-line");
const saveAnnounced = (page: Page) => page.locator(".save-status").getByRole("status");
const saved = (page: Page) => expect(saveLine(page)).toHaveText("Saved to your account", { timeout: 30_000 });

async function serverActivity(page: Page, id: string) {
  const res = await page.request.get(`/v1/activities/${id}`);
  expect(res.ok()).toBe(true);
  return activitySchema.parse(await res.json());
}

/** Signs in, then records a short walk online and waits for it to be saved. Returns its id. */
async function savedHike(context: BrowserContext, page: Page, tag: string, metres = 60): Promise<string> {
  const path = await trailStart(page, metres);
  await startGps(context, page, path[0] as Position);
  await signInByEmail(page, newEmail(tag));
  await recordWalk(context, page, path);
  await saved(page);
  const id = (await phoneDb(page)).recordings[0]?.id;
  if (!id) throw new Error("no recording on the phone");
  return id;
}

// Fixes of page-clock time, sign-in and an upload: slow when the whole suite runs at once.
test.setTimeout(120_000);

test("records offline, then uploads every point exactly once when back online", async ({ page, context }) => {
  const path = await trailStart(page, 300);
  await startGps(context, page, path[0] as Position);
  await signInByEmail(page, newEmail("upload"));
  await recordWalk(context, page, path, () => context.setOffline(true));
  // Offline: the hike is kept on the phone, and the summary says what is still to go.
  await expect(saveLine(page)).toHaveText(/^Uploading \d+ pieces?$/);
  await expect(saveAnnounced(page)).toHaveCount(1);
  await expect(saveAnnounced(page)).toHaveText(/^Uploading \d+ pieces?$/);
  await expect(page.getByRole("button", { name: "Download GPX" })).toBeDisabled();
  await expect(page.getByText("Available once it's saved")).toBeVisible();

  await context.setOffline(false);
  await saved(page);
  await expect(saveAnnounced(page)).toHaveText("Saved to your account");
  await expect(saveAnnounced(page)).toHaveCount(1);
  const db = await phoneDb(page);
  expect(db.recordings).toHaveLength(1);
  const server = await serverActivity(page, db.recordings[0]?.id ?? "");
  expect(db.points.length).toBeGreaterThan(80);
  expect(server.pointCount).toBe(db.points.length);
});

test("a signed-out recording is kept on the phone and saved after signing in", async ({ page, context }) => {
  const path = await trailStart(page, 60);
  await startGps(context, page, path[0] as Position);
  await recordWalk(context, page, path);
  await expect(saveLine(page).first()).toHaveText("Sign in to save this hike");
  await expect(page.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/you");

  // It's in the logbook on this phone, marked as not saved yet.
  await page.goto("/you");
  const row = page.getByRole("link", { name: /Hiking/ });
  await expect(row).toBeVisible();
  await expect(row.getByText("On this phone, not saved yet")).toBeVisible();

  await signInByEmail(page, newEmail("later"));
  // Saved means every point reached the account. The row's label alone can blink out while the logbook works out
  // the new session, so the account is asked until it has them all.
  const db = await phoneDb(page);
  const id = db.recordings[0]?.id ?? "";
  await expect
    .poll(async () => {
      const res = await page.request.get(`/v1/activities/${id}`);
      return res.ok() ? activitySchema.parse(await res.json()).pointCount : -1;
    }, { timeout: 30_000 })
    .toBe(db.points.length);
  await expect(row).toBeVisible();
  await expect(row.getByText("On this phone, not saved yet")).toBeHidden({ timeout: 30_000 });
});

test("a hike on this phone opens from the logbook in flight mode, though its page was never opened", async ({ page, context }) => {
  const path = await trailStart(page, 60);
  await startGps(context, page, path[0] as Position);
  await recordWalk(context, page, path); // signed out: it's only on this phone
  await page.goto("/you");
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  const row = page.getByRole("link", { name: /Hiking/ });
  await expect(row).toBeVisible();
  await context.setOffline(true);
  await row.click();
  await expect(page).toHaveURL(/\/activities\?id=/);
  await expect(page.getByRole("heading", { name: "Hike summary" })).toBeVisible();
  await expect(page.getByLabel("Name")).toBeVisible(); // the phone's copy, not the offline page
  await context.setOffline(false);
});

test("the logbook lists the hike, and it opens", async ({ page, context }) => {
  const id = await savedHike(context, page, "logbook");
  // Rename it on the summary: the change is kept on the phone and sent to the account.
  await page.getByLabel("Name").fill("Foreshore stroll");
  await page.getByLabel("Activity type").selectOption("walking");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Changes saved")).toBeVisible();
  await expect.poll(async () => (await serverActivity(page, id)).name, { timeout: 30_000 }).toBe("Foreshore stroll");

  await page.goto("/you");
  const row = page.getByRole("link", { name: /Foreshore stroll/ });
  await expect(row).toBeVisible();
  await expect(row).toContainText("Walking");
  await row.click();
  await expect(page).toHaveURL(`/activities?id=${id}`);
  await expect(page.getByRole("heading", { name: "Hike summary" })).toBeVisible();
  await expect(page.getByLabel("Name")).toHaveValue("Foreshore stroll");
  await saved(page);

  // Not on this phone any more (another phone, or cleared data): it opens from the account.
  await page.evaluate(() => new Promise((resolve) => { const r = indexedDB.deleteDatabase("trailaroo-rec"); r.onsuccess = r.onerror = r.onblocked = resolve; }));
  await page.goto(`/activities?id=${id}`);
  await expect(page.getByRole("heading", { name: "Hike summary" })).toBeVisible();
  await expect(page.getByLabel("Name")).toHaveValue("Foreshore stroll");
  await page.goto("/you");
  await expect(page.getByRole("link", { name: /Foreshore stroll/ })).toBeVisible();
});

test("the GPX and FIT downloads parse", async ({ page, context }) => {
  const id = await savedHike(context, page, "downloads");
  const { pointCount } = await serverActivity(page, id);
  expect(pointCount).toBeGreaterThan(10);

  const gpxHref = await page.getByRole("link", { name: "Download GPX" }).getAttribute("href");
  expect(gpxHref).toBe(`/v1/activities/${id}/gpx`);
  const gpx = await page.request.get(gpxHref ?? "");
  expect(gpx.ok()).toBe(true);
  expect((await gpx.text()).match(/<trkpt /g)).toHaveLength(pointCount);

  const fitHref = await page.getByRole("link", { name: "Download FIT" }).getAttribute("href");
  expect(fitHref).toBe(`/v1/activities/${id}/fit`);
  const fit = await page.request.get(fitHref ?? "");
  expect(fit.ok()).toBe(true);
  const parsed = await new FitParser({ force: false }).parseAsync(Buffer.from(await fit.body()));
  expect(parsed.records ?? []).toHaveLength(pointCount);
});

test("deleting a hike removes it from the logbook", async ({ page, context }) => {
  const id = await savedHike(context, page, "delete");
  await page.getByRole("button", { name: "Delete this hike" }).click();
  const sheet = page.getByRole("dialog", { name: "Delete this hike?" });
  await expect(sheet).toBeVisible();
  await sheet.getByRole("button", { name: "Delete the hike" }).click();
  await expect(page).toHaveURL("/you");
  await expect(page.getByRole("heading", { name: "Logbook" })).toBeVisible();
  await expect(page.locator('a[href^="/activities?"]')).toHaveCount(0);
  // The phone keeps a tombstone (no points) only until the account's delete is sent.
  await expect.poll(async () => (await phoneDb(page)).recordings.length, { timeout: 30_000 }).toBe(0);
  expect((await phoneDb(page)).points).toHaveLength(0);
  await expect.poll(async () => (await page.request.get(`/v1/activities/${id}`)).status(), { timeout: 30_000 }).toBe(404);
});

test("the summary and logbook pass axe", async ({ page, context }) => {
  const path = await trailStart(page, 60);
  await startGps(context, page, path[0] as Position);
  await recordWalk(context, page, path);
  await page.clock.runFor(3000);
  expect(await serious(page)).toEqual([]);
  await page.getByRole("button", { name: "Delete this hike" }).click();
  await expect(page.getByRole("dialog", { name: "Delete this hike?" })).toBeVisible();
  expect(await serious(page)).toEqual([]);
  await page.getByRole("button", { name: "Keep it" }).click();

  await page.goto("/you");
  await expect(page.getByRole("link", { name: /Hiking/ })).toBeVisible();
  expect(await serious(page)).toEqual([]);
  await page.getByRole("link", { name: /Hiking/ }).click();
  await expect(page.getByRole("heading", { name: "Hike summary" })).toBeVisible();
  expect(await serious(page)).toEqual([]);
});

test("after Finish, Record another hike goes back to the start, and the next hike records", async ({ page, context }) => {
  const path = await trailStart(page, 30);
  await startGps(context, page, path[0] as Position);
  await recordWalk(context, page, path);
  await page.getByRole("button", { name: "Record another hike" }).click();
  await expect(page).toHaveURL("/record");
  await expect(page.getByRole("heading", { name: "Record", exact: true })).toBeFocused();
  await page.getByRole("button", { name: "Start recording" }).click();
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
  await walk(context, page, path.toReversed(), { speedMps: 3 });
  await page.getByRole("button", { name: "Finish" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Finish" }).click();
  await expect(page.getByRole("heading", { name: "Hike summary" })).toBeVisible();
  expect((await phoneDb(page)).recordings.filter((r) => r.state === "finished")).toHaveLength(2);
});


test("a hike the API refuses as invalid stops uploading, stays on the phone, and says so", async ({ page, context }) => {
  const path = await trailStart(page, 60);
  await startGps(context, page, path[0] as Position);
  await signInByEmail(page, newEmail("refused"));
  let refusals = 0;
  await page.route("**/v1/activities/*/points", (route) => {
    refusals++;
    return route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error: "invalid_request" }) });
  });
  await recordWalk(context, page, path);
  await expect(saveLine(page)).toHaveText("This hike couldn't be saved to your account. It's still on this phone.", { timeout: 30_000 });
  const sent = refusals;
  await page.clock.runFor(60_000);
  expect(refusals).toBe(sent);
  expect((await phoneDb(page)).points.length).toBeGreaterThan(5);
});

test("a hike that can't be loaded from the account offers Try again and the way back", async ({ page }) => {
  const id = "0190a1b2-0000-7000-8000-00000000abcd";
  await page.route(`**/v1/activities/${id}`, (route) => route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "unavailable" }) }));
  await page.goto(`/activities?id=${id}`);
  await expect(page.getByRole("heading", { name: "Hike summary" })).toBeVisible();
  await expect(page.getByText("Couldn't load this hike. Try again in a moment.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Back to your logbook" })).toHaveAttribute("href", "/you");
  expect(await serious(page)).toEqual([]);
  // The account answers again: it isn't there, which is a different message, with no Try again.
  await page.unroute(`**/v1/activities/${id}`);
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText("This hike isn't on this phone or in your account.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(0);
});

test("a hike deleted in the account while this phone records it leaves nothing on the phone after Finish", async ({ page, context }) => {
  const path = await trailStart(page, 120);
  await startGps(context, page, path[0] as Position);
  await signInByEmail(page, newEmail("gone"));
  await page.goto("/record");
  await page.getByRole("button", { name: "Start recording" }).click();
  await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible(); // it's stored by now
  await walk(context, page, path.slice(0, 2), { speedMps: 3 });
  const id = (await phoneDb(page)).recordings[0]?.id ?? "";
  await expect.poll(async () => (await page.request.get(`/v1/activities/${id}`)).status(), { timeout: 15_000 }).toBe(200);
  const res = await page.request.delete(`/v1/activities/${id}`, { headers: { "Idempotency-Key": crypto.randomUUID(), Origin: new URL(page.url()).origin } });
  expect(res.status()).toBe(200);
  // The next points to go up hear about it. Recording carries on.
  const refused = page.waitForResponse((r) => r.url().endsWith("/points") && r.status() === 410);
  await page.evaluate(() => dispatchEvent(new Event("online")));
  await refused;
  await walk(context, page, path.slice(1), { speedMps: 3 });
  await expect.poll(async () => (await phoneDb(page)).points.length).toBeGreaterThan(3);
  await page.getByRole("button", { name: "Finish" }).click();
  await expect(page.getByRole("dialog")).toContainText("This hike was deleted from your account, so finishing removes it from this phone too.");
  await expect(page.getByRole("dialog")).not.toContainText("saved");
  await page.getByRole("dialog").getByRole("button", { name: "Finish" }).click();
  await expect(page.getByText("This hike isn't on this phone or in your account.")).toBeVisible();
  await expect(page.locator("main").getByText(/saved/i)).toHaveCount(0);
  await expect.poll(async () => (await phoneDb(page)).points.length).toBe(0);
});

test("a hike deleted in the account while paused says so when finishing, though no more points come", async ({ page, context }) => {
  const path = await trailStart(page, 60);
  await startGps(context, page, path[0] as Position);
  await signInByEmail(page, newEmail("gonepaused"));
  await page.goto("/record");
  await page.getByRole("button", { name: "Start recording" }).click();
  await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible(); // it's stored by now
  const id = (await phoneDb(page)).recordings[0]?.id ?? "";
  await expect.poll(async () => (await page.request.get(`/v1/activities/${id}`)).status(), { timeout: 15_000 }).toBe(200);
  await walk(context, page, path, { speedMps: 3 });
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await expect(page.getByRole("button", { name: "Resume" })).toBeVisible();
  const res = await page.request.delete(`/v1/activities/${id}`, { headers: { "Idempotency-Key": crypto.randomUUID(), Origin: new URL(page.url()).origin } });
  expect(res.status()).toBe(200);
  const refused = page.waitForResponse((r) => r.url().endsWith("/points") && r.status() === 410);
  await page.evaluate(() => dispatchEvent(new Event("online")));
  await refused;
  await page.getByRole("button", { name: "Finish" }).click();
  await expect(page.getByRole("dialog")).toContainText("This hike was deleted from your account, so finishing removes it from this phone too.");
});
