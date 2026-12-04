"use client";
import type { ApiContribution } from "@trailaroo/core/api";
import { ct } from "@trailaroo/core/community-i18n";
import { type FormEvent, useState } from "react";
import { Sheet } from "@/components/explore/sheet";
import type { Key } from "@/lib/mod-text";
import { sendAndWait } from "@/lib/send";

/** Appeal a removal, once per item; a different moderator decides where there is one. */
export default function AppealSheet({ target, onClose }: { target: ApiContribution; onClose: () => void }) {
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Key>();

  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (!message.trim()) return;
    setBusy(true);
    const res = await sendAndWait({ method: "POST", path: "/v1/appeals", body: { targetType: target.targetType, targetId: target.targetId, message: message.trim() } });
    setBusy(false);
    if (res === "queued") return setDone("edit.queued");
    setDone(res.ok ? "appeal.sent" : res.error === "already_appealed" ? "appeal.already" : "status.failed.generic");
  };

  return (
    <Sheet
      open
      onClose={onClose}
      title={ct("appeal.title")}
      foot={
        done ? (
          <button type="button" className="btn btn-primary" onClick={onClose}>{ct("save.done")}</button>
        ) : (
          <button type="submit" form="appeal-form" className="btn btn-primary" disabled={busy || !message.trim()}>{ct("appeal.send")}</button>
        )
      }
    >
      {done ? (
        <p role="status">{ct(done)}</p>
      ) : (
        <form id="appeal-form" onSubmit={send} style={{ display: "grid", gap: "var(--space-4)" }}>
          <label className="field">
            <span>{ct("appeal.message")}</span>
            <textarea name="message" autoComplete="off" required maxLength={1000} value={message} onChange={(e) => setMessage(e.target.value)} />
          </label>
          <p className="hint meta">{ct("appeal.hint")}</p>
        </form>
      )}
    </Sheet>
  );
}
