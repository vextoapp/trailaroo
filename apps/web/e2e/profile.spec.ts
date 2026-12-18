import { readFileSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { newEmail, signInByEmail } from "./auth";

const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

test("edit your profile, see it public, download your data, then delete the account", async ({ page }, info) => {
  await signInByEmail(page, newEmail("profile"));
  const handle = `walker_${info.project.name}_${Date.now() % 100_000}`;

  await page.getByRole("button", { name: "Edit profile" }).click();
  const sheet = page.getByRole("dialog", { name: "Edit profile" });
  await expect(sheet).toBeVisible();
  await sheet.getByLabel("Name").fill("Sam Walker");
  await sheet.getByLabel("Handle").fill("Not Valid!");
  await sheet.getByRole("button", { name: "Save profile" }).click();
  await expect(sheet.getByRole("alert")).toContainText("3 to 20 lower-case letters");
  await sheet.getByLabel("Handle").fill(handle);
  await sheet.getByLabel(/^Bio/).fill("Slow on the climbs.");
  expect((await new AxeBuilder({ page }).include("dialog[open]").withTags(WCAG).analyze()).violations).toEqual([]);
  await sheet.getByRole("button", { name: "Save profile" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Profile" })).toHaveText("Profile saved.");
  await expect(page.getByText(`@${handle}`)).toBeVisible();
  expect((await new AxeBuilder({ page }).include("main").withTags(WCAG).analyze()).violations).toEqual([]);

  // The public page shows only public things.
  await page.goto(`/u/${handle}`);
  await expect(page.getByRole("heading", { name: "Sam Walker", level: 1 })).toBeVisible();
  await expect(page.getByText("Slow on the climbs.")).toBeVisible();
  expect((await new AxeBuilder({ page }).include("main").withTags(WCAG).analyze()).violations).toEqual([]);

  // Download everything.
  await page.goto("/you");
  const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: /Download everything/ }).click()]);
  const data = JSON.parse(readFileSync((await file.path()) ?? "", "utf8")) as { account: { handle: string } };
  expect(data.account.handle).toBe(handle);

  // Delete, after confirming.
  await page.getByRole("button", { name: /Delete account/ }).click();
  const confirm = page.getByRole("dialog", { name: "Delete your account?" });
  await expect(confirm).toBeVisible();
  expect((await new AxeBuilder({ page }).include("dialog[open]").withTags(WCAG).analyze()).violations).toEqual([]);
  await confirm.getByRole("button", { name: "Keep my account" }).click();
  await expect(confirm).toBeHidden();
  await page.getByRole("button", { name: /Delete account/ }).click();
  await page.getByRole("dialog", { name: "Delete your account?" }).getByRole("button", { name: "Delete my account" }).click();
  // Signed out, the logbook loads too and has its own status line.
  await expect(page.getByRole("status").filter({ hasText: "account is deleted" })).toHaveText("Your account is deleted. Thanks for hiking with us.");
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();

  const gone = await page.goto(`/u/${handle}`);
  expect(gone?.status()).toBe(404);
});
