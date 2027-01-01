import { expect, type Page, test } from "@playwright/test";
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

test("deleting an account just as someone else signs in deletes neither", async ({ page, context, browser }) => {
  const owner = newEmail("owner");
  await signInByEmail(page, owner);
  const other = await browser.newContext();
  const otherPage = await other.newPage();
  await signInByEmail(otherPage, newEmail("other"));
  const names = [await handle(page), await handle(otherPage)];

  await page.getByRole("button", { name: /Delete account/ }).click();
  await page.waitForFunction(() => localStorage.getItem("ta-logbook-account")); // the page knows who is signed in (lib/account.ts)
  await context.addCookies(await other.cookies());
  const answered = page.waitForResponse((r) => r.request().method() === "DELETE" && r.url().endsWith("/v1/me"));
  await page.getByRole("dialog", { name: "Delete your account?" }).getByRole("button", { name: "Delete my account" }).click();
  expect((await answered).status()).toBe(409);
  await expect(page.getByText("Your account is deleted")).toHaveCount(0);

  expect(await handle(otherPage)).toBe(names[1]);
  // A new browser, where the request isn't waiting: in this one it goes once its owner is back, as the sheet says.
  const fresh = await browser.newContext();
  const freshPage = await fresh.newPage();
  await signInByEmail(freshPage, owner);
  expect(await handle(freshPage)).toBe(names[0]);
  await fresh.close();
  await other.close();
});
