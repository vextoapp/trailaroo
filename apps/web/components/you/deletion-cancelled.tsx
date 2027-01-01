"use client";
import { ct } from "@trailaroo/core/community-i18n";
import { useEffect, useState } from "react";
import { Icon } from "@/components/icon";
import { cancelledDeletions, forgetCancelledDeletions, outbox } from "@/lib/outbox";
import { dayText } from "@/lib/recorder/format";
import { logbookAccount } from "@/lib/recorder/hike";
import { onSessionChange } from "@/lib/signed-in";

/** Tells `account`, and nobody else, that deleting it was cancelled after its sheet had closed (docs/mockups/profile.html). */
export function DeletionCancelled({ account }: { account: string }) {
  const [askedAt, setAskedAt] = useState<number>();

  useEffect(() => {
    let live = true;
    let latest = 0;
    const look = async () => {
      const mine = ++latest;
      // The page can still be this account's when someone else has signed in in another tab.
      const theirs = (await logbookAccount()) === account;
      const at = theirs ? cancelledDeletions(await outbox().entries(), account).at(-1)?.createdAt : undefined;
      if (live && mine === latest) setAskedAt(at);
    };
    const update = () => void look().catch((e) => console.error("cancelled deletion:", e));
    update();
    const changed = () => {
      setAskedAt(undefined);
      update();
    };
    const offs = [outbox().subscribe(update), onSessionChange(changed)];
    return () => {
      live = false;
      for (const off of offs) off();
    };
  }, [account]);

  if (askedAt === undefined) return null;
  const ok = async () => {
    await forgetCancelledDeletions(account);
    document.getElementById("you-h")?.focus(); // the button goes
    setAskedAt(undefined);
  };
  return (
    <div className="notice" data-severity="warning" role="status" style={{ marginBottom: "var(--space-4)" }}>
      <Icon id="i-alert" />
      <div><strong>{ct("delete.cancelled.laterTitle")}</strong> {ct("delete.cancelled.later", { day: dayText(askedAt) })}</div>
      <div className="actions"><button type="button" className="btn" onClick={() => void ok().catch((e) => console.error("cancelled deletion:", e))}>{ct("delete.cancelled.ok")}</button></div>
    </div>
  );
}
