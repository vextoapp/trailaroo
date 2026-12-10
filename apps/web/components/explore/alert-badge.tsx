"use client";
/**
 * LAZY ONLY: Explore loads this with import() after first paint, never a static import, so it stays out of first-load
 * JS. Like the trail page's safety panel, it imports nothing from "@trailaroo/core/client" (that split first-load
 * chunks) and its strings come from the server as a prop. What a card says comes from core's trailSafety; this file
 * only lays it out (docs/mockups/explore.html: card badges, the line above the list).
 */
import { formatAgo } from "@trailaroo/core/ago";
import { type AlertsFile, isStale, type SafetyTrail, SYDNEY_TZ, trailSafety } from "@trailaroo/core/alerts";
import type { ClosuresMessages } from "@trailaroo/core/trail-i18n";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { loadAlerts, OFFICIAL } from "@/lib/alerts";
import { Icon } from "../icon";

/** What Explore shows for closures. `closed` and badges only while NSW NPWS is up to date; `line` when it isn't. */
export type Closures = { closed?: ReadonlySet<string>; badges: ReadonlyMap<string, ReactNode>; line?: ReactNode };
export type ClosuresProps = {
  cards: readonly (SafetyTrail & { slug: string })[];
  messages: ClosuresMessages;
  locale: string;
  /** "Hide fully closed trails" is chosen: when closures can't be used, the line says it's off. */
  hideClosed: boolean;
  onChange: (c: Closures) => void;
};

/** While Explore is open and visible, the file is fetched again this often (the worker writes it at least every 25 minutes). */
const RELOAD_MS = 5 * 60_000;

/** What the alerts file says right now, for the cards; `key` changes only when something Explore shows would. */
type View =
  | { kind: "stale"; good: boolean; time: string | number; ago: string; key: string }
  | { kind: "ok"; checkedAt: string; entries: [string, "closed" | "part-closed" | "alert"][]; key: string };

/** Loads the alerts file, keeps it checked against the clock, and hands Explore what to show. Renders nothing itself. */
export default function ClosuresWatch({ cards, messages: m, locale, hideClosed, onChange }: ClosuresProps) {
  // undefined: loading; null: couldn't load (and no earlier copy).
  const [file, setFile] = useState<AlertsFile | null>();
  // When the latest load was tried: the couldn't-load line says so.
  const [triedAt, setTriedAt] = useState(Date.now);
  // End times and staleness are checked against `now`, which keeps moving without a fetch.
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    let live = true;
    const load = () =>
      loadAlerts().then((result) => {
        if (!live) return;
        setNow(Date.now());
        setTriedAt(Date.now());
        // Keep the last file when a load fails (it ages on its own), and when a late load brings an older one.
        setFile((f) => {
          const next = result?.file;
          if (!next) return f ?? null;
          return f && Date.parse(next.generatedAt) < Date.parse(f.generatedAt) ? f : next;
        });
      });
    const onShow = () => document.visibilityState === "visible" && load();
    load();
    const tick = setInterval(() => setNow(Date.now()), 60_000);
    const reload = setInterval(onShow, RELOAD_MS);
    window.addEventListener("online", load);
    document.addEventListener("visibilitychange", onShow);
    return () => {
      live = false;
      clearInterval(tick);
      clearInterval(reload);
      window.removeEventListener("online", load);
      document.removeEventListener("visibilitychange", onShow);
    };
  }, []);

  const clock = useMemo(() => new Intl.DateTimeFormat(locale, { timeZone: SYDNEY_TZ, hour: "numeric", minute: "2-digit" }), [locale]);

  // What Explore shows only changes when this does, so a minute's tick that changes nothing sends nothing: `view` keeps its
  // identity while its `key` is the same (the matching still runs each tick, but Explore isn't told).
  const last = useRef<View | undefined>(undefined);
  const view = useMemo((): View | undefined => {
    if (file === undefined) return undefined;
    const at = new Date(now);
    let next: View;
    if (!file || isStale(file, "npws", at)) {
      const good = file?.feeds.npws.lastGoodAt;
      // Out of date: how old, and the last good check. Never read, or no file: when we tried.
      const time = good ?? (file ? file.feeds.npws.checkedAt : triedAt);
      const ago = good ? formatAgo((now - Date.parse(good)) / 1000, locale) : "";
      next = { kind: "stale", good: good !== undefined, time, ago, key: `stale|${good !== undefined}|${time}|${ago}` };
    } else {
      const checkedAt = file.feeds.npws.lastGoodAt ?? file.generatedAt;
      // Part closed is still a warning, never "Closed": the trail page says which part.
      const entries: [string, "closed" | "part-closed" | "alert"][] = [];
      for (const card of cards) {
        const { status } = trailSafety(file, card, at);
        if (status === "closed" || status === "part-closed" || status === "alert") entries.push([card.slug, status]);
      }
      next = { kind: "ok", checkedAt, entries, key: `ok|${checkedAt}|${entries.map(([slug, status]) => `${slug}:${status}`).sort().join(",")}` };
    }
    if (last.current?.key === next.key) return last.current;
    last.current = next;
    return next;
  }, [file, now, triedAt, cards, locale]);

  useEffect(() => {
    if (!view) return;
    /** "{source}, … {time}" with the source and a <time> filled in. */
    const src = (template: string, t: number | string, Tag: "span" | "p" = "span") => {
      const d = new Date(t);
      const [before = "", after = ""] = template.split("{time}");
      return (
        <Tag className="src">
          {before.split("{source}").flatMap((piece, i) => (i ? [<span key="from" className="from">{m["closures.source"]}</span>, piece] : [piece]))}
          <time dateTime={d.toISOString()}>{clock.format(d)}</time>
          {after}
        </Tag>
      );
    };
    if (view.kind === "stale") {
      const line = view.good
        ? <Line text={m["closures.stale"].replace("{ago}", view.ago)} src={src(m["closures.lastGood"], view.time, "p")} filterOff={hideClosed} m={m} />
        : <Line text={m["closures.error"]} src={src(m["closures.tried"], view.time, "p")} filterOff={hideClosed} m={m} />;
      onChange({ badges: new Map(), line });
      return;
    }
    const checked = src(m["closures.checked"], view.checkedAt);
    const closed = new Set<string>();
    const badges = new Map<string, ReactNode>();
    for (const [slug, status] of view.entries) {
      if (status === "closed") closed.add(slug);
      const danger = status === "closed";
      badges.set(
        slug,
        <p className="badge-alert" data-severity={danger ? "danger" : "warning"} role="note">
          {m[danger ? "closures.closed" : "closures.parkAlert"]} {checked}
        </p>,
      );
    }
    onChange({ closed, badges });
  }, [view, m, clock, hideClosed, onChange]);

  return null;
}

/** The one line above the list when closures are out of date or couldn't load, with its source and a time. */
function Line({ text, src, filterOff, m }: { text: string; src: ReactNode; filterOff: boolean; m: ClosuresMessages }) {
  return (
    <div className="notice results-note" data-severity="warning" role="note">
      <Icon id="i-alert" />
      <div>
        <strong>{text}</strong>{" "}
        <a href={OFFICIAL.npws} rel="noopener" target="_blank">{m["closures.link"]}<span className="visually-hidden"> {m["closures.newTab"]}</span></a>
        {filterOff && <> {m["closures.filterOff"]}</>}
      </div>
      {src}
    </div>
  );
}
