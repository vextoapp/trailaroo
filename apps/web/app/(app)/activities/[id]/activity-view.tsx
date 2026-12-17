"use client";
import { type ApiActivityDetail, apiActivityDetailSchema } from "@trailaroo/core/api";
import { rt } from "@trailaroo/core/record-i18n";
import { useEffect, useState } from "react";
import { HikeMessage, LocalSummary, Summary } from "@/components/record/summary";
import { inLogbook, logbookAccount } from "@/lib/recorder/hike";
import { recorderDb } from "@/lib/recorder/recorder";
import { isSignedIn } from "@/lib/signed-in";

type State = { kind: "loading" } | { kind: "local" } | { kind: "server"; activity: ApiActivityDetail } | { kind: "missing" } | { kind: "offline" } | { kind: "failed" };

/** One hike from the logbook: this phone's copy when it has one (so it opens offline), else the account's. */
export function ActivityView({ id }: { id: string }) {
  const [state, setState] = useState<State>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    void attempt; // Try again asks again
    let live = true;
    setState({ kind: "loading" });
    void (async () => {
      const [r, me] = await Promise.all([recorderDb().recordings.get(id).catch(() => undefined), logbookAccount().catch(() => undefined)]);
      if (r && inLogbook(r, me)) return live && setState({ kind: "local" });
      if (r?.upload.deleted) return live && setState({ kind: "missing" }); // deleted here; the account may not know yet
      let res: Response;
      try {
        res = await fetch(`/v1/activities/${encodeURIComponent(id)}`, { cache: "no-store" });
      } catch {
        return live && setState({ kind: "offline" });
      }
      // Only "not yours or not there" (or signed out) means it's missing; a server error is worth trying again.
      if (res.status === 404 || (res.status === 401 && !isSignedIn())) return live && setState({ kind: "missing" });
      const parsed = apiActivityDetailSchema.safeParse(res.ok ? await res.json().catch(() => undefined) : undefined);
      if (live) setState(parsed.success ? { kind: "server", activity: parsed.data } : { kind: "failed" });
    })();
    return () => {
      live = false;
    };
  }, [id, attempt]);

  const retry = () => setAttempt((n) => n + 1);
  if (state.kind === "local") return <LocalSummary id={id} />;
  if (state.kind === "server") return <Summary source={state} uploadState={{ saved: true, pending: 0, signedIn: true }} />;
  if (state.kind === "loading") return <HikeMessage text={rt("summary.loading")} loading />;
  if (state.kind === "missing") return <HikeMessage text={rt("summary.notFound")} />;
  return <HikeMessage text={rt(state.kind === "offline" ? "summary.offline" : "summary.loadFailed")} danger={state.kind === "failed"} onRetry={retry} />;
}
