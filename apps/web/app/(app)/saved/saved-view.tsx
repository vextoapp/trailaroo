"use client";
import { type ApiList, apiListsSchema } from "@trailaroo/core/api";
import { ct } from "@trailaroo/core/community-i18n";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "@/components/icon";
import { trailCount, visibilityLabel } from "@/lib/list-text";
import { daysAgo, readViewed, type Viewed } from "@/lib/recent";
import { isSignedIn, markSignedIn, onSessionChange, sessionEpoch } from "@/lib/signed-in";
import { useLazy } from "@/lib/use-lazy";

const SignInSheet = dynamic(() => import("@/components/auth/sign-in-sheet"), { ssr: false });
const ListFormSheet = dynamic(() => import("@/components/list-form-sheet"), { ssr: false });

// The phone's database, its strings and zod load only with it.
const loadDownloads = () => import("@/components/downloads/downloads-section");

/** On weak signal a request can hang without failing. */
const LISTS_LIMIT_MS = 10_000;
/** How long the code for the downloads has before this says it's slow: as long as the phone's database gets (use-on-phone.ts). */
const SLOW_MS = 5000;

const VIS_ICON = { private: "i-lock", link: "i-share", public: "i-users" } as const;

/** For a button that goes once it has worked: if it has the focus then, the page's heading takes it. */
const focusPage = (el: HTMLElement | null) => () => {
  if (el && el === document.activeElement) document.getElementById("saved-h")?.focus();
};

/** The Saved tab (docs/mockups/saved.html): Favourites, last viewed, your lists, and the trails on this phone. */
export function SavedView() {
  const [lists, setLists] = useState<ApiList[] | "loading" | "failed" | "unreachable" | "signed-out">();
  /** Asking again after "Try again". */
  const [asking, setAsking] = useState(false);
  /** The browser says there's no signal. It can be wrong the other way after an offline reload: then the request says "unreachable". */
  const [offline, setOffline] = useState(false);
  const [tally, setTally] = useState<string>();
  const [tries, setTries] = useState(0);
  const [slow, setSlow] = useState(false);
  const Downloads = useLazy(loadDownloads, useCallback(() => tries >= 0, [tries])); // always, and a new function asks again
  useEffect(() => {
    void tries;
    setSlow(false);
    if (Downloads) return;
    const timer = setTimeout(() => setSlow(true), SLOW_MS);
    return () => clearTimeout(timer);
  }, [Downloads, tries]);
  const [viewed, setViewed] = useState<Viewed[]>([]);
  const [sheet, setSheet] = useState<"sign-in" | "new">();

  /** Requests can overlap: which have been sent, and which has answered. */
  const sent = useRef(0);
  const answered = useRef(0);
  const load = useCallback(async () => {
    setOffline(!navigator.onLine);
    if (!isSignedIn()) return setLists("signed-out");
    const asOf = sessionEpoch();
    const mine = ++sent.current;
    // What's here stays while it's asked for again: the lists, or why there are none with its button.
    setLists((had) => (had === undefined || had === "signed-out" ? "loading" : had));
    try {
      const res = await fetch("/v1/me/lists", { cache: "no-store", signal: AbortSignal.timeout(LISTS_LIMIT_MS) });
      if (sessionEpoch() !== asOf) return; // someone else's by now, and asked for again
      if (res.status === 401) {
        markSignedIn(false);
        return setLists("signed-out");
      }
      if (!res.ok) throw new Error(`HTTP ${res.status} for the lists`);
      const answer = apiListsSchema.parse(await res.json());
      if (sessionEpoch() !== asOf || mine < answered.current) return; // or one asked for later is here already
      answered.current = mine;
      setLists(answer);
    } catch (error) {
      console.error("saved", error);
      if (sessionEpoch() !== asOf) return;
      const why = error instanceof TypeError ? "unreachable" : "failed"; // a TypeError: it never got out
      setLists((had) => (Array.isArray(had) ? had : why));
    }
  }, []);
  useEffect(() => {
    setViewed(readViewed());
    void load();
    const lose = () => setOffline(true);
    const regain = () => void load();
    const front = () => document.visibilityState === "visible" && void load();
    let epoch = sessionEpoch();
    const offSession = onSessionChange(() => {
      if (sessionEpoch() === epoch) return;
      epoch = sessionEpoch();
      setLists(undefined); // the last person's
      void load();
    });
    document.addEventListener("visibilitychange", front);
    window.addEventListener("offline", lose);
    window.addEventListener("online", regain);
    return () => {
      window.removeEventListener("offline", lose);
      window.removeEventListener("online", regain);
      document.removeEventListener("visibilitychange", front);
      offSession();
    };
  }, [load]);

  const loaded = Array.isArray(lists) ? lists : undefined;
  const fav = loaded?.find((l) => l.system === "favourites");
  const own = loaded?.filter((l) => !l.system) ?? [];
  const needsSignal = offline && lists !== undefined && !loaded;

  const failed = (lists === "failed" || lists === "unreachable") && !needsSignal;
  const listsWords = needsSignal ? undefined : lists === "loading" || (failed && asking) ? "saved.listsLoading" : lists === "failed" ? "saved.listsFailed" : failed ? "saved.unreachable" : undefined;

  const retry = async () => {
    setAsking(true);
    await load();
    setAsking(false);
  };

  return (
    <>
      <div className="page-head" style={{ flexWrap: "wrap" }}>
        <h1 id="saved-h" tabIndex={-1}>{ct("saved.title")}</h1>
        {loaded && (
          <button type="button" className="btn" onClick={() => setSheet("new")}>
            <Icon id="i-plus" small />
            {ct("list.new")}
          </button>
        )}
      </div>
      {needsSignal && (
        <div className="notice" data-severity="unknown" role="note" style={{ marginBottom: "var(--space-5)" }}>
          <Icon id="i-cloud-off" />
          <div>{ct("saved.offline")}</div>
        </div>
      )}
      {/* The status is always here, and only its words change: one that comes with its words often isn't read out. */}
      <div className={failed ? "notice" : undefined} role={failed ? "note" : undefined} style={listsWords && { marginBottom: "var(--space-5)" }}>
        {failed && <Icon id="i-alert" />}
        <div className={failed ? undefined : "meta"} role="status">{listsWords && ct(listsWords)}</div>
        {failed && <div className="actions"><button type="button" className="btn" ref={focusPage} onClick={() => void retry()}>{ct("reviews.retry")}</button></div>}
      </div>
      {lists === "signed-out" && !needsSignal && (
        <section className="card card-pad" style={{ display: "grid", gap: "var(--space-3)", maxWidth: "60ch", marginBottom: "var(--space-5)" }}>
          <p>{ct("saved.signedOut")}</p>
          <div><button type="button" className="btn btn-primary" onClick={() => setSheet("sign-in")}>{ct("auth.signIn")}</button></div>
        </section>
      )}
      <nav className="quick" aria-label={ct("saved.title")}>
        {fav && (
          <Link href={`/lists/${fav.id}`} prefetch={false}>
            <Icon id="i-saved-fill" />
            <strong>{ct("saved.favourites")}</strong>
            <span className="meta">{trailCount(fav.count)}</span>
          </Link>
        )}
        <a href="#recent">
          <Icon id="i-clock" />
          <strong>{ct("saved.lastViewed")}</strong>
          <span className="meta">{ct("saved.lastViewedCount", { count: viewed.length })}</span>
        </a>
        <div aria-disabled="true">
          <Icon id="i-route" />
          <strong>{ct("saved.routes")}</strong>
          <span className="meta">{ct("saved.routesLater")}</span>
        </div>
        <a href="#downloads">
          <Icon id="i-download" />
          <strong>{ct("saved.downloads")}</strong>
          <span className="meta">{tally}</span>
        </a>
      </nav>

      <div className="two-col">
        <div>
          {own.length > 0 && (
            <section className="section" aria-labelledby="lists-h">
              <h2 id="lists-h">{ct("saved.lists")}</h2>
              <ul className="rows">
                {own.map((l) => (
                  <li key={l.id}>
                    <Link className="row" href={`/lists/${l.id}`} prefetch={false}>
                      <span className="grow">
                        <strong style={{ overflowWrap: "anywhere" }}>{l.name}</strong>
                        <span className="meta">{trailCount(l.count)}</span>
                        <span className="vis"><Icon id={VIS_ICON[l.visibility]} small />{visibilityLabel(l.visibility)}</span>
                      </span>
                      <Icon id="i-chevron" />
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="section" aria-labelledby="recent-h" id="recent">
            <h2 id="recent-h">{ct("saved.recent")}</h2>
            {viewed.length ? (
              <ul className="rows">
                {viewed.map((v) => (
                  <li key={v.slug}>
                    <Link className="row" href={`/trails/${v.slug}`}>
                      <span className="grow"><strong>{v.name}</strong><span className="meta">{[v.park, daysAgo(v.at)].filter(Boolean).join(" · ")}</span></span>
                      <Icon id="i-chevron" />
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="meta">{ct("saved.recentNone")}</p>
            )}
          </section>
        </div>

        {Downloads && Downloads !== "none" ? (
          <Downloads account={loaded} onTally={setTally} />
        ) : (
          <section className="section downloads" id="downloads" aria-labelledby="dl-h">
            <div className="section-head"><h2 id="dl-h">{ct("saved.downloads")}</h2></div>
            <p className={slow ? "notice" : "meta"} role="status">{ct(slow ? "saved.downloadsSlow" : "saved.downloadsLoading")}</p>
            {(slow || tries > 0) && <div><button type="button" className="btn" ref={focusPage} onClick={() => setTries((n) => n + 1)}>{ct("reviews.retry")}</button></div>}
          </section>
        )}
      </div>

      {sheet === "sign-in" && <SignInSheet open reason="save" onClose={() => setSheet(undefined)} onSignedIn={() => void load()} />}
      {sheet === "new" && (
        <ListFormSheet
          open
          onClose={() => setSheet(undefined)}
          onSaved={() => {
            setSheet(undefined);
            void load();
          }}
        />
      )}
    </>
  );
}
