import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { staffFor } from "../playwright.config";
import { newEmail, signInByEmail } from "./auth";
import { ACT_SLUG, FIXTURE_SLUG } from "./fixtures";

/** A JPEG with GPS, camera and date EXIF (apps/api/test/fixtures/gps.jpg). */
const GPS_JPEG = fileURLToPath(new URL("../../api/test/fixtures/gps.jpg", import.meta.url));

test("a new member posts a review with two photos in under 30 seconds", async ({ page }) => {
  await signInByEmail(page, newEmail("photos"));
  await page.goto(`/trails/${FIXTURE_SLUG}#write-review`);
  const sheet = page.getByRole("dialog", { name: /^Review / });
  await expect(sheet).toBeVisible();
  const started = Date.now();
  await sheet.locator("label[for=star-4]").click();
  await sheet.getByLabel("Add photos").setInputFiles([GPS_JPEG, GPS_JPEG]);
  // No AI here (e2e has no key), so each photo needs a description typed by hand.
  for (let i = 0; i < 2; i++) {
    await sheet.getByRole("button", { name: /^Photo details/ }).nth(i).click();
    const details = page.getByRole("dialog", { name: "Photo details" });
    await details.getByLabel("Describe the photo for people who can't see it").fill(`Harbour view ${i + 1}`);
    await details.getByRole("button", { name: "Done" }).click();
  }
  await page.getByRole("button", { name: "Post review" }).click();
  await expect(page.locator("section#reviews").getByRole("status").filter({ hasText: "Waiting for a moderator" })).toBeVisible();
  expect(Date.now() - started).toBeLessThan(30_000);
});

test("a staff photo goes live, and its public copy carries no location or camera data", async ({ page, request }, info) => {
  const staff = staffFor(info.project.name, "photos");
  const slug = info.project.name === "phone" ? ACT_SLUG : FIXTURE_SLUG;
  await signInByEmail(page, staff);
  await page.goto(`/trails/${slug}#write-review`);
  const sheet = page.getByRole("dialog", { name: /^Review / });
  await sheet.locator("label[for=star-5]").click();
  await sheet.getByLabel("Add photos").setInputFiles(GPS_JPEG);
  await sheet.getByRole("button", { name: /^Photo details/ }).click();
  const details = page.getByRole("dialog", { name: "Photo details" });
  await details.getByLabel("Describe the photo for people who can't see it").fill("Sandstone steps down to the water");
  await details.getByRole("button", { name: "Done" }).click();
  await sheet.getByText("More details: date, difficulty, parking").click();
  await sheet.getByLabel("Hiked on").fill(`2026-0${4 + info.retry}-${10 + info.repeatEachIndex}`);
  await page.getByRole("button", { name: "Post review" }).click();
  await expect(page.locator("section#reviews").getByRole("status").filter({ hasText: "Posted" })).toBeVisible();

  const img = page.locator("section#reviews").getByRole("img", { name: "Sandstone steps down to the water" }).first();
  await expect(img).toBeVisible();
  const src = (await img.getAttribute("src")) ?? "";
  const bytes = Buffer.from(await (await request.get(src)).body()).toString("latin1");
  expect(bytes.startsWith("RIFF")).toBe(true); // WebP
  for (const marker of ["Exif", "GPS", "TestCam"]) expect(bytes).not.toContain(marker);
  await expect(page.locator("section#reviews").getByText(/Photos by .*CC BY-SA 4\.0/).first()).toBeVisible();
});
