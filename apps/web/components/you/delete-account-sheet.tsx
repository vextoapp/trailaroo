"use client";
import { ct } from "@trailaroo/core/community-i18n";
import { useEffect, useRef, useState } from "react";
import { Sheet } from "@/components/explore/sheet";
import type { Key } from "@/lib/mod-text";
import { cancelledDeletions, forgetCancelledDeletions, outbox } from "@/lib/outbox";
import { sendAndWait } from "@/lib/send";

/** Confirms deleting the account (docs/mockups/profile.html "Delete your account?"). */
export default function DeleteAccountSheet({ account, onClose, onDeleted, onCancelled }: { /** The account on the page: someone else may have signed in in another tab since. */ account: string; onClose: () => void; onDeleted: () => void; /** Closed after another account had signed in: the page is theirs now. */ onCancelled: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Key>();

  const [cancelled, setCancelled] = useState(false);
  const close = useRef<HTMLButtonElement>(null);

  // Another account signed in, in any tab and however long after asking: the request is over, and can't be made again here.
  useEffect(() => {
    const openedAt = Date.now();
    return outbox().subscribe(() => {
      outbox().entries().then(
        (entries) => cancelledDeletions(entries, account).some((e) => e.createdAt >= openedAt) && setCancelled(true),
        (e) => console.error("cancelled deletion:", e),
      );
    });
  }, [account]);
  useEffect(() => {
    if (cancelled) close.current?.focus(); // the button pressed is gone
  }, [cancelled]);

  const remove = async () => {
    // Offline, nothing is queued: deleting an account shouldn't happen later by surprise.
    if (!navigator.onLine) return setError("delete.offline");
    setBusy(true);
    const res = await sendAndWait({ method: "DELETE", path: "/v1/me", body: { confirm: "delete" }, owner: account });
    setBusy(false);
    if (res === "queued") return setError("delete.queued");
    if (res.ok) return onDeleted(); // the outbox has the phone's downloads cleared, however late the answer
    if (res.error === "wrong_account") return setCancelled(true);
    setError("delete.failed");
  };

  if (cancelled) {
    const done = () => {
      void forgetCancelledDeletions(account).catch((e) => console.error("cancelled deletion:", e)); // they've been told
      onCancelled();
    };
    return (
      <Sheet open onClose={done} title={ct("delete.cancelled.title")} foot={<button ref={close} type="button" className="btn btn-primary" onClick={(e) => e.currentTarget.closest("dialog")?.close()}>{ct("delete.cancelled.close")}</button>}>
        <p role="alert">{ct("delete.cancelled.body")}</p>
      </Sheet>
    );
  }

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
