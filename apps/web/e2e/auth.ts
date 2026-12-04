// Sign-in helpers for e2e: the e2e API writes each sign-in email to a JSON file instead of sending it.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { OUTBOX_DIR } from "../playwright.config";

type OutboxEmail = { to: string; code?: string; url?: string };

/** A fresh address per test, so tests never share an account or an email. */
export const newEmail = (tag: string) => `${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@example.com`;

/** The newest sign-in email sent to `to`, waiting up to 10 s for it. */
export async function latestEmail(to: string): Promise<OutboxEmail> {
  let found: OutboxEmail | undefined;
  await expect
    .poll(
      () => {
        let files: string[] = [];
        try {
          files = readdirSync(OUTBOX_DIR).sort();
        } catch {
          return false;
        }
        for (const f of files.reverse()) {
          const e = JSON.parse(readFileSync(join(OUTBOX_DIR, f), "utf8")) as OutboxEmail;
          if (e.to === to) {
            found = e;
            return true;
          }
        }
        return false;
      },
      { timeout: 10_000 },
    )
    .toBe(true);
  if (!found) throw new Error(`no email for ${to}`);
  return found;
}

/** Completes the sign-in sheet that's already open, by emailed code; skips the passkey offer. */
export async function signInInSheet(page: Page, email: string) {
  const sheet = page.getByRole("dialog");
  await sheet.getByLabel("Email").fill(email);
  await sheet.getByRole("button", { name: "Email me a sign-in code" }).click();
  await expect(sheet.getByRole("heading", { name: "Check your email" })).toBeVisible();
  const { code } = await latestEmail(email);
  await sheet.getByLabel("Sign-in code").fill(code ?? "");
  await sheet.getByRole("button", { name: "Sign in" }).click();
  // The code step ends in the passkey offer (first email sign-in in this browser) or the sheet closing.
  await expect(sheet.getByRole("heading", { name: "Check your email" })).toBeHidden();
  const offer = page.getByRole("heading", { name: "Sign in faster next time" });
  if (await offer.isVisible()) await page.getByRole("button", { name: "Not now" }).click();
}

/** Signs in on /you with an emailed code; skips the passkey offer unless `keepOffer`. */
export async function signInByEmail(page: Page, email: string, { keepOffer = false } = {}) {
  await page.goto("/you");
  await page.getByRole("button", { name: "Sign in" }).click();
  const sheet = page.getByRole("dialog");
  await sheet.getByLabel("Email").fill(email);
  await sheet.getByRole("button", { name: "Email me a sign-in code" }).click();
  await expect(sheet.getByRole("heading", { name: "Check your email" })).toBeVisible();
  const { code } = await latestEmail(email);
  await sheet.getByLabel("Sign-in code").fill(code ?? "");
  await sheet.getByRole("button", { name: "Sign in" }).click();
  const offer = sheet.getByRole("heading", { name: "Sign in faster next time" });
  if (!keepOffer) {
    await expect(offer.or(page.getByText(/^@/).first())).toBeVisible();
    if (await offer.isVisible()) await sheet.getByRole("button", { name: "Not now" }).click();
  }
}
