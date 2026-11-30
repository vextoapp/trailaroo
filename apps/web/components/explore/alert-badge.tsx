"use client";
/**
 * LAZY ONLY: Explore loads this with import() after first paint, never a static import, so it stays out of first-load
 * JS. Like the trail page's safety panel, it imports nothing from "@trailaroo/core/client" (that split first-load
 * chunks) and its strings come from the server as a prop. What a card says comes from core's trailSafety; this file
 * only lays it out (docs/mockups/explore.html: card badges, the line above the list).
 */
import { type AlertsFile, isStale, type SafetyTrail, trailSafety } from "@trailaroo/core/alerts";
import type { ClosuresMessages } from "@trailaroo/core/trail-i18n";
import { type ReactNode, useEffect, useState } from "react";
import { loadAlerts, OFFICIAL } from "@/lib/alerts";
import { Icon } from "../icon";

/** What Explore shows for closures. `closed` and badges only while NSW NPWS is up to date; `line` when it isn't. */
export type Closures = { closed?: ReadonlySet<string>; badges: ReadonlyMap<string, ReactNode>; line?: ReactNode };
export type ClosuresProps = {
  cards: readonly (SafetyTrail & { slug: string })[];
  messages: ClosuresMessages;
  locale: string;
  /** "Hide trails with closures" is chosen: when closures can't be used, the line says it's off. */
  hideClosed: boolean;
  onChange: (c: Closures) => void;
};

/** Loads the alerts file, keeps it checked against the clock, and hands Explore what to show. Renders nothing itself. */
export default function ClosuresWatch({ cards, messages: m, locale, hideClosed, onChange }: ClosuresProps) {
  // undefined: loading; null: couldn't load (and no earlier copy).
  const [file, setFile] = useState<AlertsFile | null>();
  // End times and staleness are checked against `now`, which keeps moving without a fetch.
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    let live = true;
    const load = () =>
      loadAlerts().then((result) => {
        if (!live) return;
        setNow(Date.now());
        setFile((f) => result?.file ?? f ?? null); // keep the last file; it ages on its own
      });
    const onShow = () => document.visibilityState === "visible" && load();
    load();
    const tick = setInterval(() => setNow(Date.now()), 60_000);
    window.addEventListener("online", load);
    document.addEventListener("visibilitychange", onShow);
    return () => {
      live = false;
      clearInterval(tick);
      window.removeEventListener("online", load);
      document.removeEventListener("visibilitychange", onShow);
    };
  }, []);

  useEffect(() => {
    if (file === undefined) return;
    const at = new Date(now);
    if (!file || isStale(file, "npws", at)) {
      onChange({ badges: new Map(), line: <Line text={m[file ? "closures.stale" : "closures.error"]} filterOff={hideClosed} m={m} /> });
      return;
    }
    const checked = new Date(file.feeds.npws.lastGoodAt ?? file.generatedAt);
    const time = <time dateTime={checked.toISOString()}>{new Intl.DateTimeFormat(locale, { timeZone: "Australia/Sydney", hour: "numeric", minute: "2-digit" }).format(checked)}</time>;
    const [before = "", after = ""] = m["closures.checked"].split("{time}");
    const src = (
      <span className="src">
        {before.split("{source}").flatMap((piece, i) => (i ? [<span key="from" className="from">{m["closures.source"]}</span>, piece] : [piece]))}
        {time}
        {after}
      </span>
    );
    const closed = new Set<string>();
    const badges = new Map<string, ReactNode>();
    for (const card of cards) {
      const { status } = trailSafety(file, card, at);
      if (status === "closed") closed.add(card.slug);
      // Part closed is still a warning, never "Closed": the trail page says which part.
      if (status !== "closed" && status !== "part-closed" && status !== "alert") continue;
      const danger = status === "closed";
      badges.set(
        card.slug,
        <p className="badge-alert" data-severity={danger ? "danger" : "warning"} role="note">
          {m[danger ? "closures.closed" : "closures.parkAlert"]} {src}
        </p>,
      );
    }
    onChange({ closed, badges });
  }, [file, now, cards, m, locale, hideClosed, onChange]);

  return null;
}

/** The one line above the list when closures are out of date or couldn't load. */
function Line({ text, filterOff, m }: { text: string; filterOff: boolean; m: ClosuresMessages }) {
  return (
    <div className="notice results-note" data-severity="warning" role="note">
      <Icon id="i-alert" />
      <div>
        <strong>{text}</strong>{" "}
        <a href={OFFICIAL.npws} rel="noopener" target="_blank">{m["closures.link"]}<span className="visually-hidden"> {m["closures.newTab"]}</span></a>
        {filterOff && <> {m["closures.filterOff"]}</>}
      </div>
    </div>
  );
}
