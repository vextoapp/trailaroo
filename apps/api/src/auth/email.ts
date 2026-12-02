import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { APP_NAME } from "@trailaroo/core";
import type { Env } from "../env";

export type SignInEmail = { to: string; url?: string; code?: string };
export type SendEmail = (email: SignInEmail) => Promise<void>;

/** The sign-in email: the link and the 6-digit code together, because a link from Mail opens Safari, not the installed iPhone app. */
export function signInText({ url, code }: SignInEmail): { subject: string; text: string; html: string } {
  const subject = code ? `${code} is your ${APP_NAME} sign-in code` : `Sign in to ${APP_NAME}`;
  const lines = [
    code && `Your sign-in code is ${code}. Type it into ${APP_NAME} within 10 minutes.`,
    url && `Or open this link on this device to sign in:\n${url}`,
    `If you didn't ask to sign in, ignore this email. Nobody can sign in without the code or the link.`,
  ].filter(Boolean);
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
  const html = [
    code && `<p>Your sign-in code is</p><p style="font-size:28px;font-weight:700;letter-spacing:6px">${esc(code)}</p><p>Type it into ${APP_NAME} within 10 minutes.</p>`,
    url && `<p>Or <a href="${esc(url)}">sign in with this link</a> on this device.</p>`,
    `<p style="color:#666">If you didn't ask to sign in, ignore this email. Nobody can sign in without the code or the link.</p>`,
  ]
    .filter(Boolean)
    .join("\n");
  return { subject, text: lines.join("\n\n"), html };
}

/** Sends through Resend in production; in dev and tests writes each email to EMAIL_OUTBOX_DIR instead. */
export function emailSender(env: Env): SendEmail {
  if (!env.RESEND_API_KEY) {
    return async (email) => {
      mkdirSync(env.EMAIL_OUTBOX_DIR, { recursive: true });
      writeFileSync(join(env.EMAIL_OUTBOX_DIR, `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.json`), JSON.stringify(email));
    };
  }
  const key = env.RESEND_API_KEY;
  return async (email) => {
    const { subject, text, html } = signInText(email);
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: env.EMAIL_FROM, to: [email.to], subject, text, html }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Resend answered ${res.status}`);
  };
}
