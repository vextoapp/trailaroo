"use client";
import { ct } from "@trailaroo/core/community-i18n";
import { type FormEvent, useState } from "react";
import { Sheet } from "@/components/explore/sheet";
import { sendAndWait } from "@/lib/send";

const FIELDS = ["description", "difficulty", "name", "closure", "facilities"] as const;
type Field = (typeof FIELDS)[number];
type Key = Parameters<typeof ct>[0];

/** Suggest an edit (docs/mockups/report.html #suggest-edit): description edits from Trusted members go live at once. */
export default function SuggestEditSheet({ slug, description, osmEditUrl, onClose }: { slug: string; description: string; osmEditUrl: string; onClose: () => void }) {
  const [field, setField] = useState<Field>("description");
  const [value, setValue] = useState(description);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Key>();
  const [done, setDone] = useState<Key>();

  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (!value.trim()) return setError("edit.needText");
    setBusy(true);
    setError(undefined);
    const res = await sendAndWait({ method: "POST", path: `/v1/trails/${slug}/suggestions`, body: { field, value: value.trim(), reason: reason.trim() || undefined } });
    setBusy(false);
    if (res === "queued") return setDone("edit.queued");
    if (!res.ok) return setError(res.error === "too_many_requests" ? "status.failed.too_many_requests" : "status.failed.generic");
    setDone((res.body as { state?: string } | null)?.state === "live" ? "edit.live" : "edit.pending");
  };

  return (
    <Sheet
      open
      onClose={onClose}
      title={ct("edit.title")}
      foot={
        done ? (
          <button type="button" className="btn btn-primary" onClick={onClose}>{ct("save.done")}</button>
        ) : (
          <button type="submit" form="suggest-form" className="btn btn-primary" disabled={busy}>{busy ? ct("edit.sending") : ct("edit.send")}</button>
        )
      }
    >
      {done ? (
        <p role="status">{ct(done)}</p>
      ) : (
        <form id="suggest-form" onSubmit={send} noValidate style={{ display: "grid", gap: "var(--space-4)" }}>
          <fieldset className="field">
            <legend>{ct("edit.what")}</legend>
            <div className="chips wrap">
              {FIELDS.map((f) => (
                <button
                  key={f}
                  type="button"
                  className="chip"
                  aria-pressed={field === f}
                  onClick={() => {
                    setField(f);
                    setValue(f === "description" ? description : "");
                  }}
                >
                  {ct(`edit.field.${f}` as Key)}
                </button>
              ))}
            </div>
          </fieldset>
          <label className="field">
            <span>{ct(`edit.value.${field}` as Key)}</span>
            <textarea name="value" rows={field === "description" ? 6 : 3} maxLength={5000} value={value} onChange={(e) => setValue(e.target.value)} />
          </label>
          <label className="field">
            <span>{ct("edit.reason")}</span>
            <input type="text" name="reason" maxLength={500} autoComplete="off" value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
          <p className="hint meta">
            {ct("edit.hint")} <a href={osmEditUrl}>{ct("edit.osm")}</a>
          </p>
          {error && (
            <p className="status-line" data-state="removed" role="alert">
              {ct(error)}
            </p>
          )}
        </form>
      )}
    </Sheet>
  );
}
