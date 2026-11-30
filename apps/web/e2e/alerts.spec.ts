import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { type AlertsFile, alertsFileSchema, type ParkAlert, todayIn } from "../../../packages/core/src/alerts";
import { ACT_SLUG, FIXTURE_PARK, FIXTURE_SLUG } from "./fixtures";

/** The title of the one current alert the alerts stand-in (alerts-fixture.mjs) serves for the fixture park. */
const DEFAULT_ALERT_TITLE = "Track works near Hermitage Foreshore";
const fixtureUrl = `/trails/${FIXTURE_SLUG}`;
const TIME = /\d{1,2}:\d\d\s?[ap]m/;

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
function alertsFile({ parkAlerts = [], npwsGoodMin = -5 }: { parkAlerts?: ParkAlert[]; npwsGoodMin?: number } = {}): string {
  const feed = { ok: true, checkedAt: iso(-5), lastGoodAt: iso(-5), issuedAt: iso(-60) };
  const days = [0, 1].map((d) => ({ date: todayIn(new Date(Date.now() + d * 86_400_000)), rating: "moderate" as const, totalFireBan: false }));
  const file: AlertsFile = {
    version: 1,
    generatedAt: iso(-5),
    feeds: { rfs: feed, esa: feed, npws: { ok: npwsGoodMin > -60, checkedAt: iso(-5), lastGoodAt: iso(npwsGoodMin) } },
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
    await expect(closed.getByRole("link", { name: /Read it on the NPWS site/ })).toHaveAttribute("href", "https://www.nationalparks.nsw.gov.au/alerts");
    await expect(safety(page)).toContainText("fire danger today.");
    await expect(safety(page)).not.toContainText("No alerts");
    await expectAccessible(page);
  });

  test("nothing for the park says so, with a time", async ({ page }) => {
    await serve(page, alertsFile({ parkAlerts: [alert({ parks: [{ name: "Royal National Park", whole: true }], kind: "closure" })] }));
    await page.goto(fixtureUrl);
    const clear = safety(page).getByRole("note").filter({ hasText: "No alerts from NSW NPWS for this park." });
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
    await expect(s.getByText("2 more alerts for this park")).toBeVisible();
    await expect(s.getByText("Campfire ban in this park")).toBeHidden();
    await s.getByText("2 more alerts for this park").click();
    const ban = s.getByRole("note").filter({ hasText: "Campfire ban in this park" });
    await expect(ban).toContainText("Fire ban");
    await expect(ban).toContainText(/NSW NPWS, posted .+, checked/);
    await expect(s).not.toContainText("No alerts");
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
    await expect(safety(page)).not.toContainText("No alerts");
    await expectAccessible(page);
  });

  test("an alert whose time is up is not shown", async ({ page }) => {
    await serve(page, alertsFile({ parkAlerts: [alert({ title: "Ended a minute ago", windows: [{ from: iso(-120), to: iso(-1) }] })] }));
    await page.goto(fixtureUrl);
    await expect(safety(page)).toContainText("No alerts from NSW NPWS for this park.");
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
    await expect(safety(page)).not.toContainText("No alerts");
    await expectAccessible(page);
  });

  test("offline with nothing for the park, it never says there are no alerts", async ({ page }) => {
    // As when the service worker hands over its kept copy in flight mode (page.route can't see that, so fake offline).
    await page.addInitScript(() => Object.defineProperty(Navigator.prototype, "onLine", { get: () => false }));
    await serve(page, alertsFile());
    await page.goto(fixtureUrl);
    await expect(safety(page)).toContainText(/You're offline\. Last checked \d+ minutes? ago\./);
    await expect(safety(page)).toContainText("fire danger today.");
    await expect(safety(page)).not.toContainText("No alerts");
    await expectAccessible(page);
  });

  test("an ACT trail shows ESA fire danger and says park closures aren't tracked", async ({ page }) => {
    await serve(page, alertsFile());
    await page.goto(`/trails/${ACT_SLUG}`);
    await expect(safety(page).getByRole("note").filter({ hasText: "fire danger today." })).toContainText("ACT Emergency Services Agency, updated");
    const untracked = safety(page).getByRole("note").filter({ hasText: "Park closures aren't tracked here yet." });
    await expect(untracked.getByRole("link", { name: "Check ACT Parks" })).toHaveAttribute("href", "https://www.parks.act.gov.au/");
    await expect(safety(page)).not.toContainText("No alerts");
    await expectAccessible(page);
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
  await expect(safety(page)).not.toContainText("No alerts");
});
