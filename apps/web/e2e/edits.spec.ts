import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { staffFor } from "../playwright.config";
import { newEmail, signInByEmail } from "./auth";
import { ACT_SLUG, FIXTURE_SLUG } from "./fixtures";

const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

test("report a problem with a trail page", async ({ page }) => {
  await signInByEmail(page, newEmail("problem"));
  await page.goto(`/trails/${FIXTURE_SLUG}`);
  await page.getByRole("link", { name: "Report a problem" }).click();
  const sheet = page.getByRole("dialog", { name: "Report a problem" });
  await expect(sheet).toBeVisible();
  expect((await new AxeBuilder({ page }).include("dialog[open]").withTags(WCAG).analyze()).violations).toEqual([]);
  await sheet.getByText("The trail is closed").click();
  await sheet.getByLabel(/Tell us more/).fill("Bridge washed away at the creek crossing");
  await page.getByRole("button", { name: "Send report" }).click();
  await expect(sheet.getByRole("status")).toHaveText("Thanks. A moderator will look at it.");
});

test("a new member's suggested edit waits for a moderator", async ({ page }) => {
  await signInByEmail(page, newEmail("suggest"));
  await page.goto(`/trails/${FIXTURE_SLUG}`);
  await page.getByRole("link", { name: "Suggest an edit" }).first().click();
  const sheet = page.getByRole("dialog", { name: "Suggest an edit" });
  await sheet.getByRole("button", { name: "Name" }).click();
  await sheet.getByLabel("The name it should have").fill("Hermitage Foreshore Track");
  await page.getByRole("button", { name: "Send for checking" }).click();
  await expect(sheet.getByRole("status")).toHaveText("Thanks. A moderator will check it.");
});

test("a staff description replaces the one from map data, credited to its author", async ({ page }, info) => {
  await signInByEmail(page, staffFor(info.project.name, "reviews"));
  await page.goto(`/trails/${ACT_SLUG}#suggest-edit`);
  const sheet = page.getByRole("dialog", { name: "Suggest an edit" });
  const text = `A quiet fire trail through pine plantation and open grassland ${info.project.name} ${info.retry}.`;
  await sheet.getByLabel("Description").fill(text);
  await page.getByRole("button", { name: "Send for checking" }).click();
  await expect(sheet.getByRole("status")).toContainText("Your description is live now");
  // The page is cached for 5 minutes; the API has it at once.
  const res = await page.request.get(`/v1/trails/${ACT_SLUG}`);
  expect(await res.json()).toMatchObject({ description: text, descriptionBy: expect.arrayContaining([`staff-${info.project.name}-reviews`]) });
});

test("signed out, Report a problem asks you to sign in", async ({ page }) => {
  await page.goto(`/trails/${FIXTURE_SLUG}`);
  await page.getByRole("link", { name: "Report a problem" }).click();
  await expect(page.getByRole("dialog", { name: "Sign in to post a report" })).toBeVisible();
});
