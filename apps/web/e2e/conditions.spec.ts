import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { newEmail, signInByEmail } from "./auth";
import { FIXTURE_SLUG } from "./fixtures";

const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
/** Trails with one mapped water point each: one per project, so phone and desktop runs never report on the same point. */
const WATER_SLUGS: Record<string, string> = { phone: "bathers-way-1871114", desktop: "manly-dam-mtb-trail-2432763" };

const tag = () => Math.random().toString(36).slice(2, 8);

test("a new member's closure shows at once, unconfirmed and below the official alerts", async ({ page }) => {
  const note = `Gate locked at the car park ${tag()}`;
  await signInByEmail(page, newEmail("closure"));
  await page.goto(`/trails/${FIXTURE_SLUG}#report-conditions`);
  const sheet = page.getByRole("dialog", { name: /What's it like on/ });
  await expect(sheet).toBeVisible();
  expect((await new AxeBuilder({ page }).include("dialog[open]").withTags(WCAG).analyze()).violations).toEqual([]);
  await sheet.getByRole("button", { name: "Closed" }).click();
  await sheet.getByLabel(/Where, or anything else/).fill(note);
  await page.getByRole("button", { name: "Post report" }).click();

  const report = page.locator("#conditions .notice", { hasText: note });
  await expect(report).toBeVisible();
  await expect(report).toContainText("Unconfirmed");
  await expect(report).toContainText("Community report, not official");
  // Official alerts (the fixture's park notice) come first on the page.
  const official = page.getByText("Track works near Hermitage Foreshore").first();
  await expect(official).toBeVisible();
  const officialFirst = await official.evaluate((a, b) => Boolean(a.compareDocumentPosition(b as Node) & Node.DOCUMENT_POSITION_FOLLOWING), await report.elementHandle());
  expect(officialFirst).toBe(true);
});

test("a water report pins to a water point, and the author can clear it", async ({ page }, testInfo) => {
  await signInByEmail(page, newEmail("water"));
  await page.goto(`/trails/${WATER_SLUGS[testInfo.project.name]}#report-conditions`);
  const sheet = page.getByRole("dialog", { name: /What's it like on/ });
  await sheet.getByRole("button", { name: "Water" }).click();
  await sheet.getByRole("button", { name: "Tank empty" }).click();
  const note = `Tap dry ${tag()}`;
  await sheet.getByLabel(/Where, or anything else/).fill(note);
  await page.getByRole("button", { name: "Post report" }).click();
  const report = page.locator("#conditions .notice", { hasText: note });
  await expect(report).toContainText("Water at");
  await expect(report).toContainText("Expires");
  // The map marks that water point dry, with a key to say what the mark means.
  const id = (await report.getAttribute("id"))?.replace("report-", "");
  const map = page.locator(".map-canvas");
  await map.scrollIntoViewIfNeeded();
  await expect(map).toHaveAttribute("data-water", new RegExp(`:dry:${id}`));
  await expect(page.getByRole("list", { name: "Water reports on the map" })).toContainText("No water, reported by a hiker");
  await report.getByRole("button", { name: "Gone now" }).click();
  await expect(report).toHaveCount(0); // cleared reports leave the list
  await expect(map).not.toHaveAttribute("data-water", new RegExp(`${id}`)); // and the map
});

test("signed out, Report conditions asks you to sign in", async ({ page }) => {
  await page.goto(`/trails/${FIXTURE_SLUG}#conditions`);
  await page.locator("#conditions").getByRole("button", { name: "Report conditions" }).click();
  await expect(page.getByRole("dialog", { name: "Sign in to post a report" })).toBeVisible();
});
