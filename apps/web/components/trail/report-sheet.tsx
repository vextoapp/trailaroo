"use client";
import { ct } from "@trailaroo/core/community-i18n";
import { type FormEvent, useState } from "react";
import { Sheet } from "@/components/explore/sheet";
import { sendAndWait } from "@/lib/send";

export type ReportTarget = { type: "trail" | "review" | "photo" | "condition" | "description" | "user" | "list"; id: string };
type Key = Parameters<typeof ct>[0];
const TRAIL_REASONS = ["wrong_info", "closed", "hazard", "duplicate", "other"] as const;
const ITEM_REASONS = ["spam", "abuse", "privacy", "wrong_info", "other"] as const;

/** Report a problem with a trail page, or report a review, photo, report or description (docs/mockups/report.html). */
export default function ReportSheet({ target, onClose }: { target: ReportTarget; onClose: () => void }) {
  const reasons = target.type === "trail" ? TRAIL_REASONS : ITEM_REASONS;
  const [reason, setReason] = useState<string>(reasons[0]);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Key>();

  const send = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    const res = await sendAndWait({ method: "POST", path: "/v1/reports", body: { targetType: target.type, targetId: target.id, reason, note: note.trim() || undefined } });
    setBusy(false);
    if (res === "queued") return setDone("edit.queued");
    setDone(res.ok ? "report.sent" : res.error === "already_reported" ? "report.already" : "status.failed.generic");
  };

  return (
    <Sheet
      open
      onClose={onClose}
      title={ct("report.title")}
      foot={
        done ? (
          <button type="button" className="btn btn-primary" onClick={onClose}>{ct("save.done")}</button>
        ) : (
          <button type="submit" form="report-form" className="btn btn-primary" disabled={busy}>{ct("report.send")}</button>
        )
      }
    >
      {done ? (
        <p role="status">{ct(done)}</p>
      ) : (
        <form id="report-form" onSubmit={send} style={{ display: "grid", gap: "var(--space-4)" }}>
          <fieldset className="field">
            <legend>{ct(target.type === "trail" ? "report.whatTrail" : "report.whatItem")}</legend>
            <ul className="rows">
              {reasons.map((r) => (
                <li key={r}>
                  <label className="row">
                    <input type="radio" name="reason" checked={reason === r} onChange={() => setReason(r)} />
                    <span className="grow">{ct(`report.reason.${r}` as Key)}</span>
                  </label>
                </li>
              ))}
            </ul>
          </fieldset>
          <label className="field">
            <span>{ct("report.note")} <span className="meta">{ct("write.optional")}</span></span>
            <textarea name="note" maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          <p className="hint meta">{ct("report.hint")}</p>
        </form>
      )}
    </Sheet>
  );
}
