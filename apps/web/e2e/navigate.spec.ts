import AxeBuilder from "@axe-core/playwright";
import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import { z } from "zod";
import { newEmail, signInByEmail } from "./auth";
import { FIXTURE_SLUG } from "./fixtures";
import { startGps, walk as walkPlayed } from "./gps";
import { serveMap } from "./map-fixture";

const positionSchema = z.tuple([z.number(), z.number()]);
type Position = z.infer<typeof positionSchema>;
const trailSchema = z.object({ lines: z.array(z.array(positionSchema)).min(1) });

/** Long walks, so without the map's animation frames. */
const walk: typeof walkPlayed = (context, page, path, o) => walkPlayed(context, page, path, { ...o, skipFrames: true });

const M_PER_DEG = 111_195.08;
const lonM = (lat: number) => M_PER_DEG * Math.cos((lat * Math.PI) / 180);
const dist = (a: Position, b: Position) => Math.hypot((b[0] - a[0]) * lonM(a[1]), (b[1] - a[1]) * M_PER_DEG);

/** The part of `line` from `fromM` to `toM` metres along it. */
function stretch(line: Position[], fromM: number, toM: number): Position[] {
  const out: Position[] = [];
  let run = 0;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1] as Position, b = line[i] as Position;
    const len = dist(a, b);
    if (len === 0) continue;
    const point = (at: number): Position => [a[0] + ((b[0] - a[0]) * at) / len, a[1] + ((b[1] - a[1]) * at) / len];
    if (run + len > fromM && run < toM) {
      if (out.length === 0) out.push(point(Math.max(0, fromM - run)));
      out.push(run + len >= toM ? point(toM - run) : b);
    }
    run += len;
  }
  return out;
}
/** How far `p` is from the line. */
const offLine = (p: Position, line: Position[]) =>
  Math.min(
    ...line.slice(1).map((b, i) => {
      const a = line[i] as Position, k = lonM(p[1]);
      const dx = (b[0] - a[0]) * k, dy = (b[1] - a[1]) * M_PER_DEG, px = (p[0] - a[0]) * k, py = (p[1] - a[1]) * M_PER_DEG;
      const t = Math.max(0, Math.min(1, (px * dx + py * dy) / (dx * dx + dy * dy || 1)));
      return Math.hypot(px - t * dx, py - t * dy);
    }),
  );
/** `m` metres from `p` at right angles to the way the line runs there, on the side that leads away from all of it. */
function aside(line: Position[], p: Position, m: number): Position {
  const next = line[line.findIndex((_, i) => i > 0 && offLine(p, line.slice(i - 1, i + 1)) < 0.5)] as Position;
  const k = lonM(p[1]);
  const dx = (next[0] - p[0]) * k, dy = (next[1] - p[1]) * M_PER_DEG, len = Math.hypot(dx, dy);
  const side = (s: number): Position => [p[0] + (s * m * dy) / len / k, p[1] - (s * m * dx) / len / M_PER_DEG];
  return offLine(side(1), line) >= offLine(side(-1), line) ? side(1) : side(-1);
}
/** Repeatable random numbers in [0, 1). */
const seeded = (seed: number) => () => {
  seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
  return seed / 2_147_483_648;
};

async function trailLines(page: Page, slug: string): Promise<Position[][]> {
  const res = await page.request.get(`/v1/trails/${slug}`);
  expect(res.ok()).toBe(true);
  return trailSchema.parse(await res.json()).lines;
}
const trailLine = async (page: Page) => (await trailLines(page, FIXTURE_SLUG))[0] as Position[];
const serious = async (page: Page) =>
  (await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()).violations.filter((v) => v.impact === "serious" || v.impact === "critical");

const banner = (page: Page) => page.getByRole("heading", { name: /^You're .+ off the trail$/ });
const progress = (page: Page) => page.getByRole("region", { name: "Along the trail" });
/** Starts recording along the fixture trail and walks its first `m` metres. */
async function follow(context: BrowserContext, page: Page, m = 100) {
  const line = await trailLine(page);
  await startGps(context, page, line[0] as Position);
  await page.goto(`/record?trail=${FIXTURE_SLUG}`);
  await expect(page.getByText("Hermitage Foreshore")).toBeVisible();
  await page.getByRole("button", { name: "Start recording" }).click();
  await expect(progress(page)).toBeVisible();
  const end = await walk(context, page, stretch(line, 0, m), { speedMps: 3 });
  await page.clock.runFor(6000);
  // Chrome's emulated GPS reports "unavailable" just before each new position, so "No GPS signal" shows until that fix is
  // stored. On a slow machine storing falls behind the page clock: wait for the last one.
  await expect(page.getByRole("heading", { name: "No GPS signal" })).toHaveCount(0);
  return { line, end };
}
/** Walks straight from `a` to `b`, a metre a second. */
const leave = (context: BrowserContext, page: Page, a: Position, b: Position) => walk(context, page, [a, b], { speedMps: 1 });
/** Metres along the fixture where it runs straight, so a step to the side really is that far from it (at 100 m it bends). */
const STRAIGHT_M = 140;
/** Waits until the service worker controls the page, so a reload works offline. */
const offlineReady = (page: Page) => page.waitForFunction(() => navigator.serviceWorker.ready.then(() => !!navigator.serviceWorker.controller));

test.setTimeout(120_000);
// Following a trail downloads it: never from the real tile server.
test.beforeEach(async ({ context }) => { await serveMap(context); });

test("Start this trail opens the recorder following it", async ({ page, context }) => {
  const line = await trailLine(page);
  await startGps(context, page, line[0] as Position);
  await page.goto(`/trails/${FIXTURE_SLUG}`);
  await page.getByRole("link", { name: "Start this trail" }).click();
  await expect(page).toHaveURL(new RegExp(`/record\\?trail=${FIXTURE_SLUG}$`));
  await expect(page.getByText("Hermitage Foreshore")).toBeVisible();
  await expect(page.getByRole("switch", { name: "Wrong-turn alerts" })).toBeChecked();
  await page.getByRole("button", { name: "Start recording" }).click();
  await expect(progress(page)).toBeVisible(); // recording has begun: a step before that is never seen
  await walk(context, page, stretch(line, 0, 300), { speedMps: 3 });
  await page.clock.runFor(6000);
  // Along the trail's published length, about 2% more than its simplified line on the map.
  await expect(progress(page).locator(".stat", { hasText: "done" })).toContainText(/3[01]0 m/);
  await expect(progress(page).locator(".stat", { hasText: "to go" }).first()).toContainText("1.4 km");
  await expect(progress(page).getByText(/sunset/)).toBeVisible();
  // A one-way trail walked back again: what's left is the way back.
  await walk(context, page, stretch(line, 100, 300).reverse(), { speedMps: 3 });
  await expect(progress(page).locator(".stat", { hasText: "back to where you started" })).toContainText("100 m");
});

test("Start this trail works without signal from a page already open", async ({ page, context }) => {
  const line = await trailLine(page);
  await startGps(context, page, line[0] as Position);
  await page.goto(`/trails/${FIXTURE_SLUG}`);
  await offlineReady(page);
  await context.setOffline(true);
  await page.getByRole("link", { name: "Start this trail" }).click();
  await expect(page.getByRole("heading", { name: "Record", exact: true })).toBeVisible(); // the trail's page has its name too
  await expect(page.getByText("Hermitage Foreshore")).toBeVisible();
  await page.getByRole("button", { name: "Start recording" }).click();
  await expect(progress(page)).toBeVisible(); // recording has begun: a step before that is never seen
  await walk(context, page, stretch(line, 0, 60), { speedMps: 3 });
  // Still following after a reload in flight mode.
  await page.reload();
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
  await expect(progress(page).locator(".stat", { hasText: "done" })).toBeVisible();
});

test("says when the trail can't be loaded, and still records without it", async ({ page, context }) => {
  await startGps(context, page, [151.265, -33.85]);
  await page.goto("/record?trail=no-such-trail");
  await expect(page.getByText("Couldn't load the trail.")).toBeVisible();
  const again = page.waitForResponse("**/v1/trails/no-such-trail");
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("heading", { name: "Record", exact: true })).toBeFocused();
  await again; // or the first try's words would pass for the answer, with Start still off
  await expect(page.getByText("Couldn't load the trail.")).toBeVisible();
  await page.getByRole("button", { name: "Start recording" }).click();
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
  await expect(progress(page)).toHaveCount(0);
  await expect(page.getByText("You're already recording")).toHaveCount(0); // they knew
});

test("going off route shows the banner by 30 m and it clears when back", async ({ page, context }) => {
  const { line, end } = await follow(context, page, STRAIGHT_M);
  await leave(context, page, end, aside(line, end, 24));
  await expect(banner(page)).toHaveCount(0);
  await leave(context, page, aside(line, end, 24), aside(line, end, 30));
  await expect(banner(page)).toHaveText("You're 30 m off the trail");
  // Read out once, not again as the distance changes; focus stays where it was.
  const said = page.getByRole("status").filter({ hasText: "You've left the trail" });
  await expect(said).toHaveCount(1);
  const words = await said.textContent();
  await leave(context, page, aside(line, end, 30), aside(line, end, 50));
  await expect(banner(page)).toHaveText("You're 50 m off the trail");
  expect(await said.textContent()).toBe(words);
  expect(await page.evaluate(() => document.querySelector(".banner-slot")?.contains(document.activeElement))).toBe(false);
  await leave(context, page, aside(line, end, 50), end);
  await expect(banner(page)).toHaveCount(0);
  await expect(page.getByRole("status").filter({ hasText: "Back on the trail" })).toHaveCount(1);
});

test("wobble of ±15 m along the trail never shows the banner", async ({ page, context }) => {
  const line = await trailLine(page);
  await startGps(context, page, line[0] as Position);
  await page.goto(`/record?trail=${FIXTURE_SLUG}`);
  await page.getByRole("button", { name: "Start recording" }).click();
  // Before Start, the alerts switch itself says "off the trail".
  await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
  await page.evaluate(() => {
    const seen = () => {
      const said = document.body.innerText.split("\n").find((l) => l.includes("off the trail"));
      if (said) document.body.dataset.wentOff ??= said;
    };
    new MutationObserver(seen).observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  const random = seeded(11);
  // Smooth enough that the glitch filter keeps the fixes: the offset drifts a few metres at a time, up to 15 m either side.
  let off = 0;
  await walk(context, page, stretch(line, 0, 300), {
    speedMps: 2,
    offsetM: () => {
      off = Math.max(-15, Math.min(15, off + (random() - 0.5) * 14));
      return off;
    },
  });
  expect(await page.evaluate(() => document.body.dataset.wentOff)).toBeUndefined();
  await expect(progress(page).locator(".stat", { hasText: "done" })).toBeVisible();
});

test("I'm going this way on purpose silences it until back on the trail", async ({ page, context }) => {
  const { line, end } = await follow(context, page, STRAIGHT_M);
  const far = aside(line, end, 35);
  await leave(context, page, end, far);
  await page.getByRole("button", { name: "I'm going this way on purpose" }).click();
  await expect(banner(page)).toHaveCount(0);
  await leave(context, page, far, aside(line, end, 60));
  await expect(banner(page)).toHaveCount(0);
  await leave(context, page, aside(line, end, 60), end);
  await leave(context, page, end, far);
  await expect(banner(page)).toBeVisible();
});

test("at 320 px nothing overflows, the map isn't left under the header, and the row for the drawn line is pressed", async ({ page, context }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const { line, end } = await follow(context, page, STRAIGHT_M);
  // Every link in the header is big enough to tap, with the Recording dot and without.
  const small = () => page.evaluate(() => [...document.querySelectorAll(".app-header nav a, .app-header button")].map((e) => ({ name: e.textContent || e.getAttribute("aria-label"), r: e.getBoundingClientRect() })).filter(({ r }) => r.width > 0 && (r.height < 44 || r.width < 44 || r.right > innerWidth)).map(({ name, r }) => `${name} ${r.width}x${r.height}`));
  await expect(page.locator(".app-header .rec-live")).toBeVisible();
  expect(await small()).toEqual([]);
  const idle = await context.newPage();
  await idle.setViewportSize({ width: 320, height: 640 });
  await idle.goto("/explore");
  await idle.evaluate(() => { localStorage.removeItem("trailaroo.recording"); dispatchEvent(new Event("trailaroo:recording")); });
  await expect(idle.locator(".app-header .rec-live")).toHaveCount(0);
  expect(await idle.evaluate(() => { const r = document.querySelector(".nav-record")?.getBoundingClientRect(); return [r && r.width >= 44, r && r.height >= 44, document.documentElement.scrollWidth]; })).toEqual([true, true, 320]);
  await idle.close();
  // With no banner the slot takes no space.
  const gap = await page.evaluate(() => (document.querySelector(".map-col")?.getBoundingClientRect().top ?? 0) - (document.querySelector(".banner-slot")?.getBoundingClientRect().top ?? 0));
  expect(gap).toBe(0);
  await leave(context, page, end, aside(line, end, 40));
  await expect(page.getByRole("button", { name: "I'm going this way on purpose" })).toBeVisible();
  const wide = () => page.evaluate(() => [...document.querySelectorAll(".live *")].filter((e) => e.getBoundingClientRect().right > innerWidth && !e.closest(".maplibregl-map")).map((e) => e.className || e.tagName));
  expect(await wide()).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  const row = page.locator(".back").getByRole("button", { name: /Route back to trail/ });
  await expect(row).toHaveAttribute("aria-pressed", "true");
  await page.locator(".back").getByRole("button", { name: /Back to start/ }).click();
  await expect(row).toHaveAttribute("aria-pressed", "true"); // its line is still drawn
  const clear = () => page.evaluate(() => (document.querySelector(".live-map")?.getBoundingClientRect().top ?? 0) >= (document.querySelector(".app-header")?.getBoundingClientRect().bottom ?? 0));
  await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
  expect(await clear()).toBe(false);
  await row.click();
  expect(await clear()).toBe(true);
});

test("Start this trail while recording something else says it isn't being followed", async ({ page, context }) => {
  const line = await trailLine(page);
  await startGps(context, page, line[0] as Position);
  await page.goto("/record");
  await page.getByRole("button", { name: "Start recording" }).click();
  await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "You're already recording" })).toHaveCount(0);
  await page.goto(`/trails/${FIXTURE_SLUG}`);
  await page.getByRole("link", { name: "Start this trail" }).click();
  const notice = page.getByRole("alert").filter({ hasText: "You're already recording" });
  await expect(notice).toContainText("So the trail you just picked isn't being followed. To follow it, finish this recording first.");
  await expect(progress(page)).toHaveCount(0);
  await notice.getByRole("button", { name: "OK" }).click();
  await expect(notice).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Record", exact: true })).toBeFocused();
});

test("route back gives a distance and a bearing to the trail", async ({ page, context }) => {
  await context.grantPermissions(["accelerometer", "gyroscope", "magnetometer"]);
  const { line, end } = await follow(context, page, STRAIGHT_M);
  const off = aside(line, end, 40);
  await leave(context, page, end, off);
  await page.getByRole("button", { name: "Route back to trail" }).first().click();
  const row = page.locator(".back").getByRole("button", { name: /Route back to trail/ });
  await expect(row).toHaveAttribute("aria-pressed", "true");
  await expect(row).toContainText("40 m in a straight line");
  const bearing = Number(/bearing (\d+)°/.exec(await row.innerText())?.[1]);
  const want = (Math.atan2((end[0] - off[0]) * lonM(end[1]), (end[1] - off[1]) * M_PER_DEG) * 180) / Math.PI;
  expect(Math.abs(((bearing - want + 540) % 360) - 180)).toBeLessThan(2);
  const start = page.locator(".back").getByRole("button", { name: /Back to start/ });
  await expect(start).toContainText(/\d+ m in a straight line, bearing \d+°/);
  // With the phone's compass, it also says which side: the phone here points 90° clockwise of the way back.
  // Like a phone, keep sending readings: the app only listens once the browser has answered the request made by the tap.
  await expect(async () => {
    await page.evaluate((alpha) => window.dispatchEvent(new DeviceOrientationEvent("deviceorientationabsolute", { alpha, beta: 0, gamma: 0, absolute: true })), (360 - ((want + 90 + 360) % 360)) % 360);
    await expect(row).toContainText("to your left", { timeout: 250 });
  }).toPass({ timeout: 10_000 });
  await expect(page.getByText(/^The trail is to your left, bearing/)).toBeVisible();
});

test("the compass button gives the distance and bearing to a point picked on the map", async ({ page, context }) => {
  await follow(context, page, 60);
  await page.getByRole("button", { name: "Compass bearing to a point" }).click();
  // By the map, and read out from the one status there: the help, then each point once.
  const by = page.locator(".map-col");
  await expect(by.locator("p.meta")).toHaveText(/^Tap the map for the distance and bearing/);
  await expect(by.getByRole("status")).toHaveText(/^Tap the map/);
  const map = page.locator(".maplibregl-canvas");
  await map.click({ position: { x: 60, y: 200 } });
  const point = page.locator(".back").getByRole("button", { name: /The point you picked/ });
  await expect(point).toContainText(/m in a straight line, bearing \d+°/);
  const tapped = await point.innerText();
  await expect(by.locator("p.meta")).toHaveText(/^The point you picked: .+ in a straight line, bearing \d+° from true north/);
  await expect(by.getByRole("status")).toHaveText(/^The point you picked: .+ in a straight line, bearing \d+° from true north/);
  // From the keyboard: Enter picks the map's centre.
  await map.focus();
  await page.keyboard.press("Enter");
  await expect(point).not.toHaveText(tapped, { useInnerText: true });
});

test("the emergency sheet works offline and shows the position", async ({ page, context }) => {
  const { end } = await follow(context, page);
  await offlineReady(page);
  await context.setOffline(true);
  const button = page.getByRole("button", { name: "Emergency" });
  await button.click();
  const sheet = page.getByRole("dialog", { name: "Emergency" });
  await expect(sheet.getByText(`${end[1].toFixed(5)}, ${end[0].toFixed(5)}`)).toBeVisible();
  await expect(sheet.getByText(/^33°51′\d\d″ S 151°1[56]′\d\d″ E$/)).toBeVisible();
  await expect(sheet.getByRole("heading", { name: "Your position now, accurate to 5 m" })).toBeVisible();
  await expect(sheet.getByText(/^Taken \d+\ss ago, at/)).toBeVisible();
  // Links only: never followed here.
  await expect(sheet.getByRole("link", { name: "Call 000" })).toHaveAttribute("href", "tel:000");
  const sms = decodeURIComponent((await sheet.getByRole("link", { name: /Send my position by text/ }).getAttribute("href")) ?? "");
  expect(sms).toMatch(/^sms:\?&body=/);
  expect(sms).toContain(`${end[1].toFixed(5)}, ${end[0].toFixed(5)}`);
  await expect(sheet.getByText("100 m back along the trail", { exact: true })).toBeVisible();
  expect(sms).toMatch(/&body=My position: /);
  // No newer reading: it says how old the position is, here and in the text.
  await page.clock.runFor(120_000);
  await expect(sheet.getByText(/This is from 2\smin ago/)).toBeVisible();
  const oldSms = decodeURIComponent((await sheet.getByRole("link", { name: /Send my position by text/ }).getAttribute("href")) ?? "");
  expect(oldSms).toMatch(/&body=My last known position: -33\.\d{5}, 151\.\d{5} \(accurate to 5 m, from \d+:\d\d\s[ap]m, 2\smin ago\)$/);
  await page.keyboard.press("Escape");
  await expect(button).toBeFocused();
  // After a reload with no signal, the last saved position is still there.
  await page.reload();
  await page.getByRole("button", { name: "Emergency" }).click();
  await expect(sheet.locator(".coords")).toHaveText(/^-33\.\d{5}, 151\.\d{5}$/);
});

/** What the emergency sheet says about how far the trail's start is. */
async function trailStart(page: Page): Promise<string> {
  await page.getByRole("button", { name: "Emergency" }).click();
  const text = await page.getByRole("dialog", { name: "Emergency" }).locator(".row", { hasText: "Trail start" }).locator(".meta").innerText();
  await page.keyboard.press("Escape");
  return text;
}
const MOVED = "You've moved since GPS last placed you on the trail, so what's left isn't shown.";

test("leaving the trail with poor GPS never shows the old place on it as where they are", async ({ page, context }) => {
  const { line, end } = await follow(context, page, STRAIGHT_M);
  expect(await trailStart(page)).toContain("back along the trail");
  // Too inaccurate to say they've left it, and the panel says so.
  await walk(context, page, [end, aside(line, end, 52)], { speedMps: 4, accuracy: 30 });
  await expect(banner(page)).toHaveCount(0);
  await expect(progress(page)).toHaveText(`${MOVED}GPS is weak here, so a wrong-turn alert may come late.`);
  // Further off than the accuracy can explain: they have left it.
  await walk(context, page, [aside(line, end, 52), aside(line, end, 120)], { speedMps: 4, accuracy: 30 });
  await expect(banner(page)).toBeVisible();
  await expect(progress(page)).toHaveText(MOVED);
  expect(await trailStart(page)).toMatch(/in a straight line, bearing \d+°/);
  await page.getByRole("button", { name: "Pocket" }).click();
  await expect(page.getByRole("dialog", { name: "Pocket screen" })).toBeVisible();
  await expect(page.getByText(/to go$/)).toHaveCount(0);
});

test("leaving the trail during a pause never shows the old place on it as where they are", async ({ page, context }) => {
  const { line, end } = await follow(context, page, STRAIGHT_M);
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await expect(page.getByText("Paused. Until you resume, your track isn't being recorded and wrong-turn alerts are off.")).toBeVisible();
  const far = aside(line, end, 120);
  await walk(context, page, [end, far], { speedMps: 2 });
  await expect(banner(page)).toHaveCount(0);
  await expect(progress(page)).toHaveText(MOVED);
  expect(await trailStart(page)).toMatch(/in a straight line, bearing \d+°/);
  // Checking starts again with Resume.
  await page.getByRole("button", { name: "Resume" }).click();
  await leave(context, page, far, aside(line, end, 124));
  // The trail bends here, so its nearest point isn't where they left it.
  await expect(banner(page)).toHaveText(`You're ${Math.round(offLine(aside(line, end, 124), line) / 10) * 10} m off the trail`);
});

test("pausing off the trail leaves the distance out of the banner", async ({ page, context }) => {
  const { line, end } = await follow(context, page, STRAIGHT_M);
  const off = aside(line, end, 40);
  await leave(context, page, end, off);
  await expect(banner(page)).toHaveText("You're 40 m off the trail");
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  const paused = page.getByRole("heading", { name: "You were off the trail when you paused" });
  await expect(paused).toBeVisible();
  await expect(banner(page)).toHaveCount(0);
  // Read out too, with no distance, also when the page opens paused; resuming says how far again.
  const said = page.locator(".banner-slot > [role=status]").first();
  await expect(said).toHaveText("You were off the trail when you paused");
  await page.reload();
  await expect(paused).toBeVisible();
  await expect(said).toHaveText("You were off the trail when you paused");
  await page.getByRole("button", { name: "Resume" }).click();
  await expect(said).toHaveText(/^You've left the trail\. It's \d+ m away/);
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await expect(said).toHaveText("You were off the trail when you paused");
  await page.evaluate(() => scrollTo(0, 0)); // or the header covers part of a map button, which axe reports
  expect(await serious(page)).toEqual([]);
  await leave(context, page, off, end);
  await expect(paused).toBeVisible();
  await page.getByRole("button", { name: "Pocket" }).click();
  await expect(page.getByText("You're off the trail. Unlock to see the way back.")).toHaveCount(0);
  await page.getByRole("button", { name: "Tap to show the map" }).click();
  await page.getByRole("button", { name: "Resume" }).click();
  await leave(context, page, end, aside(line, end, 3));
  await expect(paused).toHaveCount(0);
  await expect(banner(page)).toHaveCount(0);
});

test("walking to the trail is quiet; leaving it after raises one alert", async ({ page, context }) => {
  await page.addInitScript(() => {
    let buzzes = 0;
    navigator.vibrate = () => {
      document.documentElement.dataset.buzzes = String(++buzzes);
      return true;
    };
  });
  const buzzes = () => page.evaluate(() => document.documentElement.dataset.buzzes);
  const line = await trailLine(page);
  const start = line[0] as Position, away = aside(line, start, 200);
  await startGps(context, page, away);
  await page.goto(`/record?trail=${FIXTURE_SLUG}`);
  await page.getByRole("button", { name: "Start recording" }).click();
  await leave(context, page, away, aside(line, start, 190));
  await expect(progress(page)).toHaveText(/^The trail is 190 m away, to the [a-z-]+\. Progress and wrong-turn alerts start once GPS is sure you're on it\.$/);
  await expect(page.getByText(/You've left the trail/)).toHaveCount(0);
  await expect(banner(page)).toHaveCount(0);
  await walk(context, page, [aside(line, start, 190), start], { speedMps: 2 });
  await walk(context, page, stretch(line, 0, STRAIGHT_M), { speedMps: 3 });
  await expect(progress(page).locator(".stat", { hasText: "done" })).toBeVisible();
  expect(await buzzes()).toBeUndefined();
  const end = stretch(line, 0, STRAIGHT_M).at(-1) as Position;
  await leave(context, page, end, aside(line, end, 60));
  await expect(banner(page)).toBeVisible();
  expect(await buzzes()).toBe("1");
});

test("weak GPS on the trail is enough for the alert when they leave it", async ({ page, context }) => {
  const line = await trailLine(page);
  const [lon, lat] = line[0] as Position;
  await startGps(context, page, [lon, lat]);
  await context.setGeolocation({ longitude: lon, latitude: lat, accuracy: 25 });
  await page.goto(`/record?trail=${FIXTURE_SLUG}`);
  await page.getByRole("button", { name: "Start recording" }).click();
  await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
  await expect(progress(page)).toHaveText("You're close to the trail, but GPS isn't accurate enough yet. Progress and wrong-turn alerts start once GPS is sure you're on it.");
  const end = await walk(context, page, stretch(line, 0, STRAIGHT_M), { speedMps: 3, accuracy: 25 });
  await expect(progress(page)).toHaveText("Progress shows once GPS is accurate enough to place you on the trail.GPS is weak here, so a wrong-turn alert may come late.");
  await walk(context, page, [aside(line, end, 26), aside(line, end, 60)], { speedMps: 2, accuracy: 8 });
  await expect(banner(page)).toBeVisible();
  await expect(progress(page)).toHaveText("Progress shows once you're on the trail."); // GPS is fine now: they've left it
});

test("after a reload it says alerts aren't working until GPS answers", async ({ page, context }) => {
  const { line, end } = await follow(context, page);
  const waiting = "Waiting for GPS, so wrong-turn alerts aren't working yet.";
  await expect(progress(page).getByText(waiting)).toHaveCount(0);
  await context.setGeolocation(null);
  await page.reload();
  await expect(progress(page).getByText(waiting)).toBeVisible();
  await walk(context, page, [end, ...stretch(line, 100, 130)], { speedMps: 3 });
  await expect(progress(page)).toBeVisible();
  await expect(progress(page).getByText(waiting)).toHaveCount(0);
});

test("losing GPS on the trail says wrong-turn alerts aren't working, in the panel and on the pocket screen", async ({ page, context }) => {
  await follow(context, page);
  const waiting = "Waiting for GPS, so wrong-turn alerts aren't working yet.";
  await expect(progress(page).getByText(waiting)).toHaveCount(0);
  await context.setGeolocation(null);
  await expect(page.getByRole("heading", { name: "No GPS signal" })).toBeVisible();
  await expect(progress(page).getByText(waiting)).toBeVisible();
  await page.getByRole("button", { name: "Pocket" }).click();
  await expect(page.getByRole("dialog").getByRole("alert")).toBeVisible();
  await expect(page.getByRole("dialog").getByText(waiting)).toBeVisible();
});

test("a trail whose map is in separate pieces never says how far is left, and the rest still works", async ({ page, context }) => {
  // Its first two pieces are 126 m apart, with no other piece near either end: a real gap.
  const slug = "murramarang-south-coast-walk-2702047";
  const [first, second] = (await trailLines(page, slug)) as [Position[], Position[]];
  const start = first.at(-3) as Position;
  await startGps(context, page, start);
  await page.goto(`/record?trail=${slug}`);
  await page.getByRole("button", { name: "Start recording" }).click();
  const why = "This trail's map is in separate pieces, so the app can't work out how far is left.";
  await expect(progress(page)).toHaveText(why);
  await walk(context, page, first.slice(-3), { speedMps: 3 });
  await expect(progress(page)).toHaveText(why);
  expect(await trailStart(page)).toMatch(/in a straight line/);
  // Over the break nobody can tell a wrong turn from the right way, so the alert is held, and both screens say so.
  const b = first.at(-1) as Position;
  const held = "The trail map may have a break near here, so wrong-turn alerts are paused. They start again once you're back on the trail or further from the break.";
  // North-west of the end, clear of both pieces.
  const past = (m: number): Position => [b[0] - (m * Math.SQRT1_2) / lonM(b[1]), b[1] + (m * Math.SQRT1_2) / M_PER_DEG];
  await walk(context, page, [b, past(100)], { speedMps: 3 });
  await expect(progress(page)).toHaveText(why + held);
  await expect(banner(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Pocket" }).click();
  await expect(page.getByRole("dialog", { name: "Pocket screen" }).getByText(held)).toBeVisible();
  await page.getByRole("button", { name: "Tap to show the map" }).click();
  await page.reload();
  await expect(progress(page)).toHaveText(why + held);
  // Further than the break could take them, it comes, with the ways back.
  await walk(context, page, [past(100), past(320)], { speedMps: 8 });
  await expect(banner(page)).toBeVisible();
  await expect(page.locator(".back").getByRole("button", { name: /Back to start/ })).toBeVisible();
  await walk(context, page, [past(320), ...second.slice(0, 3)], { speedMps: 8 });
  await expect(banner(page)).toHaveCount(0);
  await page.reload();
  await expect(progress(page)).toHaveText(why);
});

const sunLine = /(back before|after) sunset/i;
/** Starts recording at the first of `lines` and walks along it to its end. */
async function walkAll(context: BrowserContext, page: Page, slug: string): Promise<Position[]> {
  const line = (await trailLines(page, slug)).flat();
  await startGps(context, page, line[0] as Position);
  await page.goto(`/record?trail=${slug}`);
  await page.getByRole("button", { name: "Start recording" }).click();
  await expect(progress(page)).toBeVisible();
  await walk(context, page, line, { speedMps: 2 });
  return line;
}

test("round a loop that finishes away from its start, the sunset line stays until they're back there", async ({ page, context }) => {
  // 345 m long, and it finishes 193 m from where it starts.
  const line = await walkAll(context, page, "blood-rock-3877792");
  const start = line[0] as Position, finish = line.at(-1) as Position;
  await expect(progress(page)).toContainText(/You've been all the way round\. Where you started is 19\d m away in a straight line\./);
  await expect(progress(page)).toContainText(sunLine);
  await expect(progress(page)).toContainText(/You could be back before sunset\. .+ up to|At least .+ after sunset\./);
  expect(await serious(page)).toEqual([]);
  // Off the trail's map, and after a reload, it's still there.
  const part = (k: number): Position => [finish[0] + (start[0] - finish[0]) * k, finish[1] + (start[1] - finish[1]) * k];
  await walk(context, page, [finish, part(0.5)], { speedMps: 2 });
  await page.reload();
  await expect(progress(page)).toContainText(/Where you started is \d+ m away/);
  await expect(progress(page)).toContainText(sunLine);
  await walk(context, page, [part(0.5), start], { speedMps: 2 });
  const back = "You've been all the way round, and you're back where you started.";
  await expect(progress(page)).toContainText(back);
  await expect(progress(page)).not.toContainText(sunLine);
  // On to the car.
  await walk(context, page, [start, [start[0] + 100 / lonM(start[1]), start[1]]], { speedMps: 2 });
  await expect(progress(page)).toContainText(back);
  await expect(progress(page)).not.toContainText(sunLine);
});

test("at the far end of a one-way trail it says the way back is only if they walk it, and stops once they're back", async ({ page, context }) => {
  const line = await walkAll(context, page, "memorial-bird-walk-12046272");
  await expect(progress(page)).toContainText(/You're at the end of the trail\. It's 3\d\d m back the way you came\./);
  await expect(progress(page)).toContainText(/Back before sunset, if you walk back\. .+ where you joined the trail|after sunset, if you walk back\./);
  await walk(context, page, line.toReversed(), { speedMps: 2 });
  await expect(progress(page)).toContainText("You're back where you started.");
  await expect(progress(page)).not.toContainText(sunLine);
});

test("a gap can be filled along the trail, and its distance is marked estimated", async ({ page, context }) => {
  const { line } = await follow(context, page);
  await page.goto("about:blank");
  const second = stretch(line, 200, 260);
  await context.setGeolocation({ longitude: (second[0] as Position)[0], latitude: (second[0] as Position)[1], accuracy: 5 });
  await page.goto("/record");
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
  await walk(context, page, second, { speedMps: 3 });
  // Asked straight away too, but it can wait for the summary.
  await expect(page.getByRole("heading", { name: /not recorded$/ })).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: /not recorded\. There's no track from/ })).toHaveCount(1);
  await page.getByRole("button", { name: "Finish" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Finish" }).click();
  await expect(page.getByRole("heading", { name: "Hike summary" })).toBeVisible();
  const chip = page.getByRole("group", { name: "How to fill gap 1" }).getByRole("button", { name: /^Follow the trail/ });
  const metres = Number(/([\d.]+) m/.exec(await chip.innerText())?.[1]);
  expect(Math.abs(metres - 100)).toBeLessThanOrEqual(10);
  await chip.click();
  await expect(chip).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".split-dist")).toContainText(`${metres} m estimated`);
  await page.getByRole("button", { name: "Leave the gap" }).click();
  await expect(page.locator(".split-dist")).toHaveCount(0);
});

test("the following and off-route screens pass axe", async ({ page, context }) => {
  const line = await trailLine(page);
  await startGps(context, page, line[0] as Position);
  await page.goto(`/record?trail=${FIXTURE_SLUG}`);
  await expect(page.getByText("Hermitage Foreshore")).toBeVisible();
  expect(await serious(page)).toEqual([]);
  await page.getByRole("button", { name: "Start recording" }).click();
  const end = await walk(context, page, stretch(line, 0, 250), { speedMps: 3 });
  await page.clock.runFor(6000);
  await expect(progress(page).getByText(/sunset/)).toBeVisible();
  expect(await serious(page)).toEqual([]);
  await leave(context, page, end, aside(line, end, 40));
  await expect(banner(page)).toBeVisible();
  expect(await serious(page)).toEqual([]);
  await page.getByRole("button", { name: "Emergency" }).click();
  await expect(page.getByRole("dialog", { name: "Emergency" })).toBeVisible();
  expect(await serious(page)).toEqual([]);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Pocket" }).click();
  await expect(page.getByText("You're off the trail. Unlock to see the way back.")).toBeVisible();
  expect(await serious(page)).toEqual([]);
});

/** Records a hike with two gaps along the fixture trail, saves it, and removes the phone's copy: it's open, and only in the account. */
async function accountHike(context: BrowserContext, page: Page, tag: string): Promise<string> {
  const line = await trailLine(page);
  await startGps(context, page, line[0] as Position);
  await signInByEmail(page, newEmail(tag));
  await page.goto(`/record?trail=${FIXTURE_SLUG}`);
  await page.getByRole("button", { name: "Start recording" }).click();
  await walk(context, page, stretch(line, 0, 60), { speedMps: 3 });
  await page.goto("about:blank");
  const second = stretch(line, 160, 200);
  await context.setGeolocation({ longitude: (second[0] as Position)[0], latitude: (second[0] as Position)[1], accuracy: 5 });
  await page.goto("/record");
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
  await walk(context, page, second, { speedMps: 3 });
  // A second gap, 60 m along.
  await page.goto("about:blank");
  const third = stretch(line, 260, 300);
  await context.setGeolocation({ longitude: (third[0] as Position)[0], latitude: (third[0] as Position)[1], accuracy: 5 });
  await page.goto("/record");
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
  await walk(context, page, third, { speedMps: 3 });
  await page.getByRole("button", { name: "Finish" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Finish" }).click();
  await expect(page.locator(".save-status .status-line")).toHaveText("Saved to your account", { timeout: 30_000 });
  const mine = z.object({ activities: z.array(z.object({ id: z.string() })) }).parse(await (await page.request.get("/v1/me/activities")).json());
  const id = mine.activities[0]?.id ?? "";
  // The phone's copy goes; the hike is only in the account now.
  await page.goto("about:blank");
  await page.goto("/you");
  await page.evaluate(() => new Promise((resolve) => { const r = indexedDB.deleteDatabase("trailaroo-rec"); r.onsuccess = r.onerror = r.onblocked = resolve; }));
  await page.goto(`/activities?id=${id}`);
  return id;
}
const fill = (page: Page, gap: number, name: RegExp) => page.getByRole("group", { name: `How to fill gap ${gap}` }).getByRole("button", { name });

test("a hike that's only in the account can have its gap filled, and the account works out the distance", async ({ page, context }) => {
  // A downloaded trail would be there at once, however slow the network.
  await page.addInitScript(() => localStorage.setItem("ta-downloads-auto", "off"));
  const id = await accountHike(context, page, "gap");
  const chip = page.getByRole("group", { name: "How to fill gap 1" }).getByRole("button", { name: /^Follow the trail, / });
  await chip.click();
  await expect(chip).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".split-dist")).toContainText("100 m estimated");
  const estimated = async () => z.object({ estimatedM: z.number().nullable() }).parse(await (await page.request.get(`/v1/activities/${id}`)).json()).estimatedM ?? 0;
  await expect.poll(estimated, { timeout: 30_000 }).toBeGreaterThan(90);
  expect(await estimated()).toBeLessThan(110);
  // Two choices one straight after the other: both are kept.
  const other = page.getByRole("group", { name: "How to fill gap 2" }).getByRole("button", { name: /^Follow the trail, / });
  const straight = page.getByRole("group", { name: "How to fill gap 1" }).getByRole("button", { name: /^Straight line/ });
  const [a, b] = await Promise.all([other.elementHandle(), straight.elementHandle()]);
  await page.evaluate((chips) => { for (const c of chips) (c as HTMLElement).click(); }, [a, b]);
  await expect(straight).toHaveAttribute("aria-pressed", "true");
  await expect(other).toHaveAttribute("aria-pressed", "true");
  const repairs = async () => z.object({ gaps: z.array(z.object({ repair: z.string().optional() })) }).parse(await (await page.request.get(`/v1/activities/${id}`)).json()).gaps.map((g) => g.repair);
  await expect.poll(repairs, { timeout: 30_000 }).toEqual(["straight", "trail"]);
  // Opened again with the trail slow to load: the gap filled along it is still drawn along it, not straight.
  await page.addInitScript(() => {
    const send = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, message: unknown, ...rest: unknown[]) {
      const text = JSON.stringify(message) ?? "";
      const root = document.documentElement.dataset;
      if (text.includes('"source":"gaps"') && text.includes("coordinates")) {
        root.gaps = text;
        root.sent = String(Number(root.sent ?? 0) + 1);
      }
      return Reflect.apply(send, this, [message, ...rest]);
    };
    const get = window.fetch, go = new Promise((done) => window.addEventListener("trail-now", done));
    window.fetch = async (...args) => {
      if (String(args[0]).includes("/v1/trails/")) await go;
      return get(...args);
    };
  });
  await page.reload();
  // Both gaps straight are four points in all.
  const drawn = () => page.evaluate(() => (document.documentElement.dataset.gaps ?? "").match(/\[-?\d+\.\d+,-?\d+\.\d+/g)?.length ?? 0);
  // Once as the map opens, and again when it's ready.
  await expect.poll(async () => { await page.clock.runFor(1000); return page.evaluate(() => document.documentElement.dataset.sent); }, { timeout: 20_000 }).toBe("2");
  expect(await drawn()).toBe(4);
  await page.evaluate(() => window.dispatchEvent(new Event("trail-now")));
  await expect.poll(async () => { await page.clock.runFor(1000); return drawn(); }, { timeout: 20_000 }).toBeGreaterThan(4);
});

/** A hike as the API answers it, with the rest of it kept. */
const answerSchema = z.looseObject({ gaps: z.array(z.looseObject({ addedM: z.number().optional() })) });

test("a gap choice still waiting to go shows after a reload, goes with the next one, and the account's answer is shown", async ({ page, context }) => {
  const id = await accountHike(context, page, "gapwait");
  // The API asks to wait, so choices stay queued on the phone.
  const patches: unknown[] = [];
  let busy = true;
  await context.route(`**/v1/activities/${id}`, async (route) => {
    if (route.request().method() !== "PATCH") return route.fallback();
    if (busy) return route.fulfill({ status: 429, json: { error: "rate_limited" } });
    patches.push(route.request().postDataJSON());
    const res = await route.fetch();
    const answer = answerSchema.parse(await res.json());
    // An account that measured something else than the phone did: the screen shows its figure.
    if (patches.length === 2 && answer.gaps[0]) answer.gaps[0].addedM = 150;
    return route.fulfill({ response: res, json: answer });
  });
  // It shows as chosen only once it's saved on the phone, or a reload in between would lose it. The save is held open here.
  await page.evaluate(() => {
    const add = IDBObjectStore.prototype.add;
    let hold = true;
    window.addEventListener("save-now", () => { hold = false; }, { once: true });
    // Dexie commits as soon as the add is done, which would end the hold.
    const commit = IDBTransaction.prototype.commit;
    IDBTransaction.prototype.commit = function (this: IDBTransaction) { if (!hold) commit.call(this); };
    IDBObjectStore.prototype.add = function (this: IDBObjectStore, ...args: Parameters<typeof add>) {
      const wait = () => { if (hold) this.count().onsuccess = wait; };
      if (this.name === "outbox") {
        wait();
        document.documentElement.dataset.saving = "yes";
      }
      return add.apply(this, args);
    };
  });
  await fill(page, 1, /^Follow the trail, /).click();
  await expect(page.locator("html")).toHaveAttribute("data-saving", "yes");
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await expect(fill(page, 1, /^Follow the trail, /)).toHaveAttribute("aria-pressed", "false");
  await page.evaluate(() => window.dispatchEvent(new Event("save-now")));
  await expect(fill(page, 1, /^Follow the trail, /)).toHaveAttribute("aria-pressed", "true");
  await page.reload();
  await expect(fill(page, 1, /^Follow the trail, /)).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".split-dist")).toContainText("100 m estimated");
  await fill(page, 2, /^Leave the gap/).click();
  busy = false;
  await page.evaluate(() => dispatchEvent(new Event("online")));
  await expect.poll(() => patches.length, { timeout: 30_000 }).toBe(2);
  await expect(page.locator(".split-dist")).toContainText("150 m estimated");
  await expect(fill(page, 1, /^Follow the trail, /)).toHaveAttribute("aria-pressed", "true");
  // Each went as one choice, not the whole list, so another phone's choice for another gap stays.
  for (const body of patches) expect(body).toEqual({ gapRepairs: [{ from: expect.any(Number), repair: expect.any(String) }] });
  const { gaps } = z.object({ gaps: z.array(z.object({ repair: z.string().optional() })) }).parse(await (await page.request.get(`/v1/activities/${id}`)).json());
  expect(gaps.map((g) => g.repair)).toEqual(["trail", "none"]);
});

test("a gap choice that goes up while its page is loading shows the account's answer", async ({ page, context }) => {
  const id = await accountHike(context, page, "gaprace");
  let sent = false, held = false, reloaded = false;
  await context.route(`**/v1/activities/${id}`, async (route) => {
    if (route.request().method() === "PATCH") {
      if (!held) return route.fulfill({ status: 429, json: { error: "rate_limited" } });
      const res = await route.fetch();
      await route.fulfill({ response: res });
      sent = true;
      return;
    }
    if (!reloaded) return route.fallback();
    const res = await route.fetch();
    if (!held) {
      // Answered from before the choice, and arriving after it has gone.
      held = true;
      await page.evaluate(() => dispatchEvent(new Event("online")));
      await expect.poll(() => sent, { timeout: 20_000 }).toBe(true);
      await page.waitForTimeout(500);
      return route.fulfill({ response: res });
    }
    const answer = answerSchema.parse(await res.json());
    if (answer.gaps[0]) answer.gaps[0].addedM = 150;
    return route.fulfill({ response: res, json: answer });
  });
  await fill(page, 1, /^Follow the trail, /).click();
  await expect(fill(page, 1, /^Follow the trail, /)).toHaveAttribute("aria-pressed", "true");
  reloaded = true;
  await page.reload();
  await expect(fill(page, 1, /^Follow the trail, /)).toHaveAttribute("aria-pressed", "true", { timeout: 30_000 });
  await expect(page.locator(".split-dist")).toContainText("150 m estimated");
});

test("a gap filled while Finish is still saving reaches the account", async ({ page, context }) => {
  const line = await trailLine(page);
  await startGps(context, page, line[0] as Position);
  await signInByEmail(page, newEmail("gaplive"));
  await page.goto(`/record?trail=${FIXTURE_SLUG}`);
  await page.getByRole("button", { name: "Start recording" }).click();
  await walk(context, page, stretch(line, 0, 60), { speedMps: 3 });
  await page.goto("about:blank");
  const second = stretch(line, 160, 200);
  await context.setGeolocation({ longitude: (second[0] as Position)[0], latitude: (second[0] as Position)[1], accuracy: 5 });
  await page.goto("/record");
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
  await walk(context, page, second, { speedMps: 3 });
  const repair = page.getByRole("button", { name: /^Follow the trail, / });
  await expect(repair).toBeVisible();
  // Every point is in the account, so the finish goes at once, made from the hike as it was before the choice.
  const sent = page.waitForResponse((r) => r.url().endsWith("/points") && r.ok());
  await page.evaluate(() => dispatchEvent(new Event("online")));
  await sent;
  await page.waitForTimeout(500);
  await page.getByRole("button", { name: "Finish" }).click();
  const finish = page.getByRole("dialog").getByRole("button", { name: "Finish" });
  const [a, b] = await Promise.all([finish.elementHandle(), repair.elementHandle()]);
  await page.evaluate((buttons) => { for (const c of buttons) (c as HTMLElement).click(); }, [a, b]);
  await expect(page.locator(".save-status .status-line")).toHaveText("Saved to your account", { timeout: 30_000 });
  const repairs = async () => z.object({ activities: z.array(z.object({ gaps: z.array(z.object({ repair: z.string().optional() })) })) }).parse(await (await page.request.get("/v1/me/activities")).json()).activities[0]?.gaps.map((g) => g.repair);
  await expect.poll(repairs, { timeout: 15_000 }).toEqual(["trail"]);
});

test("the trail is on the phone however the link is opened, and picking another keeps it", async ({ page, context, isMobile }) => {
  const line = await trailLine(page);
  await startGps(context, page, line[0] as Position);
  await page.goto(`/trails/${FIXTURE_SLUG}`);
  await offlineReady(page);
  const link = page.getByRole("link", { name: "Start this trail" });
  const kept = async (p: Page) => z.array(z.object({ slug: z.string() })).parse(JSON.parse((await p.evaluate(() => localStorage.getItem("record-follow-trail"))) ?? "[]")).map((t) => t.slug);
  expect(await kept(page)).toEqual([]);
  if (isMobile) {
    // A finger that starts on the link and scrolls keeps nothing; a long press does. The page's clock is stopped: it also
    // runs by itself, and on a busy machine the time between two steps here can pass for a long press.
    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 10_000);
    const press = (type: string) => link.dispatchEvent(type, { pointerType: "touch", bubbles: true });
    await press("pointerdown");
    await page.clock.runFor(100);
    await press("pointercancel");
    await page.clock.runFor(1000);
    expect(await kept(page)).toEqual([]);
    await press("pointerdown");
    await page.clock.runFor(450);
    await press("pointercancel");
    await page.clock.resume();
  } else {
    await link.click({ button: "right" });
  }
  expect(await kept(page)).toEqual([FIXTURE_SLUG]);
  // Another trail picked in another tab: the first one can still be opened in flight mode.
  const other = await context.newPage();
  await other.goto("/trails/murramarang-south-coast-walk-2702047");
  const [opened] = await Promise.all([context.waitForEvent("page"), other.getByRole("link", { name: "Start this trail" }).click({ modifiers: ["ControlOrMeta"] })]);
  await opened.close();
  expect(await kept(other)).toEqual(["murramarang-south-coast-walk-2702047", FIXTURE_SLUG]);
  await context.setOffline(true);
  const tab = await context.newPage();
  await tab.goto(`/record?trail=${FIXTURE_SLUG}`);
  await expect(tab.getByText("Hermitage Foreshore")).toBeVisible();
});

test("an empty trail in the address counts as no trail", async ({ page, context }) => {
  await startGps(context, page, [151.265, -33.85]);
  await page.goto("/record?trail=");
  await page.getByRole("button", { name: "Start recording" }).click();
  await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
  await expect(progress(page)).toHaveCount(0);
});
