import AxeBuilder from "@axe-core/playwright";
import { type Browser, expect, type Page, test } from "@playwright/test";
import * as z from "zod/mini";
import { newEmail, signInByEmail } from "./auth";
import { ACT_SLUG } from "./fixtures";

// A change goes under the account it was made for, or not at all: the whole way from the app, through the web server,
// to the API. The app asks who is signed in and then sends, so someone else can sign in (an emailed link in another
// tab) in between. Only the API can catch that.

const handle = async (page: Page) => z.object({ handle: z.string() }).parse(await (await page.request.get("/v1/me")).json()).handle;
const savedTrails = async (page: Page) => z.array(z.string()).parse(await (await page.request.get("/v1/me/saved")).json());

test("a save made just as someone else signs in waits for its owner, and never reaches the other account", async ({ page, context, browser }) => {
  const owner = newEmail("owner");
  await signInByEmail(page, owner);
  const other = await browser.newContext();
  const otherPage = await other.newPage();
  await signInByEmail(otherPage, newEmail("other"));

  let swapped = false;
  await context.route("**/v1/me", async (route) => {
    if (swapped) return route.continue();
    const response = await route.fetch();
    swapped = true;
    await context.addCookies(await other.cookies());
    await route.fulfill({ response });
  });
  const answered = page.waitForResponse((r) => r.request().method() === "PUT" && r.url().endsWith(`/items/${ACT_SLUG}`));
  await page.goto(`/trails/${ACT_SLUG}`);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  expect((await answered).status()).toBe(409);
  expect(await savedTrails(otherPage)).toEqual([]);

  await context.clearCookies(); // not Sign out: that would end the other person's session, which this browser shares
  await signInByEmail(page, owner);
  await expect.poll(() => savedTrails(page)).toEqual([ACT_SLUG]);
  expect(await savedTrails(otherPage)).toEqual([]);
  await other.close();
});

const REFUSED = "Another account signed in on this phone, so your request was cancelled. To delete your account, sign in to it again and use Delete account.";
const notice = (page: Page) => page.locator(".notice", { hasText: "Your account wasn't deleted." });
const serious = async (page: Page) =>
  (await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()).violations.filter((v) => v.impact === "serious" || v.impact === "critical");

/** Two people, each signed in in a browser of their own, and the first one's delete sheet open. */
async function two(page: Page, browser: Browser) {
  const owner = newEmail("owner");
  await signInByEmail(page, owner);
  const other = await browser.newContext();
  const otherPage = await other.newPage();
  await signInByEmail(otherPage, newEmail("other"));
  const names = [await handle(page), await handle(otherPage)] as const;
  await page.getByRole("button", { name: /Delete account/ }).click();
  await page.waitForFunction(() => localStorage.getItem("ta-logbook-account")); // the page knows who is signed in (lib/account.ts)
  return { owner, other, otherPage, names };
}
const ask = (page: Page) => page.getByRole("dialog", { name: "Delete your account?" }).getByRole("button", { name: "Delete my account" }).click();
/** The state of each write still on the phone. */
const onPhone = (page: Page) =>
  page.evaluate(() => new Promise<string[]>((done, fail) => {
    const open = indexedDB.open("trailaroo");
    open.onerror = () => fail(open.error);
    open.onsuccess = () => {
      const all = open.result.transaction("outbox").objectStore("outbox").getAll();
      all.onsuccess = () => {
        open.result.close();
        done(all.result.map((e: { state: string }) => e.state));
      };
    };
  }));
/** Counts the requests to delete an account. */
const deletes = (page: Page) => {
  const made = { n: 0 };
  page.on("request", (r) => { if (r.method() === "DELETE" && r.url().endsWith("/v1/me")) made.n++; });
  return made;
};

test("deleting an account just as someone else signs in deletes neither, says so, and is never done later", async ({ page, context, browser }) => {
  const { owner, other, otherPage, names } = await two(page, browser);
  await context.addCookies(await other.cookies());
  const answered = page.waitForResponse((r) => r.request().method() === "DELETE" && r.url().endsWith("/v1/me"));
  await ask(page);
  expect((await answered).status()).toBe(409);
  const sheet = page.getByRole("dialog", { name: "Your account wasn't deleted" });
  await expect(sheet.getByRole("alert")).toHaveText(REFUSED);
  await expect(sheet.getByRole("button", { name: "Delete my account" })).toHaveCount(0);
  await expect(sheet.locator(".sheet-foot").getByRole("button", { name: "Close" })).toBeFocused();
  expect(await serious(page)).toEqual([]);
  const theirs = page.waitForRequest((r) => r.url().endsWith("/v1/me/contributions")); // not the first person's, still on the page
  await sheet.locator(".sheet-foot").getByRole("button", { name: "Close" }).click();
  await theirs;
  await expect(page.getByText(`@${names[1]}`)).toBeVisible(); // whoever is signed in now
  await expect(page.locator("#you-h")).toBeFocused();
  expect(await handle(otherPage)).toBe(names[1]);

  const later = deletes(page);
  await context.clearCookies(); // not Sign out: that would end the other person's session, which this browser shares
  await signInByEmail(page, owner);
  await expect(page.getByText(`@${names[0]}`)).toBeVisible();
  await expect.poll(() => onPhone(page)).toEqual([]);
  await expect(page.locator("#contrib-h ~ .card, #contrib-h ~ .rows")).toBeVisible();
  await expect(notice(page)).toHaveCount(0); // the sheet has told them
  expect(later.n).toBe(0);
  expect(await handle(page)).toBe(names[0]);
  await other.close();
});

test.describe("with the request held back", () => {
  test.use({ serviceWorkers: "block" }); // one that takes over just then lets the request past the test's block
  test("a sheet still waiting for an answer says so when someone else signs in in another tab", async ({ page, context, browser }) => {
    const { other } = await two(page, browser);
    await context.route("**/v1/me", (route) => (route.request().method() === "DELETE" ? route.abort() : route.continue()));
    await ask(page);
    await expect(page.getByText("No answer yet.")).toBeVisible({ timeout: 15_000 });
    await context.addCookies(await other.cookies());
    const tab = await context.newPage();
    await tab.goto("/you?signed-in=1");
    await expect(page.getByRole("dialog", { name: "Your account wasn't deleted" }).getByRole("alert")).toHaveText(REFUSED);
    await other.close();
  });

  test("a deletion cancelled after its sheet closed is told to its owner only, until they say OK", async ({ page, context, browser }) => {
    const { owner, other, names } = await two(page, browser);
    await context.route("**/v1/me", (route) => (route.request().method() === "DELETE" ? route.abort() : route.continue())); // weak signal
    await ask(page);
    await expect(page.getByText("No answer yet.")).toBeVisible({ timeout: 15_000 });
    await page.getByRole("dialog").getByRole("button", { name: "Keep my account" }).click();
    await context.unroute("**/v1/me");
    const later = deletes(page);

    await context.addCookies(await other.cookies());
    await page.goto("/you?signed-in=1"); // as an emailed link ends
    await expect(page.getByText(`@${names[1]}`)).toBeVisible();
    await expect.poll(() => onPhone(page)).toEqual(["failed"]);
    await expect(page.locator("#contrib-h ~ .card, #contrib-h ~ .rows")).toBeVisible();
    await expect(notice(page)).toHaveCount(0);
    await expect(page.getByText("waiting for the account")).toHaveCount(0);

    await context.clearCookies();
    await signInByEmail(page, owner);
    await expect(page.getByText(`@${names[0]}`)).toBeVisible();
    await expect(notice(page)).toContainText(/^Your account wasn't deleted\. You asked on \w{3} \d{1,2} \w+, but another account signed in on this phone before it went through, so the request was cancelled\. If you still want to, use Delete account on this page\./);
    expect(await serious(page)).toEqual([]);
    await notice(page).getByRole("button", { name: "OK" }).click();
    await expect(notice(page)).toHaveCount(0);
    await expect(page.locator("#you-h")).toBeFocused();
    await page.reload();
    await expect(page.getByText(`@${names[0]}`)).toBeVisible();
    await expect.poll(() => onPhone(page)).toEqual([]);
    await expect(page.locator("#contrib-h ~ .card, #contrib-h ~ .rows")).toBeVisible();
    await expect(notice(page)).toHaveCount(0);
    expect(later.n).toBe(0);
    await other.close();
  });
});
