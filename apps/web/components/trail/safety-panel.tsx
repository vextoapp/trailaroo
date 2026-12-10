"use client";
/**
 * LAZY ONLY: load this with import() (see lazy-safety.tsx), never a static import, so it stays out of first-load JS.
 * Its strings come from the server as a prop. What a hiker is told comes from core's trailSafety; this file only
 * lays it out (docs/mockups/trail.html, "Safety today").
 */
import { formatAgo } from "@trailaroo/core/ago";
import { type AlertsFile, type FeedId, nextWindow, type SafetyTrail, SYDNEY_TZ, type TrailSafety, trailSafety } from "@trailaroo/core/alerts";
import type { SafetyKey, SafetyMessages } from "@trailaroo/core/trail-i18n";
import { Fragment, type ReactNode, useEffect, useMemo, useState } from "react";
import { loadAlerts, OFFICIAL } from "@/lib/alerts";
import { Icon } from "../icon";

export type SafetyPanelProps = { trail: SafetyTrail; messages: SafetyMessages; locale: string; placeholder: ReactNode };

type State = { status: "loading" } | { status: "error"; triedAt: number } | { status: "ok"; file: AlertsFile };
type Msg = (key: SafetyKey, vars?: Record<string, string | number>) => string;

// This chunk imports nothing from "@trailaroo/core/client": sharing that barrel's i18n and format modules with
// first-load code made Turbopack split first-load chunks and duplicate about 3 kB of Next.js code. So the translator
// is local (one line, the same as core's), formatAgo comes from its own subpath, and the locale comes from the server.
const translator = <C extends Record<string, string>>(c: C) => (key: keyof C & string, vars: Record<string, string | number> = {}): string =>
  (c[key] as string).replace(/\{(\w+)\}/g, (m, name: string) => (name in vars ? String(vars[name]) : m));
/** Park alerts shown before the rest fold into "N more". */
const SHOWN = 3;
/** While the page is open and visible, the file is fetched again this often (the worker writes it at least every 25 minutes). */
const RELOAD_MS = 5 * 60_000;
const DAY_MS = 86_400_000;
/** Formatters for the visitor's locale, in Sydney time. */
function formats(locale: string) {
  const fmt = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, { timeZone: SYDNEY_TZ, ...o });
  return {
    time: fmt({ hour: "numeric", minute: "2-digit" }),
    date: fmt({ day: "numeric", month: "short" }),
    day: fmt({ weekday: "short", day: "numeric", month: "short" }),
    ymd: fmt({ year: "numeric", month: "2-digit", day: "2-digit" }),
    list: new Intl.ListFormat(locale, { type: "conjunction" }),
    ago: (seconds: number) => formatAgo(seconds, locale),
  };
}
type Formats = ReturnType<typeof formats>;

/** Fill a template's {placeholders} with elements. */
function fill(template: string, parts: Record<string, ReactNode>): ReactNode {
  return template.split(/(\{\w+\})/).map((piece, i) => {
    const name = /^\{(\w+)\}$/.exec(piece)?.[1];
    // biome-ignore lint/suspicious/noArrayIndexKey: pieces of one fixed template, never reordered
    return <Fragment key={i}>{name !== undefined && name in parts ? parts[name] : piece}</Fragment>;
  });
}

function Note({ severity, icon, kind, rating, src, children }: { severity?: string; icon: string; kind?: "ban"; rating?: string; src?: ReactNode; children: ReactNode }) {
  return (
    <div className={rating ? "notice fire" : "notice"} data-severity={severity} data-kind={kind} data-rating={rating} role="note">
      <Icon id={icon} />
      <div>{children}</div>
      {src && <p className="src">{src}</p>}
    </div>
  );
}

/** The panel for a trail: official fire danger, total fire bans and NSW NPWS park alerts, from our alerts file. */
export default function SafetyPanel({ trail, messages, locale, placeholder }: SafetyPanelProps) {
  const m: Msg = useMemo(() => translator(messages), [messages]);
  const f = useMemo(() => formats(locale), [locale]);
  const [state, setState] = useState<State>({ status: "loading" });
  // End times and staleness are checked against `now`, which keeps moving without a fetch.
  const [now, setNow] = useState(Date.now);
  const [online, setOnline] = useState(true);

  useEffect(() => {
    let live = true;
    const load = () =>
      loadAlerts().then((result) => {
        if (!live) return;
        setNow(Date.now());
        if (result) {
          // A load that finishes late never replaces a newer file already shown.
          setState((s) => (s.status === "ok" && Date.parse(result.file.generatedAt) < Date.parse(s.file.generatedAt) ? s : { status: "ok", file: result.file }));
          setOnline(!result.offline);
        } else setState((s) => (s.status === "ok" ? s : { status: "error", triedAt: Date.now() })); // keep the last file; it ages on its own
      });
    const onOnline = () => {
      setOnline(true);
      load();
    };
    const onOffline = () => setOnline(false);
    const onShow = () => document.visibilityState === "visible" && load();
    setOnline(navigator.onLine);
    load();
    const tick = setInterval(() => setNow(Date.now()), 60_000);
    const reload = setInterval(() => document.visibilityState === "visible" && load(), RELOAD_MS);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    document.addEventListener("visibilitychange", onShow);
    return () => {
      live = false;
      clearInterval(tick);
      clearInterval(reload);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      document.removeEventListener("visibilitychange", onShow);
    };
  }, []);

  /** `named` replaces the accessible name (an alert's link names its alert, so the links aren't all alike); it starts with the visible label. */
  const link = (href: string, label: string, named?: string) => (
    <a href={href} rel="noopener" target="_blank" aria-label={named && `${named} ${m("safety.newTab")}`}>{label}<span className="visually-hidden"> {m("safety.newTab")}</span></a>
  );
  /** The official links as a localised list ("A, B and C"): the list's separators come from Intl, the links fill its elements. */
  const officialLinks = (ids: FeedId[]) =>
    f.list.formatToParts(ids).map((part, i) =>
      part.type === "element" ? (
        <Fragment key={part.value}>{link(OFFICIAL[part.value as FeedId], m(`safety.link.${part.value as FeedId}`))}</Fragment>
      ) : (
        // biome-ignore lint/suspicious/noArrayIndexKey: separators of one fixed list, never reordered
        <Fragment key={i}>{part.value}</Fragment>
      ),
    );
  /** "9:30 am" today, "9:30 am yesterday", else "9:30 am on Fri, 27 Nov", in a <time>. */
  const when = (t: string | number) => {
    const at = new Date(t);
    const time = f.time.format(at);
    const day = f.ymd.format(at);
    const text = day === f.ymd.format(now) ? time : day === f.ymd.format(now - DAY_MS) ? m("safety.whenYesterday", { time }) : m("safety.whenDate", { time, date: f.day.format(at) });
    return <time dateTime={at.toISOString()}>{text}</time>;
  };
  const from = (text: string) => <span className="from">{text}</span>;

  // Core's "tracked: none": no fire district, so nothing we follow covers this trail. Needs no file, and states coverage, not data.
  if (!trail.fireDistricts?.length) {
    return (
      <Note severity="unknown" icon="i-info">
        <strong>{m("safety.untracked")}</strong>{" "}
        {fill(m("safety.untrackedCheck"), { parks: link(OFFICIAL.parksAustralia, m("safety.parksAustralia")), rfs: link(OFFICIAL.rfs, m("safety.link.rfs")) })}
      </Note>
    );
  }
  if (state.status === "loading") return placeholder;
  if (state.status === "error") {
    return (
      <Note severity="warning" icon="i-alert" src={fill(m("safety.tried"), { source: from(m("safety.from.all")), time: when(state.triedAt) })}>
        <strong>{m("safety.error")}</strong> {officialLinks(["rfs", "esa", "npws"])}
      </Note>
    );
  }

  const { file } = state;
  const s = trailSafety(file, trail, new Date(now));
  const districts = trail.fireDistricts;
  const feeds: FeedId[] = s.tracked === "act" ? ["esa"] : ["npws", "rfs", ...(districts.includes("ACT") ? (["esa"] as const) : [])];
  const names = (ids: FeedId[]) => f.list.format(ids.map((id) => m(`safety.name.${id}`)));
  /** A feed's last good check, else its last attempt: every line carries a time. */
  const goodAt = (id: FeedId) => file.feeds[id].lastGoodAt ?? file.feeds[id].checkedAt;
  const oldest = (ids: FeedId[]) => ids.map(goodAt).sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? file.generatedAt;
  const npwsChecked = when(goodAt("npws"));

  // A feed never read has no last good check: say when we tried, never "last good check".
  const never = s.stale.filter((id) => file.feeds[id].lastGoodAt === undefined);
  const old = s.stale.filter((id) => !never.includes(id));
  const notes: ReactNode[] = [];
  if (never.length) {
    const tried = never.map((id) => file.feeds[id].checkedAt).sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? file.generatedAt;
    notes.push(
      <Note key="never" severity="warning" icon="i-clock" src={fill(m("safety.tried"), { source: from(names(never)), time: when(tried) })}>
        <strong>{m("safety.notChecked", { sources: names(never) })}</strong> {officialLinks(never)}
      </Note>,
    );
  }
  // Offline: how old our copy is, from the oldest last good check among the feeds that have one (a never-read feed has its own line).
  const kept = feeds.filter((id) => file.feeds[id].lastGoodAt !== undefined);
  if (!online && kept.length) {
    const at = oldest(kept);
    notes.push(
      <Note key="offline" severity="unknown" icon="i-cloud-off" src={fill(m("safety.lastGood"), { source: from(names(kept)), time: when(at) })}>
        <strong>{m("safety.offline", { ago: f.ago((now - Date.parse(at)) / 1000) })}</strong> {m("safety.offlineNote")}
      </Note>,
    );
  } else if (online && old.length) {
    const at = oldest(old);
    notes.push(
      <Note key="stale" severity="warning" icon="i-clock" src={fill(m("safety.lastGood"), { source: from(names(old)), time: when(at) })}>
        <strong>{m("safety.stale", { ago: f.ago((now - Date.parse(at)) / 1000) })}</strong> {officialLinks(old)}
      </Note>,
    );
  }

  // The headline goes on the alert that causes it: the closing one for Closed or Part closed, else the first current one.
  const leadId =
    s.status === "closed" || s.status === "part-closed"
      ? s.alerts.find((a) => a.closes === (s.status === "closed" ? "whole" : "part"))?.alert.id
      : s.alerts.find((a) => !a.upcoming)?.alert.id;
  const alertNotes = s.alerts.map((a) => <AlertNote key={a.alert.id} {...a} lead={a.alert.id === leadId ? s.status : undefined} now={now} m={m} f={f} link={link} checked={npwsChecked} />);
  notes.push(...alertNotes.slice(0, SHOWN));
  if (alertNotes.length > SHOWN) {
    notes.push(
      <details key="more" className="text-version more-alerts">
        <summary>{m("safety.more", { n: alertNotes.length - SHOWN })}</summary>
        {alertNotes.slice(SHOWN)}
      </details>,
    );
  }

  const fire = s.fire;
  // Every feed the fire line comes from: a border trail's line is the RFS's and the ESA's together.
  const fireFeeds: ("rfs" | "esa")[] = fire && fire !== "missing" ? fire.sources : [s.tracked === "act" ? "esa" : "rfs"];
  const nsw = districts.filter((d) => d !== "ACT");
  const fireFrom = f.list.format(
    fireFeeds.map((id) => (id === "esa" ? m("safety.from.esa") : nsw.length === 1 ? m("safety.from.rfsDistrict", { district: nsw[0] ?? "" }) : m("safety.from.rfs"))),
  );
  if (fire === "missing") {
    const fireFeed = fireFeeds[0] ?? "rfs";
    notes.push(
      <Note key="fire" severity="warning" icon="i-fire" src={fill(m("safety.checked"), { source: from(fireFrom), time: when(goodAt(fireFeed)) })}>
        <strong>{m("safety.fireMissing")}</strong> {link(OFFICIAL[fireFeed], m(`safety.link.${fireFeed}`))}
      </Note>,
    );
  } else if (fire) {
    const tm = fire.tomorrow;
    // As for today: on a border trail, tomorrow's ban names the feed that declared it.
    const tomorrow =
      tm &&
      (tm.totalFireBan && fire.sources.length > 1
        ? m("safety.tomorrowBanFrom", { rating: m(`safety.rating.${tm.rating}`), source: f.list.format(tm.banSources.map((id) => m(`safety.name.${id}`))) })
        : m(tm.totalFireBan ? "safety.tomorrowBan" : "safety.tomorrowNoBan", { rating: m(`safety.rating.${tm.rating}`) }));
    notes.push(
      <Note
        key="fire" icon="i-fire" rating={fire.rating}
        src={fill(m(fire.sources.some((id) => s.stale.includes(id)) ? "safety.updatedStale" : "safety.updated"), { source: from(fireFrom), time: when(fire.issuedAt ?? oldest(fire.sources)) })}
      >
        <span className="afdrs" data-rating={fire.rating}>{m(`safety.rating.${fire.rating}`)}</span> <strong>{m("safety.fireToday")}</strong>{" "}
        {fire.totalFireBan ? (
          <strong className="ban">
            <Icon id="i-fire" small />
            {/* On a border trail the ban may come from one feed only: say which. */}
            {fire.sources.length > 1 ? m("safety.banFrom", { source: f.list.format(fire.banSources.map((id) => m(`safety.name.${id}`))) }) : m("safety.ban")}
          </strong>
        ) : m("safety.noBan")}
        {tomorrow && <span className="fire-next">{m("safety.tomorrow", { rating: tomorrow })}</span>}
      </Note>,
    );
  }

  // Offline, the copy is unconfirmed: never say "no alerts" (or "none near it") from it; the offline line says how old it is.
  if (s.status === "clear" && online) {
    notes.push(<Note key="status" severity="ok" icon="i-check" src={fill(m("safety.checked"), { source: from(m("safety.from.npws")), time: npwsChecked })}>{m("safety.clear")}</Note>);
  } else if (s.status === "not-covered" && online) {
    notes.push(<Note key="status" severity="unknown" icon="i-info" src={fill(m("safety.checked"), { source: from(m("safety.from.npws")), time: npwsChecked })}>{m("safety.notCovered")}</Note>);
  } else if (s.status === "act-untracked") {
    notes.push(<Note key="status" severity="unknown" icon="i-info"><strong>{m("safety.actUntracked")}</strong> {link(OFFICIAL.actParks, m("safety.checkActParks"))}</Note>);
  }
  return notes;
}

/** The trail's overall park status, said once, on the first current alert. */
const HEADLINE: Partial<Record<TrailSafety["status"], SafetyKey>> = { closed: "safety.closed", "part-closed": "safety.partClosed", alert: "safety.parkAlert" };

type AlertNoteProps = TrailSafety["alerts"][number] & {
  lead?: TrailSafety["status"];
  now: number;
  m: Msg;
  f: Formats;
  link: (href: string, label: string, named?: string) => ReactNode;
  checked: ReactNode;
};

/** One NPWS alert: its kind, their headline, its times and a link. Never the body text (Decision: titles only until NPWS agrees). */
function AlertNote({ alert: a, upcoming, lead: status, now, m, f, link, checked }: AlertNoteProps) {
  const next = upcoming ? nextWindow(a, new Date(now)) : undefined;
  const current = a.windows.find((w) => Date.parse(w.from) <= now && (w.to === undefined || now < Date.parse(w.to)));
  const source = <span className="from">{m("safety.from.npws")}</span>;
  const updated = f.date.format(new Date(a.updatedAt));
  const src = next
    ? fill(m(next.to ? "safety.alertUpdatedFromTo" : "safety.alertUpdatedFrom"), { source, updated, from: f.date.format(new Date(next.from)), to: next.to ? f.date.format(new Date(next.to)) : "", time: checked })
    : current?.to
      ? fill(m("safety.alertUpdatedUntil"), { source, updated, until: f.date.format(new Date(current.to)), time: checked })
      : fill(m("safety.alertUpdated"), { source, updated, time: checked });
  const key = status && HEADLINE[status];
  const lead = next ? m("safety.comingUp", { kind: m(`safety.upcoming.${a.kind}`), date: f.day.format(new Date(next.from)) }) : key && m(key);
  const ban = a.kind === "fire-ban";
  const severity = next ? "info" : ban ? "unknown" : status === "closed" || a.kind === "bushfire" ? "danger" : "warning";
  // Feed links are NPWS pages; anything else (or not https) goes to their alerts list instead.
  const href = /^https:\/\/www\.nationalparks\.nsw\.gov\.au\//.test(a.link) ? a.link : OFFICIAL.npws;
  return (
    <Note severity={severity} icon={next ? "i-info" : ban ? "i-fire" : "i-alert"} kind={ban ? "ban" : undefined} src={src}>
      {lead && <><strong>{lead}</strong>{" "}</>}
      <span className="computed">{m(`safety.kind.${a.kind}`)}</span>{" "}
      {lead || ban ? a.title : <strong>{a.title}</strong>} {link(href, m("safety.readNpws"), m("safety.readNpwsNamed", { title: a.title }))}
    </Note>
  );
}
