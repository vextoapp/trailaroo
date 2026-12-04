import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { APP_NAME } from "@trailaroo/core";
import { ct } from "@trailaroo/core/community-i18n";
import type { Env } from "../env";

export type SignInEmail = { to: string; url?: string; code?: string };
export type SendEmail = (email: SignInEmail) => Promise<void>;

/** The sign-in email: the link and the 6-digit code together, because a link from Mail opens Safari, not the installed iPhone app. */
export function signInText({ url, code }: SignInEmail): { subject: string; text: string; html: string } {
  const app = APP_NAME;
  const subject = code ? ct("email.subjectCode", { code, app }) : ct("email.subjectLink", { app });
  const text = [code && ct("email.code", { code, app }), url && `${ct("email.link")}\n${url}`, ct("email.ignore")].filter(Boolean).join("\n\n");
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
  const html = [
    code && `<p>${esc(ct("email.codeLead"))}</p><p style="font-size:28px;font-weight:700;letter-spacing:6px">${esc(code)}</p><p>${esc(ct("email.codeAfter", { app }))}</p>`,
    url && `<p><a href="${esc(url)}">${esc(ct("email.linkHtml"))}</a></p>`,
    `<p style="color:#666">${esc(ct("email.ignore"))}</p>`,
  ]
    .filter(Boolean)
    .join("\n");
  return { subject, text, html };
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
