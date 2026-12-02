import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { latestEmail, newEmail, signInByEmail } from "./auth";

const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

test("signing in by emailed code creates an account and shows it on You", async ({ page }) => {
  const email = newEmail("code");
  await signInByEmail(page, email);
  await expect(page.getByText(/^@code\d*/)).toBeVisible();
  await expect(page.getByText("New member")).toBeVisible();
  expect((await page.context().cookies()).some((c) => c.name === "ta_signed_in" && c.value === "1")).toBe(true);
  expect((await new AxeBuilder({ page }).withTags(WCAG).analyze()).violations).toEqual([]);

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
  // The browser applies the cleared cookies just after the response; poll rather than read once.
  await expect.poll(async () => (await page.context().cookies()).map((c) => c.name)).toEqual([]);
});

test("the sign-in sheet passes axe and explains a wrong code", async ({ page }) => {
  await page.goto("/you");
  await page.getByRole("button", { name: "Sign in" }).click();
  const sheet = page.getByRole("dialog");
  expect((await new AxeBuilder({ page }).include("dialog").withTags(WCAG).analyze()).violations).toEqual([]);
  await sheet.getByLabel("Email").fill(newEmail("wrong"));
  await sheet.getByRole("button", { name: "Email me a sign-in code" }).click();
  await sheet.getByLabel("Sign-in code").fill("000000");
  await sheet.getByRole("button", { name: "Sign in" }).click();
  await expect(sheet.getByRole("alert")).toContainText("That code didn't work");
  expect((await new AxeBuilder({ page }).include("dialog").withTags(WCAG).analyze()).violations).toEqual([]);
});

test("the magic link in the same email signs in on this device", async ({ page }) => {
  const email = newEmail("link");
  await page.goto("/you");
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("dialog").getByLabel("Email").fill(email);
  await page.getByRole("dialog").getByRole("button", { name: "Email me a sign-in code" }).click();
  const { url } = await latestEmail(email);
  expect(url).toContain("/api/auth/magic-link/verify?token=");
  await page.goto(url ?? "");
  await expect(page).toHaveURL(/\/you$/);
  await expect(page.getByRole("status")).toContainText("You're signed in.");
  await expect(page.getByText(/^@link\d*/)).toBeVisible();
});

test("a passkey added after email sign-in signs in again on its own", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "virtual authenticators need Chrome DevTools");
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  const email = newEmail("passkey");
  await signInByEmail(page, email, { keepOffer: true });
  const sheet = page.getByRole("dialog");
  await sheet.getByRole("button", { name: "Add a passkey" }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByText(/^@passkey\d*/)).toBeVisible();

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeHidden();
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(sheet).toBeVisible();
  await sheet.getByRole("button", { name: "Use a passkey" }).click();
  await expect(page.getByText(/^@passkey\d*/)).toBeVisible();
});

test("You is in the header and works signed out", async ({ page }) => {
  await page.goto("/explore");
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "You" }).click();
  await expect(page).toHaveURL(/\/you$/);
  await expect(page.getByText("Browsing never needs an account")).toBeVisible();
});
