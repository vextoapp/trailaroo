import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import { v7 as uuidv7 } from "uuid";
import { staffFor } from "../playwright.config";
import { newEmail, signInByEmail } from "./auth";

/** A trail no other spec reviews: this review ends up live at 3 stars, which would change other specs' ratings. */
const SLUG = "narrow-neck-2522352";
const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

/** Posts a review the way the outbox does (same origin, with an Idempotency-Key). */
async function postReview(page: Page, body: string) {
  const status = await page.evaluate(
    async ({ slug, body, key }) => {
      const res = await fetch(`/v1/trails/${slug}/reviews`, { method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": key }, body: JSON.stringify({ rating: 3, body, hikedOn: "2026-05-02" }) });
      return res.status;
    },
    { slug: SLUG, body, key: uuidv7() },
  );
  expect(status).toBe(201);
}

test("staff removes a review, the author appeals, and a second staff member restores it", async ({ page: sam, browser }, info) => {
  const body = `Moderation flow ${info.project.name} ${Date.now()}: views from the ridge.`;
  const author = await browser.newPage();
  await signInByEmail(author, newEmail("appealer"));
  await postReview(author, body);

  // Staff A removes it from the Waiting tab, with a reason. (This test's own page, so axe can run on it.)
  await signInByEmail(sam, staffFor(info.project.name, "moderation"));
  await sam.goto("/moderation");
  await expect(sam.getByRole("heading", { name: "Moderation", level: 1 })).toBeVisible();
  const item = sam.getByRole("article").filter({ hasText: body });
  await expect(item.getByText("New member, checked by a person")).toBeVisible();
  expect((await new AxeBuilder({ page: sam }).include("main").withTags(WCAG).analyze()).violations).toEqual([]);
  await item.getByRole("button", { name: "Remove…" }).click();
  const sheet = sam.getByRole("dialog", { name: "Remove this post?" });
  await sheet.getByLabel("Not about this trail").check();
  expect((await new AxeBuilder({ page: sam }).include("dialog[open]").withTags(WCAG).analyze()).violations).toEqual([]);
  await sheet.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(sam.getByRole("status")).toHaveText("Done. It's in recent decisions.");
  await expect(sam.getByRole("table", { name: "Recent moderation decisions" })).toContainText("removed a review on");

  // The author sees why, and appeals.
  await author.goto("/you");
  const mine = author.getByRole("listitem").filter({ hasText: "Removed: not about this trail" });
  await expect(mine).toBeVisible();
  await mine.getByRole("button", { name: /^Appeal/ }).click();
  const appeal = author.getByRole("dialog", { name: "Appeal this decision" });
  await appeal.getByLabel("Why should it be restored?").fill("It is about this trail: the ridge is the summit.");
  await appeal.getByRole("button", { name: "Send appeal" }).click();
  await expect(appeal.getByRole("status")).toHaveText("Appeal sent. You'll see the answer here.");
  await appeal.getByRole("button", { name: "Done" }).click();
  await expect(author.getByText("Appeal sent. A moderator will look at it.")).toBeVisible();

  // The moderator who removed it can't decide the appeal; a second one restores it.
  await sam.getByRole("tab", { name: /^Appeals/ }).click();
  await expect(sam.getByRole("article").filter({ hasText: body }).getByText("You removed this")).toBeVisible();
  const jo = await browser.newPage();
  await signInByEmail(jo, staffFor(info.project.name, "appeals"));
  await jo.goto("/moderation");
  await jo.getByRole("tab", { name: /^Appeals/ }).click();
  const appealed = jo.getByRole("article").filter({ hasText: body });
  await appealed.getByRole("button", { name: "Restore" }).click();
  await expect(jo.getByRole("status")).toHaveText("Done. It's in recent decisions.");

  await author.reload();
  await expect(author.getByRole("listitem").filter({ hasText: "Appeal accepted: restored." })).toContainText("Live");
});

test("members can't open the queue", async ({ page }) => {
  await signInByEmail(page, newEmail("nosy"));
  await page.goto("/moderation");
  await expect(page.getByText("Only stewards and staff can moderate.")).toBeVisible();
});
