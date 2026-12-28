"use client";
import { ct } from "@trailaroo/core/community-i18n";
import { type FormEvent, useEffect, useState } from "react";
import { Sheet } from "@/components/explore/sheet";
import { Icon } from "@/components/icon";
import { authClient } from "@/lib/auth-client";
import { markSignedIn, nameAccount, sessionEpoch } from "@/lib/signed-in";

export type SignInReason = "default" | "review" | "save" | "report";
type Props = { open: boolean; onClose: () => void; reason?: SignInReason; onSignedIn?: () => void };
type Step = "choose" | "code" | "passkey-offer";
type ErrorKey = "auth.error.code" | "auth.error.email" | "auth.error.tooMany" | "auth.error.passkey" | "auth.error.offline" | "auth.error.generic";

const PASSKEY_OFFERED = "ta-passkey-offered";
const canPasskey = () => typeof window !== "undefined" && "PublicKeyCredential" in window;

function sheetTitle(step: Step, reason: SignInReason): string {
  if (step === "code") return ct("auth.checkEmail");
  if (step === "passkey-offer") return ct("auth.passkeyOffer.title");
  return ct(`auth.title.${reason}`);
}

/** Sign in or create an account: passkey, Google, or an emailed code and link (docs/mockups/sign-in.html). */
export default function SignInSheet({ open, onClose, reason = "default", onSignedIn }: Props) {
  const [step, setStep] = useState<Step>("choose");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorKey>();
  const [google, setGoogle] = useState(false);

  useEffect(() => {
    if (!open) return;
    fetch("/v1/auth/providers")
      .then((r) => (r.ok ? r.json() : { google: false }))
      .then((p: { google?: boolean }) => setGoogle(Boolean(p.google)))
      .catch(() => setGoogle(false));
  }, [open]);

  const close = () => {
    // Closing the passkey offer still counts as signed in: the session already exists.
    if (step === "passkey-offer") onSignedIn?.();
    setStep("choose");
    setCode("");
    setError(undefined);
    onClose();
  };
  /** Signed in already (markSignedIn was called). */
  const finish = () => {
    onSignedIn?.();
    close();
  };
  const run = async (task: () => Promise<void>) => {
    if (!navigator.onLine) return setError("auth.error.offline");
    setBusy(true);
    setError(undefined);
    try {
      await task();
    } finally {
      setBusy(false);
    }
  };

  const sendCode = (e?: FormEvent) => {
    e?.preventDefault();
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) return setError("auth.error.email");
    return run(async () => {
      const res = await fetch("/v1/auth/email", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: email.trim() }) });
      if (res.status === 429) return setError("auth.error.tooMany");
      if (!res.ok) return setError("auth.error.generic");
      setCode("");
      setStep("code");
    });
  };

  const verify = (e: FormEvent) => {
    e.preventDefault();
    if (!/^\d{6}$/.test(code.trim())) return setError("auth.error.code");
    return run(async () => {
      const { data, error: failed } = await authClient.signIn.emailOtp({ email: email.trim(), otp: code.trim() });
      if (failed) return setError("auth.error.code");
      markSignedIn(true, data?.user.id);
      let offered = false;
      try {
        offered = localStorage.getItem(PASSKEY_OFFERED) === "1";
        localStorage.setItem(PASSKEY_OFFERED, "1");
      } catch {
        // storage blocked: offer every time, which is harmless
      }
      if (canPasskey() && !offered) setStep("passkey-offer");
      else finish();
    });
  };

  const withPasskey = () =>
    run(async () => {
      const res = await authClient.signIn.passkey();
      if (res?.error) return setError("auth.error.passkey");
      markSignedIn(true);
      // Its answer doesn't name the account, so ask: what's written next, maybe with no signal, then has an owner.
      const asOf = sessionEpoch();
      const me = await fetch("/v1/me", { cache: "no-store" }).then((r) => (r.ok ? (r.json() as Promise<{ id?: string }>) : undefined)).catch(() => undefined);
      if (me?.id) nameAccount(asOf, me.id);
      finish();
    });

  const addPasskey = () =>
    run(async () => {
      const res = await authClient.passkey.addPasskey();
      if (res?.error) return setError("auth.error.passkey");
      finish();
    });

  const alert = error && (
    <p className="status-line" data-state="removed" role="alert">
      <Icon id="i-alert" small />
      {ct(error)}
    </p>
  );

  return (
    <Sheet open={open} onClose={close} title={sheetTitle(step, reason)}>
      {step === "choose" && (
        <>
          <p>{ct("auth.intro")}</p>
          <div style={{ display: "grid", gap: "var(--space-2)" }}>
            {canPasskey() && (
              <button type="button" className="btn btn-primary btn-block" disabled={busy} onClick={withPasskey}>
                <Icon id="i-key" small />
                {ct("auth.passkey")}
              </button>
            )}
            {google && (
              <button type="button" className="btn btn-block" disabled={busy} onClick={() => run(async () => void (await authClient.signIn.social({ provider: "google", callbackURL: "/you?signed-in=1" })))}>
                <Icon id="i-you" small />
                {ct("auth.google")}
              </button>
            )}
          </div>
          <p className="divider-or">{ct("auth.or")}</p>
          <form onSubmit={sendCode} noValidate style={{ display: "grid", gap: "var(--space-2)" }}>
            <label className="field">
              <span>{ct("auth.email")}</span>
              <input type="email" name="email" autoComplete="email webauthn" inputMode="email" spellCheck={false} placeholder={ct("auth.emailPlaceholder")} value={email} onChange={(e) => setEmail(e.target.value)} />
            </label>
            {alert}
            <button type="submit" className="btn btn-block" disabled={busy}>
              <Icon id="i-mail" small />
              {busy ? ct("auth.sending") : ct("auth.sendCode")}
            </button>
          </form>
          <p className="meta">{ct("auth.newHere")}</p>
        </>
      )}
      {step === "code" && (
        <form onSubmit={verify} style={{ display: "grid", gap: "var(--space-4)" }}>
          <p>{ct("auth.sentTo", { email: email.trim() })}</p>
          <label className="field">
            <span>{ct("auth.code")}</span>
            <input className="code-input" type="text" name="code" inputMode="numeric" autoComplete="one-time-code" spellCheck={false} pattern="[0-9]*" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} aria-describedby="code-hint" />
          </label>
          <p id="code-hint" className="meta">{ct("auth.codeHint")}</p>
          {alert}
          <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
            {busy ? ct("auth.signingIn") : ct("auth.signIn")}
          </button>
          <div className="actions">
            <button type="button" className="btn btn-quiet" disabled={busy} onClick={() => sendCode()}>{ct("auth.newCode")}</button>
            <button type="button" className="btn btn-quiet" onClick={() => setStep("choose")}>{ct("auth.otherEmail")}</button>
          </div>
        </form>
      )}
      {step === "passkey-offer" && (
        <>
          <p>{ct("auth.passkeyOffer.body")}</p>
          {alert}
          <div className="actions">
            <button type="button" className="btn" onClick={finish}>{ct("auth.passkeyOffer.later")}</button>
            <button type="button" className="btn btn-primary" disabled={busy} onClick={addPasskey}>{ct("auth.passkeyOffer.add")}</button>
          </div>
        </>
      )}
    </Sheet>
  );
}
