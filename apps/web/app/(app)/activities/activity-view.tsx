"use client";
import { type ApiActivityDetail, apiActivityDetailSchema } from "@trailaroo/core/api";
import { rt } from "@trailaroo/core/record-i18n";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { HikeMessage, LocalSummary, Summary } from "@/components/record/summary";
import { outbox } from "@/lib/outbox";
import { type QueuedChoice, queuedChoices } from "@/lib/recorder/gap-answers";
import { inLogbook, logbookAccount } from "@/lib/recorder/hike";
import { recorderDb } from "@/lib/recorder/recorder";
import { isSignedIn, onSessionChange } from "@/lib/signed-in";

type State = { kind: "loading" } | { kind: "local" } | { kind: "server"; activity: ApiActivityDetail; queued: QueuedChoice[] } | { kind: "missing" } | { kind: "offline" } | { kind: "failed" };

/** One hike from the logbook (/activities?id=…): this phone's copy when it has one (so it opens offline), else the account's. */
export function ActivityView() {
  const id = useSearchParams().get("id") ?? "";
  const [state, setState] = useState<State>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  // Signed in as someone else in this tab or another: whose hike this is is worked out again.
  useEffect(() => onSessionChange(() => setAttempt((n) => n + 1)), []);
  useEffect(() => {
    void attempt; // Try again (or a session change) asks again
    let live = true;
    setState({ kind: "loading" });
    void (async () => {
      if (!id) return live && setState({ kind: "missing" });
      const [r, me] = await Promise.all([recorderDb().recordings.get(id).catch(() => undefined), logbookAccount().catch(() => undefined)]);
      if (r && inLogbook(r, me)) return live && setState({ kind: "local" });
      if (r?.upload.deleted) return live && setState({ kind: "missing" }); // deleted here; the account may not know yet
      const waiting = async () => queuedChoices(await outbox().entries().catch(() => []), id, me);
      const queued = await waiting();
      let res: Response;
      try {
        res = await fetch(`/v1/activities/${encodeURIComponent(id)}`, { cache: "no-store" });
      } catch {
        return live && setState({ kind: "offline" });
      }
      // Only "not yours or not there" (or signed out) means it's missing; a server error is worth trying again.
      if (res.status === 404 || (res.status === 401 && !isSignedIn())) return live && setState({ kind: "missing" });
      const parsed = apiActivityDetailSchema.safeParse(res.ok ? await res.json().catch(() => undefined) : undefined);
      // One that went up meanwhile may be missing from this answer, and nobody was listening for its own: ask again.
      if (parsed.success && queued.length > 0) {
        const left = new Set((await waiting()).map((c) => c.key));
        if (queued.some((c) => !left.has(c.key))) return live && setAttempt((n) => n + 1);
      }
      if (live) setState(parsed.success ? { kind: "server", activity: parsed.data, queued } : { kind: "failed" });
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
