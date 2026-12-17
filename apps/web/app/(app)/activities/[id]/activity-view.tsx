"use client";
import { type ApiActivityDetail, apiActivityDetailSchema } from "@trailaroo/core/api";
import { rt } from "@trailaroo/core/record-i18n";
import { useEffect, useState } from "react";
import { LocalSummary, Summary } from "@/components/record/summary";
import { inLogbook, logbookAccount } from "@/lib/recorder/hike";
import { recorderDb } from "@/lib/recorder/recorder";

type State = { kind: "loading" } | { kind: "local" } | { kind: "server"; activity: ApiActivityDetail } | { kind: "missing" } | { kind: "offline" };

/** One hike from the logbook: this phone's copy when it has one (so it opens offline), else the account's. */
export function ActivityView({ id }: { id: string }) {
  const [state, setState] = useState<State>({ kind: "loading" });
  useEffect(() => {
    let live = true;
    void (async () => {
      const [r, me] = await Promise.all([recorderDb().recordings.get(id).catch(() => undefined), logbookAccount()]);
      if (r && inLogbook(r, me)) return live && setState({ kind: "local" });
      if (r?.upload.deleted) return live && setState({ kind: "missing" }); // deleted here; the account may not know yet
      let res: Response;
      try {
        res = await fetch(`/v1/activities/${encodeURIComponent(id)}`, { cache: "no-store" });
      } catch {
        return live && setState({ kind: "offline" });
      }
      const parsed = apiActivityDetailSchema.safeParse(res.ok ? await res.json() : undefined);
      if (live) setState(parsed.success ? { kind: "server", activity: parsed.data } : { kind: "missing" });
    })();
    return () => {
      live = false;
    };
  }, [id]);

  if (state.kind === "local") return <LocalSummary id={id} />;
  if (state.kind === "server") return <Summary source={state} uploadState={{ saved: true, pending: 0, signedIn: true }} />;
  if (state.kind === "loading") return <p className="meta" role="status">{rt("summary.loading")}</p>;
  return (
    <>
      <h1>{rt("summary.title")}</h1>
      <p className="notice">{rt(state.kind === "offline" ? "summary.offline" : "summary.notFound")}</p>
    </>
  );
}
