"use client";
import { ct } from "@trailaroo/core/community-i18n";
import { useCallback, useEffect, useRef, useState } from "react";
import { Sheet } from "@/components/explore/sheet";
import { type OutboxEntry, outbox } from "@/lib/outbox";
import { dayText } from "@/lib/recorder/format";
import { logbookAccount } from "@/lib/recorder/hike";
import { isSignedIn, onSessionChange, sessionEpoch, sessionShared } from "@/lib/signed-in";
import { waitingWrites, writeKind } from "@/lib/waiting-writes";

/** The page's own heading takes the focus when this section goes, so keyboard users aren't dropped. */
const focusPage = () => document.getElementById("you-h")?.focus();

type Shown = ReturnType<typeof waitingWrites> & { me: string | undefined };

/** "Not sent yet" on You (docs/mockups/profile.html): nothing at all unless a write needs explaining or a decision. */
export function WaitingWrites() {
  const [shown, setShown] = useState<Shown>();
  const [discarding, setDiscarding] = useState<OutboxEntry>();
  const heading = useRef<HTMLHeadingElement>(null);
  const section = useCallback((el: HTMLElement | null) => () => {
    if (el?.contains(document.activeElement)) focusPage();
  }, []);

  useEffect(() => {
    let live = true;
    let latest = 0;
    const refresh = async () => {
      const mine = ++latest;
      const me = await logbookAccount();
      const entries = await outbox().entries();
      if (!live || mine !== latest) return;
      const followed = sessionShared();
      // Signed in, but the API hasn't said as whom yet: nothing can be said about whose these are.
      setShown(me === undefined && followed && isSignedIn() ? undefined : { me, ...waitingWrites(entries, me, followed ? sessionEpoch() : undefined) });
    };
    const update = () => void refresh().catch((e) => console.error("waiting writes:", e));
    update();
    const changed = () => {
      // Someone else may be here now: nothing to send or discard until it's known who.
      setDiscarding(undefined);
      setShown(undefined);
      update();
    };
    // Another tab's sends and claims aren't announced here, so the list is read again when this tab is looked at.
    window.addEventListener("focus", update);
    const offs = [outbox().subscribe(update), onSessionChange(changed), () => window.removeEventListener("focus", update)];
    return () => {
      live = false;
      for (const off of offs) off();
    };
  }, []);

  if (!shown || shown.others + shown.unclaimed.length + shown.expired.length === 0) return null;
  const { me, others, unclaimed, expired } = shown;
  const asked = [...unclaimed, ...expired].find((e) => e.key === discarding?.key); // gone if it was sent or claimed meanwhile

  const row = (e: OutboxEntry, note: string, action: "status.sendAsMe" | "status.sendAgain", send: () => Promise<unknown>) => {
    const kind = writeKind(e);
    const what = ct(`waiting.kind.${kind}`);
    const day = dayText(e.createdAt);
    // The row goes once it's dealt with: the heading takes the focus, so keyboard users aren't dropped.
    const act = (task: () => Promise<unknown>) => () => {
      heading.current?.focus();
      void task().catch((err) => console.error("waiting writes:", err));
    };
    return (
      <li key={e.key} className="row wait-row">
        <span className="grow">
          <strong>{what}</strong>
          <span className="meta">{kind === "deleteAccount" ? ct("waiting.deleteNote", { day }) : note}</span>
        </span>
        <span className="actions">
          {/* An old request to delete an account is never sent from here: it's asked for again, with its confirmation. */}
          {kind !== "deleteAccount" && <button type="button" className="btn" aria-label={ct("waiting.actionFor", { action: ct(action), what, day })} onClick={act(send)}>{ct(action)}</button>}
          <button type="button" className="btn btn-quiet" aria-label={ct("waiting.actionFor", { action: ct("status.discard"), what, day })} onClick={() => setDiscarding(e)}>{ct("status.discard")}</button>
        </span>
      </li>
    );
  };

  const keep = () => setDiscarding(undefined);
  const discard = (e: OutboxEntry) => {
    keep(); // closing gives the focus back to the row's button, so the heading takes it once the write is gone
    void outbox().discard(e.key, e).then(() => (heading.current ? heading.current.focus() : focusPage())).catch((err) => console.error("waiting writes:", err));
  };

  return (
    <section ref={section} aria-labelledby="wait-h">
      <h2 id="wait-h" ref={heading} tabIndex={-1}>{ct("waiting.title")}</h2>
      {me !== undefined && unclaimed.length + expired.length > 0 && (
        <ul className="rows">
          {unclaimed.map((e) => row(e, ct("waiting.whose", { day: dayText(e.createdAt) }), "status.sendAsMe", () => outbox().claim(e.key, me)))}
          {expired.map((e) => row(e, ct("status.expired"), "status.sendAgain", () => outbox().retry(e.key)))}
        </ul>
      )}
      {others > 0 && <p className="meta log-note">{others === 1 ? ct("waiting.othersOne") : ct("waiting.others", { count: others })}</p>}
      <Sheet
        open={asked !== undefined}
        onClose={keep}
        title={ct("waiting.discardTitle")}
        foot={
          <>
            <button type="button" className="btn" onClick={keep}>{ct("waiting.discardKeep")}</button>
            <button type="button" className="btn btn-danger" onClick={() => discarding && discard(discarding)}>{ct("status.discard")}</button>
          </>
        }
      >
        {asked && <p>{ct("waiting.discardBody", { what: ct(`waiting.kind.${writeKind(asked)}`), day: dayText(asked.createdAt) })}</p>}
      </Sheet>
    </section>
  );
}
