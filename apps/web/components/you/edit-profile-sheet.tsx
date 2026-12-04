"use client";
import { apiProfileSchema, HANDLE } from "@trailaroo/core/api";
import { ct } from "@trailaroo/core/community-i18n";
import { type FormEvent, useEffect, useState } from "react";
import { Sheet } from "@/components/explore/sheet";
import type { Key } from "@/lib/mod-text";
import { sendAndWait } from "@/lib/send";

type Profile = { name: string; handle: string; bio: string };

/** Edit your name, handle and bio (docs/mockups/profile.html "Edit profile"). */
export default function EditProfileSheet({ name, handle, onClose, onSaved }: { name: string; handle: string; onClose: () => void; onSaved: (p: Profile) => void }) {
  const [form, setForm] = useState<Profile>({ name, handle, bio: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Key>();

  // The bio isn't part of the session: read it from the public profile once.
  useEffect(() => {
    void fetch(`/v1/users/${encodeURIComponent(handle)}`, { cache: "no-store" })
      .then(async (r) => (r.ok ? apiProfileSchema.parse(await r.json()) : undefined))
      .then((p) => p && setForm((f) => ({ ...f, bio: f.bio || (p.bio ?? "") })))
      .catch(() => {});
  }, [handle]);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    const next = { name: form.name.trim(), handle: form.handle.trim().toLowerCase(), bio: form.bio.trim() };
    if (!next.name || !HANDLE.test(next.handle)) return setError("profile.error.invalid");
    setBusy(true);
    const res = await sendAndWait({ method: "PATCH", path: "/v1/me", body: next });
    setBusy(false);
    if (res === "queued") return setError("edit.queued");
    if (!res.ok) return setError(res.error === "handle_taken" ? "profile.error.handle_taken" : res.error === "invalid_request" ? "profile.error.invalid" : "status.failed.generic");
    onSaved(next);
  };

  return (
    <Sheet
      open
      onClose={onClose}
      title={ct("profile.edit")}
      foot={
        <>
          <button type="button" className="btn" onClick={onClose}>{ct("mod.cancel")}</button>
          <button type="submit" form="profile-form" className="btn btn-primary" disabled={busy}>{busy ? ct("profile.saving") : ct("profile.save")}</button>
        </>
      }
    >
      <form id="profile-form" onSubmit={save} style={{ display: "grid", gap: "var(--space-4)" }} noValidate>
        {error && <p className="status-line" data-state="removed" role="alert">{ct(error)}</p>}
        <label className="field">
          <span>{ct("profile.name")}</span>
          <input type="text" name="name" autoComplete="name" required maxLength={60} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </label>
        <label className="field">
          <span>{ct("profile.handle")}</span>
          <input type="text" name="handle" autoComplete="username" spellCheck={false} autoCapitalize="none" required maxLength={20} value={form.handle} onChange={(e) => setForm({ ...form, handle: e.target.value })} aria-describedby="handle-hint" />
          <span id="handle-hint" className="hint meta">{ct("profile.handleHint", { handle: form.handle.trim().toLowerCase() || handle })}</span>
        </label>
        <label className="field">
          <span>
            {ct("profile.bio")} <span className="meta">{ct("write.optional")}</span>
          </span>
          <textarea name="bio" maxLength={300} value={form.bio} onChange={(e) => setForm({ ...form, bio: e.target.value })} />
        </label>
      </form>
    </Sheet>
  );
}
