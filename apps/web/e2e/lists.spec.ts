import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { newEmail, signInByEmail } from "./auth";
import { ACT_SLUG, FIXTURE_SLUG } from "./fixtures";

const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

test("signed out, Save on a card asks you to sign in", async ({ page }) => {
  await page.goto("/explore");
  await page.locator(".pcard").first().getByRole("button", { name: /^Save / }).click();
  await expect(page.getByRole("dialog", { name: "Sign in to save trails" })).toBeVisible();
});

test("save a trail to Favourites and a new list, then find both under Saved", async ({ page }) => {
  await signInByEmail(page, newEmail("lists"));
  await page.goto(`/trails/${FIXTURE_SLUG}`);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "Saved to Favourites" });
  await expect(sheet.getByRole("checkbox", { name: /Favourites/ })).toBeChecked();
  expect((await new AxeBuilder({ page }).include("dialog[open]").withTags(WCAG).analyze()).violations).toEqual([]);

  await sheet.getByRole("button", { name: "New list" }).click();
  const form = page.getByRole("dialog", { name: "New list" });
  await form.getByLabel("Name").fill("Harbour walks");
  await form.getByText("Anyone with the link").click();
  await page.getByRole("button", { name: "Create list" }).click();
  await expect(sheet.getByRole("checkbox", { name: /Harbour walks/ })).toBeChecked();
  await sheet.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("button", { name: "Saved", exact: true })).toHaveAttribute("aria-pressed", "true");

  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Saved" }).click();
  await expect(page.getByRole("link", { name: /Favourites 1 trail/ })).toBeVisible();
  await page.getByRole("link", { name: /Harbour walks/ }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Harbour walks" })).toBeVisible();
  await expect(page.locator(".pcard")).toHaveCount(1);
  await expect(page).toHaveTitle(/\S/); // client navigation sets the title just after the content
  expect((await new AxeBuilder({ page }).withTags(WCAG).analyze()).violations).toEqual([]);
});

test("a save made offline is kept and sent when back online", async ({ page, context }) => {
  await signInByEmail(page, newEmail("offline-save"));
  await page.goto(`/trails/${ACT_SLUG}`);
  // The save sheet loads on the first tap: offline, only the service worker's copy can answer.
  // A worker that activates while this page loads can miss claiming it; a reload always comes under its control.
  await page.evaluate(() => navigator.serviceWorker.ready);
  if (!(await page.evaluate(() => !!navigator.serviceWorker.controller))) await page.reload();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await context.setOffline(true);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved on this phone")).toBeVisible();
  await page.getByRole("button", { name: "Done" }).click();
  await context.setOffline(false);
  await expect
    .poll(async () => {
      const res = await page.request.get("/v1/me/saved");
      return res.ok() ? ((await res.json()) as string[]) : [];
    })
    .toContain(ACT_SLUG);
});
