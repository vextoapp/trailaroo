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

test("a review written with no signal waits for its writer, not for whoever signs in next", async ({ page, context }, info) => {
  test.setTimeout(90_000);
  const [alex, sam] = [newEmail("alex"), newEmail("sam")];
  await signInByEmail(page, alex);
  await page.goto(`/trails/${FIXTURE_SLUG}#write-review`);
  const sheet = page.getByRole("dialog", { name: /^Review / });
  await sheet.locator("label[for=star-4]").click();
  await sheet.getByLabel(/What was it like/).fill("Written by Alex, out of range.");
  await context.setOffline(true);
  await page.getByRole("button", { name: "Post review" }).click();
  await expect(reviewsSection(page).getByRole("status").filter({ hasText: "Saved on this phone" })).toBeVisible();

  // Alex's session is gone by the time there's signal, and Sam signs in.
  await context.clearCookies();
  await context.setOffline(false);
  await signInByEmail(page, sam);
  const notSent = page.getByRole("region", { name: "Not sent yet" });
  await expect(notSent.getByText("1 thing written on this phone is waiting for the account that wrote it to sign in here.")).toBeVisible();
  await expect(notSent.getByRole("button")).toHaveCount(0);
  await expect(page.getByText("Reviews, photos and reports you post show here")).toBeVisible(); // nothing went out as Sam
  expect((await new AxeBuilder({ page }).withTags(WCAG).analyze()).violations).toEqual([]);
  await page.screenshot({ path: info.outputPath("waiting-other.png"), fullPage: true });

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByText("Sign in to write reviews")).toBeVisible();
  await signInByEmail(page, alex);
  await expect(notSent).toBeHidden();
  await expect
    .poll(async () => {
      const res = await page.request.get("/v1/me/contributions");
      return (await res.text()).includes('"review"');
    })
    .toBe(true);
});

test("asks whose an old waiting write is, and sends it only on a yes", async ({ page }, info) => {
  await signInByEmail(page, newEmail("claims"));
  // As the app kept writes before each had an owner.
  await page.evaluate(
    (slug) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open("trailaroo");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction("outbox", "readwrite");
          const at = Date.now() - 24 * 60 * 60 * 1000;
          const write = (path: string, method: string) => tx.objectStore("outbox").add({ key: crypto.randomUUID(), method, path, createdAt: at, attempts: 0, state: "queued" });
          write(`/v1/me/favourites/${slug}`, "PUT");
          write("/v1/me", "DELETE");
          tx.oncomplete = () => {
            open.result.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
    FIXTURE_SLUG,
  );
  await page.reload();
  const notSent = page.getByRole("region", { name: "Not sent yet" });
  await expect(notSent.getByRole("listitem")).toHaveCount(2);
  await expect(notSent.getByRole("button", { name: /^Send as me/ })).toHaveCount(1); // never for deleting an account
  expect((await new AxeBuilder({ page }).withTags(WCAG).analyze()).violations).toEqual([]);
  await page.screenshot({ path: info.outputPath("waiting-choose.png"), fullPage: true });

  await notSent.getByRole("button", { name: /^Send as me: Change to your lists/ }).click();
  await expect(notSent.getByRole("listitem")).toHaveCount(1);
  const discard = notSent.getByRole("button", { name: /^Discard: Request to delete an account/ });
  await discard.click();
  const ask = page.getByRole("dialog", { name: "Discard this?" });
  await expect(ask.getByText(/^Request to delete an account, .+ you can't get it back/)).toBeVisible();
  expect((await new AxeBuilder({ page }).withTags(WCAG).analyze()).violations).toEqual([]);
  await page.screenshot({ path: info.outputPath("waiting-discard.png") });
  await ask.getByRole("button", { name: "Keep it" }).click();
  await expect(ask).toBeHidden();
  await expect(discard).toBeFocused();
  await expect(notSent.getByRole("listitem")).toHaveCount(1);

  // Someone signs in in another tab: the question and the list go at once, before the API says who's here now.
  await discard.click();
  await expect(ask).toBeVisible();
  await page.context().route("**/v1/me", () => {}); // never answers
  const other = await page.context().newPage();
  await other.goto("/~offline");
  await other.evaluate(() => localStorage.setItem("ta-session", `${Date.now()}-other`));
  await expect(ask).toBeHidden();
  await expect(notSent).toBeHidden();
  await other.close();
  await page.context().unroute("**/v1/me");
  await page.reload();

  await discard.click();
  await ask.getByRole("button", { name: "Discard", exact: true }).click();
  await expect(notSent).toBeHidden();
  await expect(page.locator("#you-h")).toBeFocused(); // the section went with its last write
  await expect.poll(async () => (await page.request.get(`/v1/me/lists?trail=${FIXTURE_SLUG}`)).text()).toContain('"contains":true');
  expect((await page.request.get("/v1/me")).ok()).toBe(true);
});

test("You never shows an account that was signed out while its answer was on its way", async ({ page }) => {
  await signInByEmail(page, newEmail("latest"));
  // Until this is kept, each page load asks /v1/me for it too, and could take the answer meant for the page.
  await expect.poll(() => page.evaluate(() => localStorage.getItem("lighthouse-member"))).not.toBeNull();
  await page.goto("about:blank"); // ends the signed-in page's own requests, so none of them is caught below
  let asked = 0;
  // On the context: the service worker makes the page's requests.
  await page.context().route("**/v1/me", async (route) => {
    if (asked++) return route.fallback();
    const response = await route.fetch();
    const me = { ...(await response.json()), name: "Earlier Person" };
    await page.evaluate(() => localStorage.setItem("ta-session", `${Date.now()}-other`)); // someone signs in in another tab
    await route.fulfill({ response, json: me });
  });
  await page.goto("/you");
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
  await expect(page.getByText("Earlier Person")).toHaveCount(0);
  expect(asked).toBeGreaterThan(1);
});

test("the waiting list catches up with another tab when it's looked at again", async ({ page }) => {
  await signInByEmail(page, newEmail("tabs"));
  const change = (kind: "add" | "clear") =>
    page.evaluate(
      (what) =>
        new Promise<void>((resolve, reject) => {
          const open = indexedDB.open("trailaroo");
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const tx = open.result.transaction("outbox", "readwrite");
            const box = tx.objectStore("outbox");
            if (what === "add") box.add({ key: crypto.randomUUID(), method: "POST", path: "/v1/reports", createdAt: Date.now() - 24 * 60 * 60 * 1000, attempts: 0, state: "queued" });
            else box.clear();
            tx.oncomplete = () => {
              open.result.close();
              resolve();
            };
            tx.onerror = () => reject(tx.error);
          };
        }),
      kind,
    );
  await change("add");
  await page.reload();
  const notSent = page.getByRole("region", { name: "Not sent yet" });
  await expect(notSent.getByRole("listitem")).toHaveCount(1);
  await change("clear"); // as another tab would, which this one isn't told about
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(notSent).toBeHidden();
});
