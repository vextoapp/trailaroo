"use client";
import { type ApiCondition, apiConditionListSchema } from "@trailaroo/core/api";
import { isExpired } from "@trailaroo/core/community-conditions";
import { ct } from "@trailaroo/core/community-i18n";
import dynamic from "next/dynamic";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "@/components/icon";
import { forgetConditions, shareConditions } from "@/lib/map-events";
import { sendAndWait } from "@/lib/send";
import { isSignedIn } from "@/lib/signed-in";
import { ConditionItem } from "./condition-item";
import type { WaterPoint } from "./conditions";

const ReportSheet = dynamic(() => import("./report-condition-sheet"), { ssr: false });
const SignInSheet = dynamic(() => import("@/components/auth/sign-in-sheet"), { ssr: false });
const ReportItemSheet = dynamic(() => import("./report-sheet"), { ssr: false });

export type ConditionToolsProps = { slug: string; trailName: string; waterPoints: WaterPoint[]; initial: ReactNode };
type Key = Parameters<typeof ct>[0];

/** The interactive Reports from hikers: fresh list, Report conditions, and Still there / Gone now on each report. */
export default function ConditionTools({ slug, trailName, waterPoints, initial }: ConditionToolsProps) {
  const [reports, setReports] = useState<ApiCondition[]>();
  const [sheet, setSheet] = useState<"report" | "sign-in">();
  const [notes, setNotes] = useState<Record<string, Key>>({});
  const [reporting, setReporting] = useState<string>();
  const [now, setNow] = useState(() => Date.now());
  const focusAfterVote = useRef<string>(undefined);
  // After a vote the buttons give way to a short status line: move focus there, so keyboard users aren't dropped.
  useEffect(() => {
    const id = focusAfterVote.current;
    if (!id) return;
    document.getElementById(`vote-${id}`)?.focus();
    focusAfterVote.current = undefined;
  });

  // Bumped when the list unmounts or the trail changes, so a fetch still in flight never shares another trail's copy.
  const generation = useRef(0);
  // Answers can come out of order on weak signal: one asked for before the list on screen is too old.
  const asked = useRef(0);
  const shown = useRef(0);
  const refresh = useCallback(async () => {
    const mine = generation.current;
    const turn = ++asked.current;
    const res = await fetch(`/v1/trails/${slug}/conditions`, { cache: "no-store" }).catch(() => undefined);
    if (!res?.ok) return;
    const parsed = apiConditionListSchema.safeParse(await res.json());
    if (parsed.success && mine === generation.current && turn > shown.current) {
      shown.current = turn;
      setReports(parsed.data);
      shareConditions(slug, parsed.data);
      setNow(Date.now());
    }
  }, [slug]);
  // Until a fresh list has come, it's asked for again when signal or the page comes back, and now and then: weak signal
  // can fail without the phone ever saying it's offline.
  const fresh = reports !== undefined;
  useEffect(() => {
    if (fresh) return;
    const look = () => void (document.visibilityState === "visible" && refresh());
    const timer = setInterval(look, 30_000);
    window.addEventListener("online", look);
    document.addEventListener("visibilitychange", look);
    return () => {
      clearInterval(timer);
      window.removeEventListener("online", look);
      document.removeEventListener("visibilitychange", look);
    };
  }, [fresh, refresh]);
  useEffect(() => {
    void refresh();
    if (location.hash === "#report-conditions") {
      setSheet(isSignedIn() ? "report" : "sign-in");
      history.replaceState(null, "", "#conditions");
    }
    return () => {
      generation.current++;
      forgetConditions();
    };
  }, [refresh]);

  const vote = async (id: string, v: "still" | "gone") => {
    if (!isSignedIn()) return setSheet("sign-in");
    const res = await sendAndWait({ method: "POST", path: `/v1/conditions/${id}/${v}` });
    if (res === "queued") {
      focusAfterVote.current = id;
      return setNotes((n) => ({ ...n, [id]: "cond.offline" }));
    }
    const cleared = res.ok && v === "gone" && (res.body as { cleared?: boolean } | null)?.cleared;
    focusAfterVote.current = id;
    setNotes((n) => ({ ...n, [id]: cleared ? "cond.cleared" : "cond.thanks" }));
    void refresh();
  };

  return (
    <>
      <div className="actions" style={{ marginBottom: "var(--space-3)" }}>
        <button type="button" className="btn" onClick={() => setSheet(isSignedIn() ? "report" : "sign-in")}>
          <Icon id="i-flag" small />
          {ct("cond.report")}
        </button>
      </div>
      {reports ? (
        <div className="safety">
          {reports.length === 0 && <p className="meta">{ct("cond.none")}</p>}
          {reports
            .filter((r) => !isExpired(r, now))
            .map((r) => (
            <ConditionItem
              key={r.id}
              report={r}
              waterPoints={waterPoints}
              now={now}
              actions={
                r.state === "live" && (
                  <div className="actions">
                    {notes[r.id] ? (
                      <p className="meta" role="status" id={`vote-${r.id}`} tabIndex={-1}>{ct(notes[r.id] as Key)}</p>
                    ) : (
                      <>
                        {!r.mine && <button type="button" className="btn" onClick={() => vote(r.id, "still")}>{ct("cond.still")}</button>}
                        <button type="button" className="btn btn-quiet" onClick={() => vote(r.id, "gone")}>{ct("cond.gone")}</button>
                        {!r.mine && (
                          <button type="button" className="btn btn-quiet" aria-label={ct("report.conditionLabel")} onClick={() => (isSignedIn() ? setReporting(r.id) : setSheet("sign-in"))}>
                            <Icon id="i-flag" small />
                            {ct("report.button")}
                          </button>
                        )}
                      </>
                    )}
                  </div>
                )
              }
            />
          ))}
        </div>
      ) : (
        initial
      )}
      {sheet === "report" && (
        <ReportSheet
          slug={slug}
          trailName={trailName}
          waterPoints={waterPoints}
          onClose={() => setSheet(undefined)}
          onPosted={() => {
            setSheet(undefined);
            void refresh();
          }}
        />
      )}
      {reporting && <ReportItemSheet target={{ type: "condition", id: reporting }} onClose={() => setReporting(undefined)} />}
      {sheet === "sign-in" && <SignInSheet open reason="report" onClose={() => setSheet(undefined)} onSignedIn={() => setTimeout(() => setSheet("report"), 0)} />}
    </>
  );
}
