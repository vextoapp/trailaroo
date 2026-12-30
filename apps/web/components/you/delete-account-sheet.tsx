"use client";
import { ct } from "@trailaroo/core/community-i18n";
import { useState } from "react";
import { Sheet } from "@/components/explore/sheet";
import type { Key } from "@/lib/mod-text";
import { sendAndWait } from "@/lib/send";

/** Confirms deleting the account (docs/mockups/profile.html "Delete your account?"). */
export default function DeleteAccountSheet({ account, onClose, onDeleted }: { /** The account on the page: someone else may have signed in in another tab since. */ account: string; onClose: () => void; onDeleted: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Key>();

  const remove = async () => {
    // Offline, nothing is queued: deleting an account shouldn't happen later by surprise.
    if (!navigator.onLine) return setError("delete.offline");
    setBusy(true);
    const res = await sendAndWait({ method: "DELETE", path: "/v1/me", body: { confirm: "delete" }, owner: account });
    setBusy(false);
    if (res === "queued") return setError("delete.queued");
    if (res.ok) return onDeleted(); // the outbox has the phone's downloads cleared, however late the answer
    setError("delete.failed");
  };

  return (
    <Sheet
      open
      onClose={onClose}
      title={ct("delete.title")}
      foot={
        <>
          <button type="button" className="btn" onClick={onClose}>{ct("delete.keep")}</button>
          <button type="button" className="btn btn-danger" disabled={busy} onClick={remove}>{busy ? ct("delete.deleting") : ct("delete.confirm")}</button>
        </>
      }
    >
      <div style={{ display: "grid", gap: "var(--space-3)" }}>
        {error && <p className="status-line" data-state="removed" role="alert">{ct(error)}</p>}
        <p>{ct("delete.body")}</p>
        <p className="meta">{ct("delete.note")}</p>
      </div>
    </Sheet>
  );
}
