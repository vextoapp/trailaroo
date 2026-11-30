import { readdirSync, readFileSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { z } from "zod";
import { type AlertsFile, alertsFileSchema, type ParkAlert, todayIn } from "../../../packages/core/src/alerts";
import { ACT_SLUG, FIXTURE_PARK, FIXTURE_SLUG } from "./fixtures";

/** The title of the one current alert the alerts stand-in (alerts-fixture.mjs) serves for the fixture park. */
const DEFAULT_ALERT_TITLE = "Track works near Hermitage Foreshore";
const fixtureUrl = `/trails/${FIXTURE_SLUG}`;
const TIME = /\d{1,2}:\d\d\s?[ap]m/;
/** The clear line, and any wording that would claim there are no alerts. */
const CLEAR = "NSW NPWS lists no alerts for this park or nearby tracks.";
const NO_ALERTS = /no alerts/i;

// Core's data modules import JSON without import attributes, which Playwright's ESM loader rejects, so read the file directly.
const trails = z
  .object({ trails: z.array(z.object({ slug: z.string(), name: z.string(), park: z.string().optional(), bbox: z.tuple([z.number(), z.number(), z.number(), z.number()]), fireDistricts: z.array(z.string()).optional() })) })
  .parse(JSON.parse(readFileSync(new URL("../../../packages/core/data/trails.json", import.meta.url), "utf8"))).trails;
const named = (slug: string) => trails.find((x) => x.slug === slug)?.name ?? "";
const fixtureBbox = trails.find((x) => x.slug === FIXTURE_SLUG)?.bbox ?? [0, 0, 0, 0];
/** A point inside the fixture trail's bounding box. */
const onFixture: [number, number] = [(fixtureBbox[0] + fixtureBbox[2]) / 2, (fixtureBbox[1] + fixtureBbox[3]) / 2];
/** An NSW trail in another park NPWS names, for a park-wide notice. */
const other = trails.find((x) => x.park && x.park !== FIXTURE_PARK && x.fireDistricts?.some((d) => d !== "ACT"));

const safety = (page: Page) => page.getByRole("region", { name: "Safety today", exact: true });

const iso = (offsetMin: number) => new Date(Date.now() + offsetMin * 60_000).toISOString();

function alert(over: Partial<ParkAlert> = {}): ParkAlert {
  return {
    id: "a1",
    kind: "notice",
    title: "Upcoming works on the access road",
    link: "https://www.nationalparks.nsw.gov.au/alerts",
    emergency: false,
    updatedAt: iso(-3 * 24 * 60),
    windows: [{ from: iso(-3 * 24 * 60) }],
    parks: [{ name: FIXTURE_PARK, whole: false }],
    tracks: [],
    ...over,
  };
}

/** A whole alerts file, its times relative to now; validated, so it can't drift from the schema the app reads. */
function alertsFile({ parkAlerts = [], npwsGoodMin = -5, rfsGoodMin = -5, generatedMin = -5 }: { parkAlerts?: ParkAlert[]; npwsGoodMin?: number | null; rfsGoodMin?: number | null; generatedMin?: number } = {}): string {
  const feed = { ok: true, checkedAt: iso(-5), lastGoodAt: iso(-5), issuedAt: iso(-60) };
  // rfsGoodMin null: the RFS has never been read.
  const rfs = rfsGoodMin === null ? { ok: false, checkedAt: iso(-5), error: "HTTP 503" } : { ...feed, ok: rfsGoodMin > -60, lastGoodAt: iso(rfsGoodMin) };
  const days = [0, 1].map((d) => ({ date: todayIn(new Date(Date.now() + d * 86_400_000)), rating: "moderate" as const, totalFireBan: false }));
  const file: AlertsFile = {
    version: 1,
    generatedAt: iso(generatedMin),
    // npwsGoodMin null: NPWS has never been read.
    feeds: { rfs, esa: feed, npws: npwsGoodMin === null ? { ok: false, checkedAt: iso(-5), error: "HTTP 503" } : { ok: npwsGoodMin > -60, checkedAt: iso(-5), lastGoodAt: iso(npwsGoodMin) } },
    fire: [
      { district: "Greater Sydney Region", source: "rfs", days },
      { district: "ACT", source: "esa", days },
    ],
    parkAlerts,
  };
  return JSON.stringify(alertsFileSchema.parse(file));
}

const serve = (page: Page, body: string, status = 200) =>
  page.route("**/conditions/alerts.json", (r) => r.fulfill({ status, contentType: "application/json", body }));

/** Moves the page's clock on and waits for the alerts file to be fetched again, and a moment for it to show. */
async function reloadAfter(page: Page, time: string) {
  const reloaded = page.waitForResponse("**/conditions/alerts.json");
  await page.clock.fastForward(time);
  await reloaded;
  await page.waitForTimeout(300);
}

/** No accessibility violations inside the safety block. */
async function expectAccessible(page: Page) {
  const results = await new AxeBuilder({ page }).include('[aria-labelledby="safety-h"]').withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  expect(results.violations).toEqual([]);
}

test("our alerts route passes on the published file", async ({ request }) => {
  const response = await request.get("/conditions/alerts.json");
  expect(response.status()).toBe(200);
  expect(response.headers()["cache-control"]).toBe("public, max-age=60");
  const file = alertsFileSchema.parse(await response.json());
  expect(file.parkAlerts.map((a) => a.title)).toContain(DEFAULT_ALERT_TITLE);
});

test.describe(() => {
  // page.route can't see requests the service worker answers, so these states are mocked without it.
  test.use({ serviceWorkers: "block" });

  test("a closure naming the whole park says Closed, with its source and time", async ({ page }) => {
    await serve(page, alertsFile({ parkAlerts: [alert({ kind: "closure", title: "Park closed due to storm damage", parks: [{ name: FIXTURE_PARK, whole: true }] })] }));
    await page.goto(fixtureUrl);
    const closed = safety(page).getByRole("note").filter({ hasText: "Closed." });
    await expect(closed).toContainText("Closure");
    await expect(closed).toContainText("Park closed due to storm damage");
    await expect(closed).toContainText("NSW NPWS");
    await expect(closed).toContainText(TIME);
    // Each alert's link names its alert, so a list of links isn't a list of identical "Read it on the NPWS site".
    await expect(closed.getByRole("link", { name: "Read it on the NPWS site: Park closed due to storm damage (opens in a new tab)", exact: true })).toHaveAttribute("href", "https://www.nationalparks.nsw.gov.au/alerts");
    await expect(safety(page)).toContainText("fire danger today.");
    await expect(safety(page)).not.toContainText(NO_ALERTS);
    await expectAccessible(page);
  });

  test("Closed. goes on the alert that closes the trail, not on another closure", async ({ page }) => {
    const part = alert({ id: "part", kind: "closure", title: "Lower car park closed", parks: [{ name: FIXTURE_PARK, whole: false }] });
    const whole = alert({ id: "whole", kind: "closure", title: "Track closed for rockfall", parks: [], tracks: [{ name: named(FIXTURE_SLUG), whole: true, at: onFixture }] });
    await serve(page, alertsFile({ parkAlerts: [part, whole] }));
    await page.goto(fixtureUrl);
    await expect(safety(page).getByRole("note").filter({ hasText: "Closed." })).toContainText("Track closed for rockfall");
    await expect(safety(page).getByRole("note").filter({ hasText: "Lower car park closed" })).not.toContainText("Closed.");
  });

  test("an alert naming only a nearby walking track is a park alert", async ({ page }) => {
    const nearby = alert({ kind: "closure", title: "Nearby track closed", parks: [], tracks: [{ name: "Some Other Track", whole: true, at: onFixture }] });
    await serve(page, alertsFile({ parkAlerts: [nearby] }));
    await page.goto(fixtureUrl);
    const note = safety(page).getByRole("note").filter({ hasText: "Nearby track closed" });
    await expect(note).toContainText("Park alert: check before you go.");
    await expect(safety(page)).not.toContainText("Closed.");
    await expect(safety(page)).not.toContainText(NO_ALERTS);
  });

  test("nothing for the park says so, with a time", async ({ page }) => {
    await serve(page, alertsFile({ parkAlerts: [alert({ parks: [{ name: "Royal National Park", whole: true }], kind: "closure" })] }));
    await page.goto(fixtureUrl);
    const clear = safety(page).getByRole("note").filter({ hasText: CLEAR });
    await expect(clear).toContainText(TIME);
    const fire = safety(page).getByRole("note").filter({ hasText: "fire danger today." });
    await expect(fire).toContainText("Moderate");
    await expect(fire).toContainText("No total fire ban.");
    await expect(fire).toContainText("Tomorrow: Moderate, no total fire ban");
    await expect(fire).toContainText(/NSW RFS, Greater Sydney Region district, updated/);
    await expectAccessible(page);
  });

  test("park alerts show kind, title and a link; fire bans come last; the rest fold away", async ({ page }) => {
    const notices = [1, 2, 3, 4].map((n) => alert({ id: `n${n}`, title: `Notice number ${n}` }));
    await serve(page, alertsFile({ parkAlerts: [alert({ id: "ban", kind: "fire-ban", title: "Campfire ban in this park" }), ...notices] }));
    await page.goto(fixtureUrl);
    const s = safety(page);
    await expect(s.getByRole("note").first()).toContainText("Park alert: check before you go.");
    await expect(s.getByRole("note").first()).toContainText("Notice");
    await expect(s.getByText("2 more alerts")).toBeVisible();
    await expect(s.getByText("Campfire ban in this park")).toBeHidden();
    // The fold's summary is a 44 px target with a visible focus ring.
    const summary = s.locator("summary", { hasText: "2 more alerts" });
    expect((await summary.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await summary.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    expect(await summary.evaluate((el) => el.matches(":focus-visible") && getComputedStyle(el).outlineStyle !== "none")).toBe(true);
    await s.getByText("2 more alerts").click();
    const ban = s.getByRole("note").filter({ hasText: "Campfire ban in this park" });
    await expect(ban).toContainText("Fire ban");
    await expect(ban).toContainText(/NSW NPWS, updated .+, checked/);
    await expect(s).not.toContainText(NO_ALERTS);
    await expectAccessible(page);
  });

  test("an upcoming closure says when it starts", async ({ page }) => {
    await serve(page, alertsFile({ parkAlerts: [alert({ kind: "closure", title: "Closure for track repairs", windows: [{ from: iso(3 * 24 * 60), to: iso(5 * 24 * 60) }] })] }));
    await page.goto(fixtureUrl);
    const soon = safety(page).getByRole("note").filter({ hasText: "Closure for track repairs" });
    await expect(soon).toContainText(/Coming up: closed from \w{3},? \d{1,2} \w{3}\./);
    await expect(safety(page)).not.toContainText("Closed.");
    await expectAccessible(page);
  });

  test("an out-of-date feed says so and never says there are no alerts", async ({ page }) => {
    await serve(page, alertsFile({ npwsGoodMin: -120 }));
    await page.goto(fixtureUrl);
    await expect(safety(page)).toContainText("Alerts may be out of date, last checked 2 hours ago. Check the official site.");
    await expect(safety(page).getByRole("link", { name: "NSW NPWS alerts" })).toHaveAttribute("href", "https://www.nationalparks.nsw.gov.au/alerts");
    await expect(safety(page)).not.toContainText(NO_ALERTS);
    await expectAccessible(page);
  });

  test("a feed never read yet says when we tried, never a last good check", async ({ page }) => {
    await serve(page, alertsFile({ npwsGoodMin: null }));
    await page.goto(fixtureUrl);
    const never = safety(page).getByRole("note").filter({ hasText: "We couldn't check NSW NPWS yet. Check the official site." });
    await expect(never).toContainText(/NSW NPWS, tried \d{1,2}:\d\d\s?[ap]m/);
    await expect(never.getByRole("link", { name: /NSW NPWS alerts/ })).toHaveAttribute("href", "https://www.nationalparks.nsw.gov.au/alerts");
    await expect(safety(page)).not.toContainText("last good check");
    await expect(safety(page)).not.toContainText(NO_ALERTS);
    await expectAccessible(page);
  });

  test("an alert whose time is up is not shown", async ({ page }) => {
    await serve(page, alertsFile({ parkAlerts: [alert({ title: "Ended a minute ago", windows: [{ from: iso(-120), to: iso(-1) }] })] }));
    await page.goto(fixtureUrl);
    await expect(safety(page)).toContainText(CLEAR);
    await expect(safety(page)).not.toContainText("Ended a minute ago");
  });

  test("when alerts can't load, it says so and links the official sites", async ({ page }) => {
    await serve(page, '{"error":"unavailable"}', 503);
    await page.goto(fixtureUrl);
    const error = safety(page).getByRole("note").filter({ hasText: "We couldn't load alerts. Check the official sites." });
    await expect(error).toContainText(/NSW RFS, ACT ESA and NSW NPWS, tried \d{1,2}:\d\d\s?[ap]m/);
    for (const [name, href] of [
      ["NSW RFS fire danger", "https://www.rfs.nsw.gov.au/fire-information/fdr-and-tobans"],
      ["ACT ESA fire danger", "https://esa.act.gov.au/be-emergency-ready/fire-danger-ratings"],
      ["NSW NPWS alerts", "https://www.nationalparks.nsw.gov.au/alerts"],
    ] as const) {
      await expect(error.getByRole("link", { name })).toHaveAttribute("href", href);
    }
    await expect(safety(page)).not.toContainText(NO_ALERTS);
    await expectAccessible(page);
  });

  test("offline with nothing for the park, it never says there are no alerts", async ({ page }) => {
    // As when the service worker hands over its kept copy in flight mode (page.route can't see that, so fake offline).
    await page.addInitScript(() => Object.defineProperty(Navigator.prototype, "onLine", { get: () => false }));
    await serve(page, alertsFile());
    await page.goto(fixtureUrl);
    await expect(safety(page)).toContainText(/You're offline\. Last checked \d+ minutes? ago\./);
    await expect(safety(page)).toContainText("fire danger today.");
    await expect(safety(page)).not.toContainText(NO_ALERTS);
    await expectAccessible(page);
  });

  test("offline with a feed never read, the offline line ages from the feeds that have a copy", async ({ page }) => {
    await page.addInitScript(() => Object.defineProperty(Navigator.prototype, "onLine", { get: () => false }));
    await serve(page, alertsFile({ npwsGoodMin: null, rfsGoodMin: -30 }));
    await page.goto(fixtureUrl);
    const offline = safety(page).getByRole("note").filter({ hasText: "You're offline." });
    await expect(offline).toContainText("You're offline. Last checked 30 minutes ago.");
    await expect(offline).toContainText(/NSW RFS, last good check \d{1,2}:\d\d\s?[ap]m/);
    await expect(safety(page)).toContainText("We couldn't check NSW NPWS yet.");
    await expect(safety(page)).not.toContainText(NO_ALERTS);
  });

  test("online with one feed never read and another out of date, both say so", async ({ page }) => {
    await serve(page, alertsFile({ npwsGoodMin: null, rfsGoodMin: -120 }));
    await page.goto(fixtureUrl);
    await expect(safety(page)).toContainText("We couldn't check NSW NPWS yet.");
    const stale = safety(page).getByRole("note").filter({ hasText: "Alerts may be out of date, last checked 2 hours ago." });
    await expect(stale.getByRole("link", { name: /NSW RFS fire danger/ })).toBeVisible();
    await expect(safety(page)).not.toContainText(NO_ALERTS);
  });

  test("the panel fetches the file again every 5 minutes; an older file or a failed load keeps what it shows", async ({ page }) => {
    await page.clock.install();
    let response = { status: 200, body: alertsFile({ parkAlerts: [alert({ title: "First notice" })] }) };
    await page.route("**/conditions/alerts.json", (r) => r.fulfill({ ...response, contentType: "application/json" }));
    await page.goto(fixtureUrl);
    await expect(safety(page)).toContainText("First notice");

    response = { status: 503, body: '{"error":"unavailable"}' };
    await reloadAfter(page, "05:00");
    await expect(safety(page)).toContainText("First notice");
    await expect(safety(page)).not.toContainText("We couldn't load alerts.");

    response = { status: 200, body: alertsFile({ generatedMin: -60, parkAlerts: [alert({ title: "Older notice" })] }) };
    await reloadAfter(page, "05:00");
    await expect(safety(page)).toContainText("First notice");
    await expect(safety(page)).not.toContainText("Older notice");

    response = { status: 200, body: alertsFile({ generatedMin: 1, parkAlerts: [alert({ title: "Newer notice" })] }) };
    await page.clock.fastForward("05:00");
    await expect(safety(page)).toContainText("Newer notice");
    await expect(safety(page)).not.toContainText("First notice");
  });

  test("if the safety code can't load, it says alerts couldn't load and links the official sites", async ({ page }) => {
    // The safety panel's chunk is the one built script holding its "more-alerts" class; make it fail to load.
    const dir = new URL("../.next/static/chunks/", import.meta.url);
    const panel = readdirSync(dir).filter((f) => f.endsWith(".js") && readFileSync(new URL(f, dir), "utf8").includes("more-alerts"));
    expect(panel).toHaveLength(1);
    await page.route(`**/_next/static/chunks/${panel[0]}`, (r) => r.abort());
    await serve(page, alertsFile());
    await page.goto(fixtureUrl);
    const error = safety(page).getByRole("note").filter({ hasText: "We couldn't load alerts. Check the official sites." });
    await expect(error.getByRole("link", { name: /NSW NPWS alerts/ })).toHaveAttribute("href", "https://www.nationalparks.nsw.gov.au/alerts");
    await expect(error.getByRole("link", { name: /NSW RFS fire danger/ })).toBeVisible();
    await expect(safety(page)).not.toContainText("Checking alerts");
  });

  test("a trail outside any park says no alerts are near it only when NPWS is up to date", async ({ page }) => {
    // A trail with NSW fire districts and no park (from trails.json).
    const parkless = trails.find((x) => !x.park && x.fireDistricts?.length && !x.fireDistricts.includes("ACT"));
    if (!parkless) throw new Error("no NSW trail outside a park");
    const notCovered = "NSW NPWS lists no alerts for tracks near this trail.";
    await serve(page, alertsFile());
    await page.goto(`/trails/${parkless.slug}`);
    await expect(safety(page).getByRole("note").filter({ hasText: notCovered })).toContainText(TIME);
    await expectAccessible(page);

    await page.unrouteAll();
    await serve(page, alertsFile({ npwsGoodMin: -120 }));
    await page.reload();
    await expect(safety(page)).toContainText("Alerts may be out of date");
    await expect(safety(page)).not.toContainText(notCovered);

    await page.unrouteAll();
    await serve(page, alertsFile({ npwsGoodMin: null }));
    await page.reload();
    await expect(safety(page)).toContainText("We couldn't check NSW NPWS yet.");
    await expect(safety(page)).not.toContainText(notCovered);
  });

  test("an ACT trail shows ESA fire danger and says park closures aren't tracked", async ({ page }) => {
    await serve(page, alertsFile());
    await page.goto(`/trails/${ACT_SLUG}`);
    await expect(safety(page).getByRole("note").filter({ hasText: "fire danger today." })).toContainText("ACT Emergency Services Agency, updated");
    const untracked = safety(page).getByRole("note").filter({ hasText: "Park closures aren't tracked here yet." });
    await expect(untracked.getByRole("link", { name: "Check ACT Parks" })).toHaveAttribute("href", "https://www.parks.act.gov.au/");
    await expect(safety(page)).not.toContainText(NO_ALERTS);
    await expectAccessible(page);
  });
});

test.describe("Explore closures", () => {
  test.use({ serviceWorkers: "block" });
  const fixtureName = named(FIXTURE_SLUG);
  const card = (page: Page, name: string) => page.locator(".pcard").filter({ has: page.getByRole("link", { name, exact: true }) });
  const search = (q: string, extra = "") => `/explore?q=${encodeURIComponent(q)}${extra}`;
  const hideChip = (page: Page) => page.getByRole("dialog", { name: "Filters" }).getByRole("group", { name: "Closures" }).getByRole("button", { name: "Hide fully closed trails" });
  const closure = alert({ kind: "closure", title: "Park closed due to storm damage", parks: [{ name: FIXTURE_PARK, whole: true }] });

  test("a closed trail says Closed with source and time; Hide fully closed trails hides it, not a park-wide notice", async ({ page }) => {
    if (!other?.park) throw new Error("no NSW trail in another park");
    await serve(page, alertsFile({ parkAlerts: [closure, alert({ id: "n2", parks: [{ name: other.park, whole: true }] })] }));
    await page.goto(search(fixtureName));
    const badge = card(page, fixtureName).getByRole("note");
    await expect(badge).toContainText("Closed");
    await expect(badge).toContainText("NSW NPWS");
    await expect(badge).toContainText(TIME);
    // The badge sits over the photo but follows the title in the DOM, so the name is read first.
    expect(await card(page, fixtureName).evaluate((el) => {
      const h = el.querySelector("h3");
      const b = el.querySelector(".badge-alert");
      return !!h && !!b && !!(h.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    })).toBe(true);
    expect((await new AxeBuilder({ page }).include(".cards").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()).violations).toEqual([]);

    await page.getByRole("button", { name: "Filters", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "Filters" })).toContainText("Hides trails NSW NPWS lists as fully closed. Partly closed trails and park-wide notices still show.");
    await hideChip(page).click();
    await expect(hideChip(page)).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Escape");
    await expect(card(page, fixtureName)).toHaveCount(0);
    await expect(page).toHaveURL(/open=1/);

    await page.goto(search(other.name, "&open=1"));
    const notice = card(page, other.name).getByRole("note");
    await expect(notice).toContainText("Park alert");
    await expect(notice).toContainText("NSW NPWS");
    await expect(card(page, other.name)).not.toContainText("Closed");
  });

  test("with out-of-date closures there are no badges, a line says so, and the filter is off", async ({ page }) => {
    await serve(page, alertsFile({ npwsGoodMin: -120, parkAlerts: [closure] }));
    await page.goto(search(fixtureName, "&open=1"));
    const line = page.getByRole("note").filter({ hasText: "Closures may be out of date, last checked 2 hours ago." });
    await expect(line.getByRole("link", { name: /NSW NPWS alerts/ })).toHaveAttribute("href", "https://www.nationalparks.nsw.gov.au/alerts");
    await expect(line).toContainText(/NSW NPWS, last good check \d{1,2}:\d\d\s?[ap]m/);
    await expect(card(page, fixtureName)).toBeVisible();
    await expect(card(page, fixtureName).getByRole("note")).toHaveCount(0);
    await expect(line).toContainText("Hide fully closed trails is off until closures are up to date.");
    await page.getByRole("button", { name: /^Filters/ }).click();
    await expect(page.getByRole("dialog", { name: "Filters" })).toContainText("Needs up-to-date closures");
    await expect(hideChip(page)).toHaveAccessibleDescription("Needs up-to-date closures");
    // Chosen from the link: it stays pressed and can be turned off, but can't be turned back on while closures are out of date.
    await expect(hideChip(page)).toHaveAttribute("aria-pressed", "true");
    await expect(hideChip(page)).toBeEnabled();
    await hideChip(page).click();
    await expect(hideChip(page)).toHaveAttribute("aria-pressed", "false");
    await expect(hideChip(page)).toBeDisabled();
    await expect(page).not.toHaveURL(/open=1/);
    await expect(line).not.toContainText("is off until");
  });

  test("if the closures code can't load, the couldn't-load line shows, and it loads again when back online", async ({ page }) => {
    // The closures chunk is the one built script holding its "badge-alert" class; make it fail to load.
    const dir = new URL("../.next/static/chunks/", import.meta.url);
    const chunk = readdirSync(dir).filter((f) => f.endsWith(".js") && readFileSync(new URL(f, dir), "utf8").includes("badge-alert"));
    expect(chunk).toHaveLength(1);
    await page.route(`**/_next/static/chunks/${chunk[0]}`, (r) => r.abort());
    await serve(page, alertsFile({ parkAlerts: [closure] }));
    await page.goto(search(fixtureName, "&open=1"));
    const line = page.getByRole("note").filter({ hasText: "Closures couldn't be loaded." });
    await expect(line.getByRole("link", { name: /NSW NPWS alerts/ })).toHaveAttribute("href", "https://www.nationalparks.nsw.gov.au/alerts");
    await expect(line).toContainText(/NSW NPWS, tried \d{1,2}:\d\d\s?[ap]m/);
    await expect(line).toContainText("Hide fully closed trails is off until closures are up to date.");
    expect((await new AxeBuilder({ page }).include(".results-note").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()).violations).toEqual([]);

    await page.unroute(`**/_next/static/chunks/${chunk[0]}`);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(line).toHaveCount(0);
    // Loaded now: the closed trail is hidden by the filter chosen in the link.
    await expect(card(page, fixtureName)).toHaveCount(0);
  });

  test("Explore fetches closures again every 5 minutes, and never goes back to an older file", async ({ page }) => {
    await page.clock.install();
    let body = alertsFile({ npwsGoodMin: -120, parkAlerts: [closure] });
    await page.route("**/conditions/alerts.json", (r) => r.fulfill({ status: 200, contentType: "application/json", body }));
    await page.goto(search(fixtureName));
    await expect(page.getByRole("note").filter({ hasText: "Closures may be out of date" })).toBeVisible();

    body = alertsFile({ generatedMin: 1, parkAlerts: [closure] });
    await page.clock.fastForward("05:00");
    await expect(card(page, fixtureName).getByRole("note")).toContainText("Closed");
    await expect(page.getByRole("note").filter({ hasText: "Closures may be out of date" })).toHaveCount(0);

    body = alertsFile({ npwsGoodMin: -120, generatedMin: -60, parkAlerts: [closure] });
    await reloadAfter(page, "05:00");
    await expect(card(page, fixtureName).getByRole("note")).toContainText("Closed");
    await expect(page.getByRole("note").filter({ hasText: "Closures may be out of date" })).toHaveCount(0);
  });

  test("when closures can't load, a line says so and links NPWS", async ({ page }) => {
    await serve(page, '{"error":"unavailable"}', 503);
    await page.goto(search(fixtureName));
    const line = page.getByRole("note").filter({ hasText: "Closures couldn't be loaded" });
    await expect(line.getByRole("link", { name: /NSW NPWS alerts/ })).toHaveAttribute("href", "https://www.nationalparks.nsw.gov.au/alerts");
    await expect(line).toContainText(/NSW NPWS, tried \d{1,2}:\d\d\s?[ap]m/);
    await expect(card(page, fixtureName).getByRole("note")).toHaveCount(0);
  });

  test("a part-closed trail shows Park alert, never Closed, and Hide fully closed trails keeps it", async ({ page }) => {
    const part = alert({ kind: "closure", title: "Part of the track closed", parks: [{ name: FIXTURE_PARK, whole: false }], tracks: [{ name: fixtureName, whole: false, at: onFixture }] });
    await serve(page, alertsFile({ parkAlerts: [part] }));
    await page.goto(search(fixtureName, "&open=1"));
    const badge = card(page, fixtureName).getByRole("note");
    await expect(badge).toContainText("Park alert");
    await expect(card(page, fixtureName)).not.toContainText("Closed");
  });

  test("the map marks closed trails' start pins, with a key", async ({ page, isMobile }) => {
    test.skip(isMobile, "the map sits beside the list on desktop");
    await serve(page, alertsFile({ parkAlerts: [closure] }));
    await page.goto(search(fixtureName));
    await expect(page.locator(".ex-map .map-canvas")).toHaveAttribute("data-closed-count", "1");
    await expect(page.locator(".ex-map").getByText("Closed (NSW NPWS)")).toBeVisible();
  });
});

test("Safety today stays readable in flight mode, and an alert drops off when its time is up", async ({ page, context }) => {
  await page.clock.install();
  await page.goto("/explore");
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await page.goto(fixtureUrl);
  await expect(safety(page)).toContainText(DEFAULT_ALERT_TITLE);
  // The service worker writes the response to its cache after handing it to the page: wait for the write.
  await page.waitForFunction(async () => (await (await caches.open("alerts")).keys()).length > 0);

  await context.setOffline(true);
  await page.reload();
  await expect(safety(page)).toContainText(/You're offline\. Last checked \d+ minutes? ago\./);
  await expect(safety(page)).toContainText(DEFAULT_ALERT_TITLE);
  await expectAccessible(page);
  // The stand-in's alert ends 10 minutes after it was served; the panel checks end times as the clock moves.
  await page.clock.fastForward("11:00");
  await expect(safety(page)).not.toContainText(DEFAULT_ALERT_TITLE);
  // Nothing matches the park now, but an offline copy is unconfirmed: never "no alerts".
  await expect(safety(page)).toContainText("You're offline.");
  await expect(safety(page)).not.toContainText(NO_ALERTS);
});
