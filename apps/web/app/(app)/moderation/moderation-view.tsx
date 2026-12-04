"use client";
import { type ApiModItem, type ApiModLog, type ApiModQueue, apiModLogSchema, apiModQueueSchema, MOD_PAGE, MOD_TABS, type ModTab, REMOVE_REASONS } from "@trailaroo/core/api";
import { ct } from "@trailaroo/core/community-i18n";
import Link from "next/link";
import { type FormEvent, type KeyboardEvent, useCallback, useEffect, useRef, useState } from "react";
import { Sheet } from "@/components/explore/sheet";
import { Icon } from "@/components/icon";
import { formatAt, formatDate, isSuggestion, itemTitle, type Key, removeReason, say } from "@/lib/mod-text";
import { sendAndWait } from "@/lib/send";

type Load = { kind: "loading" } | { kind: "error" } | { kind: "forbidden" } | { kind: "ready"; queue: ApiModQueue; log: ApiModLog };
type Decision = "approve" | "remove" | "restore" | "confirm" | "clear" | "accept" | "reject";

/** Steward and staff moderation (docs/mockups/moderation.html): the queue in tabs, decisions, and the log. */
export function ModerationView() {
  // Unknown until the URL is read on the client, so the queue is fetched once, for the right tab.
  const [asked, setTab] = useState<ModTab>();
  const tab = asked ?? "held";
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [removing, setRemoving] = useState<ApiModItem>();
  const [note, setNote] = useState<Key>();
  const [busy, setBusy] = useState(false);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const panel = useRef<HTMLDivElement>(null);

  const refresh = useCallback(async (which: ModTab) => {
    try {
      const [q, l] = await Promise.all([fetch(`/v1/moderation/queue?tab=${which}`, { cache: "no-store" }), fetch("/v1/moderation/log", { cache: "no-store" })]);
      if (q.status === 401 || q.status === 403) return setLoad({ kind: "forbidden" });
      if (!q.ok || !l.ok) return setLoad({ kind: "error" });
      setLoad({ kind: "ready", queue: apiModQueueSchema.parse(await q.json()), log: apiModLogSchema.parse(await l.json()) });
    } catch {
      setLoad({ kind: "error" });
    }
  }, []);
  // The tab lives in the URL, so a moderator can link to "Appeals" or reload without losing their place.
  useEffect(() => {
    const fromUrl = new URLSearchParams(location.search).get("tab") ?? "";
    setTab((MOD_TABS as readonly string[]).includes(fromUrl) ? (fromUrl as ModTab) : "held");
  }, []);
  useEffect(() => {
    if (!asked) return;
    history.replaceState(null, "", tab === "held" ? "/moderation" : `/moderation?tab=${tab}`);
    void refresh(tab);
  }, [refresh, asked, tab]);

  const send = async (path: string, body: object) => {
    setBusy(true);
    const res = await sendAndWait({ method: "POST", path, body });
    setBusy(false);
    setNote(undefined); // cleared first, so a second "Done" is announced again
    await refresh(tab);
    setNote(res === "queued" ? "edit.queued" : res.ok ? "mod.done" : "mod.failed");
    // The item just decided is gone: put focus on the queue rather than letting it fall to the page.
    panel.current?.focus();
  };
  const decide = (i: ApiModItem, action: Decision, extra: object = {}) => send(`/v1/moderation/${i.targetType}/${encodeURIComponent(i.targetId)}`, { action, ...extra });

  // Arrow keys move between tabs (WAI-ARIA tabs pattern).
  const onTabKey = (e: KeyboardEvent, i: number) => {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    const next = (i + step + MOD_TABS.length) % MOD_TABS.length;
    setTab(MOD_TABS[next] ?? "held");
    tabs.current[next]?.focus();
  };

  const counts = load.kind === "ready" ? load.queue.counts : undefined;
  return (
    <>
      <div className="page-head">
        <h1>{ct("mod.title")}</h1>
      </div>
      {/* Always in the page, so screen readers announce what's put in it. */}
      <p className="status-line" data-state={note === "mod.done" ? "live" : "removed"} role="status" style={{ marginBottom: note ? "var(--space-3)" : 0 }}>
        {note ? ct(note) : ""}
      </p>
      {load.kind === "forbidden" && <p className="notice">{ct("mod.forbidden")}</p>}
      {load.kind === "error" && <p className="notice">{ct("mod.error")}</p>}
      {load.kind !== "forbidden" && (
        <div className="tabs" role="tablist" aria-label={ct("mod.tabs")}>
          {MOD_TABS.map((t, i) => (
            <button
              key={t}
              ref={(el) => {
                tabs.current[i] = el;
              }}
              type="button"
              role="tab"
              id={`tab-${t}`}
              aria-controls="mod-panel"
              aria-selected={tab === t}
              tabIndex={tab === t ? 0 : -1}
              onClick={() => setTab(t)}
              onKeyDown={(e) => onTabKey(e, i)}
            >
              {ct(`mod.tab.${t}`, { count: (counts?.[t] ?? 0) > MOD_PAGE ? ct("mod.countMore", { count: MOD_PAGE }) : (counts?.[t] ?? 0) })}
            </button>
          ))}
        </div>
      )}
      {load.kind === "loading" && <p className="meta" aria-busy="true">{ct("mod.loading")}</p>}
      {load.kind === "ready" && (
        <div className="mod-layout">
          <div ref={panel} tabIndex={-1} className="mod-queue" id="mod-panel" role="tabpanel" aria-labelledby={`tab-${tab}`}>
            {load.queue.items.length === 0 && <p className="card card-pad meta">{ct("mod.empty")}</p>}
            {load.queue.items.map((i) => (
              <QueueItem key={`${i.targetType}:${i.targetId}`} item={i} busy={busy} decide={decide} remove={() => setRemoving(i)} appeal={(id, decision) => send(`/v1/appeals/${id}/decide`, { decision })} />
            ))}
          </div>
          <aside aria-labelledby="log-h">
            <h2 id="log-h" style={{ fontSize: "var(--step-1)", marginBottom: "var(--space-3)" }}>{ct("mod.log")}</h2>
            <div className="card" style={{ overflowX: "auto" }}>
              <table className="log">
                <caption className="visually-hidden">{ct("mod.logCaption")}</caption>
                <thead>
                  <tr>
                    <th scope="col">{ct("mod.logWhen")}</th>
                    <th scope="col">{ct("mod.logWhat")}</th>
                  </tr>
                </thead>
                <tbody>
                  {load.log.map((e) => (
                    <tr key={e.id}>
                      <td style={{ whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>{formatAt(e.at)}</td>
                      <td>{logEntry(e)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="meta" style={{ marginTop: "var(--space-2)" }}>{ct("mod.logNote")}</p>
          </aside>
        </div>
      )}
      {removing && (
        <RemoveSheet
          onClose={() => setRemoving(undefined)}
          onRemove={async (reason, text) => {
            const item = removing;
            setRemoving(undefined);
            await decide(item, "remove", { reason, note: text || undefined });
          }}
        />
      )}
    </>
  );
}

/** "Sam removed a photo on Hanging Rock: private information". */
function logEntry(e: ApiModLog[number]): string {
  const thing = say(`mod.thing.${e.targetType}`);
  const entry = ct("mod.logEntry", {
    who: e.by === "system" ? ct("mod.system") : (e.moderator ?? ct("mod.someone")),
    action: say(`mod.action.${e.action}`),
    thing: e.trail ? ct("mod.onTrail", { thing, trail: e.trail.name }) : thing,
  });
  const why = removeReason(e.reason);
  return why ? ct("mod.because", { entry, reason: why.toLowerCase() }) : entry;
}

type ItemProps = { item: ApiModItem; busy: boolean; decide: (i: ApiModItem, a: Decision) => void; remove: () => void; appeal: (id: string, decision: "restore" | "keep") => void };

function QueueItem({ item: i, busy, decide, remove, appeal }: ItemProps) {
  const titleId = `q-${i.targetId}`;
  const why = [
    ...i.reasons.map((r) => say(`mod.why.${r}`)),
    ...(i.reports.length ? [i.reports.length === 1 ? ct("mod.reportsOne") : ct("mod.reports", { count: i.reports.length })] : []),
    ...(i.flags.includes("unconfirmed") ? [ct("mod.unconfirmed")] : []),
    ...(i.flags.includes("disputed") ? [ct("mod.flag.disputed")] : []),
    ...(i.rating ? [i.rating === 1 ? ct("reviews.starsOne") : ct("reviews.stars", { count: i.rating })] : []),
  ];
  const btn = (action: Decision, label: Key, primary = false) => (
    <button type="button" className={`btn${primary ? " btn-primary" : ""}`} disabled={busy} onClick={() => decide(i, action)}>
      {ct(label)}
    </button>
  );
  const removable = i.state !== "removed" && i.state !== "rejected" && i.targetType !== "user" && i.targetType !== "trail";
  return (
    <article className="card mod-item" aria-labelledby={titleId}>
      <h2 id={titleId} style={{ fontSize: "var(--step-0)", overflowWrap: "anywhere" }}>{itemTitle(i)}</h2>
      {why.length > 0 && (
        <p className="why">
          {why.map((w) => (
            <span key={w} className="mod-reason">{w}</span>
          ))}
        </p>
      )}
      {/* biome-ignore lint/performance/noImgElement: a private, pre-sized held photo that only moderators can fetch */}
      {i.photoUrl && <img src={i.photoUrl} alt={i.text ?? ""} width={960} height={640} loading="lazy" style={{ maxHeight: 200, width: "100%", height: "auto", objectFit: "cover", borderRadius: "var(--radius-s)" }} />}
      {i.text && <p className={i.photoUrl ? "meta" : "quote"} style={{ overflowWrap: "anywhere" }}>{i.photoUrl ? ct("mod.altText", { text: i.text }) : i.text}</p>}
      {i.reports.filter((r) => r.note).map((r, n) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: report notes have no id and never reorder
        <p key={n} className="meta" style={{ overflowWrap: "anywhere" }}>“{r.note}”</p>
      ))}
      {i.appeal ? (
        <>
          <p style={{ overflowWrap: "anywhere" }}>{ct("mod.appeal", { author: i.author ?? "", message: i.appeal.message })}</p>
          {i.appeal.removedAt && <p className="meta">{ct("mod.appealRemoved", { who: i.appeal.removedBy ?? ct("mod.someone"), date: formatDate(i.appeal.removedAt), reason: removeReason(i.appeal.removedReason) })}</p>}
          {i.appeal.canDecide ? (
            <div className="actions">
              <button type="button" className="btn btn-primary" disabled={busy} onClick={() => i.appeal && appeal(i.appeal.id, "restore")}>{ct("mod.restore")}</button>
              <button type="button" className="btn" disabled={busy} onClick={() => i.appeal && appeal(i.appeal.id, "keep")}>{ct("mod.keep")}</button>
            </div>
          ) : (
            <p className="meta">{ct("mod.appealYou")}</p>
          )}
        </>
      ) : !i.canAct ? (
        <p className="meta">{ct("mod.yours")}</p>
      ) : (
        <div className="actions">
          {i.targetType === "condition" && i.state === "live" && i.flags.length > 0 ? (
            <>
              {btn("confirm", "mod.confirm", true)}
              {btn("clear", "mod.clear")}
            </>
          ) : isSuggestion(i.targetType) && (i.state === "pending" || i.state === "live") ? (
            <>
              {btn("accept", "mod.accept", true)}
              {btn("reject", "mod.reject")}
            </>
          ) : (
            btn("approve", "mod.approve", true)
          )}
          {removable && (
            <button type="button" className="btn btn-danger" disabled={busy} onClick={remove}>{ct("mod.remove")}</button>
          )}
          {i.trail && (
            <Link className="btn btn-quiet" href={`/trails/${i.trail.slug}`} prefetch={false}>
              {ct("mod.openTrail")}
              <Icon id="i-chevron" small />
            </Link>
          )}
        </div>
      )}
    </article>
  );
}

function RemoveSheet({ onClose, onRemove }: { onClose: () => void; onRemove: (reason: string, note: string) => void }) {
  const [reason, setReason] = useState<string>(REMOVE_REASONS[0]);
  const [text, setText] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onRemove(reason, text.trim());
  };
  return (
    <Sheet
      open
      onClose={onClose}
      title={ct("mod.removeTitle")}
      foot={
        <>
          <button type="button" className="btn" onClick={onClose}>{ct("mod.cancel")}</button>
          <button type="submit" form="remove-form" className="btn btn-danger">{ct("mod.removeSend")}</button>
        </>
      }
    >
      <form id="remove-form" onSubmit={submit} style={{ display: "grid", gap: "var(--space-4)" }}>
        <fieldset className="field">
          <legend>{ct("mod.removeReason")}</legend>
          <ul className="rows">
            {REMOVE_REASONS.map((r) => (
              <li key={r}>
                <label className="row">
                  <input type="radio" name="why" checked={reason === r} onChange={() => setReason(r)} />
                  <span className="grow">{ct(`mod.removeReason.${r}`)}</span>
                </label>
              </li>
            ))}
          </ul>
        </fieldset>
        <label className="field">
          <span>
            {ct("mod.note")} <span className="meta">{ct("mod.noteHint")}</span>
          </span>
          <input type="text" name="note" autoComplete="off" maxLength={500} value={text} onChange={(e) => setText(e.target.value)} />
        </label>
      </form>
    </Sheet>
  );
}
