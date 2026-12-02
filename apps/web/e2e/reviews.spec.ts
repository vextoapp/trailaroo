import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { staffFor } from "../playwright.config";
import { newEmail, signInByEmail, signInInSheet } from "./auth";
import { ACT_SLUG, FIXTURE_SLUG } from "./fixtures";

const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const reviewsSection = (page: Page) => page.locator("section#reviews");

test("a new member posts a review in under 30 seconds and sees it waiting for a moderator", async ({ page }) => {
  await page.goto(`/trails/${FIXTURE_SLUG}#reviews`);
  await reviewsSection(page).getByRole("button", { name: "Write a review" }).click();
  await signInInSheet(page, newEmail("reviewer"));
  // Signed in: the write sheet opens. Time from here to the moderation receipt (SPEC M3: under 30 seconds).
  const sheet = page.getByRole("dialog", { name: /^Review / });
  await expect(sheet).toBeVisible();
  const started = Date.now();
  expect((await new AxeBuilder({ page }).include("dialog[open]").withTags(WCAG).analyze()).violations).toEqual([]);
  await sheet.locator("label[for=star-4]").click();
  await sheet.getByLabel(/What was it like/).fill("Flat and pretty, with harbour views the whole way.");
  await sheet.getByRole("button", { name: "Views" }).click();
  await page.getByRole("button", { name: "Post review" }).click();
  await expect(reviewsSection(page).getByRole("status").filter({ hasText: "Waiting for a moderator" })).toBeVisible();
  expect(Date.now() - started).toBeLessThan(30_000);
  await expect(reviewsSection(page).getByText("Flat and pretty")).toBeVisible();
});

test("asking to post without stars says what's missing", async ({ page }) => {
  await signInByEmail(page, newEmail("nostars"));
  await page.goto(`/trails/${FIXTURE_SLUG}#write-review`);
  const sheet = page.getByRole("dialog", { name: /^Review / });
  await page.getByRole("button", { name: "Post review" }).click();
  await expect(sheet.getByRole("alert")).toHaveText("Choose a star rating to post.");
});

test("a staff review goes live, shows its rating, and Explore can sort and filter by it", async ({ page }, info) => {
  const staff = staffFor(info.project.name, "reviews");
  const slug = info.project.name === "phone" ? ACT_SLUG : FIXTURE_SLUG;
  await signInByEmail(page, staff);
  await page.goto(`/trails/${slug}#write-review`);
  const sheet = page.getByRole("dialog", { name: /^Review / });
  await sheet.locator("label[for=star-5]").click();
  await sheet.getByLabel(/What was it like/).fill("A favourite, every season.");
  await sheet.getByText("More details: date, difficulty, parking").click();
  // A different date per retry, so a retried test isn't refused as a second review of the same hike.
  await sheet.getByLabel("Hiked on").fill(`2026-0${1 + info.retry}-${10 + info.repeatEachIndex}`);
  await page.getByRole("button", { name: "Post review" }).click();
  await expect(reviewsSection(page).getByRole("status").filter({ hasText: "Posted" })).toBeVisible();

  // Search reads the live reviews from the API.
  const search = reviewsSection(page).getByRole("searchbox", { name: "Search reviews" });
  await page.goto(`/trails/${slug}#reviews`);
  await search.fill("favourite");
  await expect(reviewsSection(page).getByText(/1 review matches|reviews match/)).toBeVisible();
  await search.fill("zzzz-nothing-like-this");
  await expect(reviewsSection(page).getByText("No reviews match")).toBeVisible();

  await page.goto("/explore?rating=4.5&sort=rated");
  const card = page.locator(".pcard", { has: page.locator(`a[href="/trails/${slug}"]`) });
  await expect(card.getByRole("img", { name: /Rated 5\.0 out of 5/ })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Sort" })).toHaveValue("rated");
});
