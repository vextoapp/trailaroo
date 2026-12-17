"use client";
import { type ApiActivity, apiActivitySchema } from "@trailaroo/core/api";
import { formatDistance } from "@trailaroo/core/client";
import { rt } from "@trailaroo/core/record-i18n";
import { presetFor, trackStats } from "@trailaroo/core/recording";
import { liveQuery } from "dexie";
import Link from "next/link";
import { useEffect, useState } from "react";
import { outbox } from "@/lib/outbox";
import type { Recording } from "@/lib/recorder/db";
import { dayText, durationText } from "@/lib/recorder/format";
import { deletesWaiting, inLogbook, type LocalEntry, type LogEntry, logbookAccount, mergeLogbook, needsLocalRow } from "@/lib/recorder/hike";
import { recorderDb } from "@/lib/recorder/recorder";
import { isSignedIn } from "@/lib/signed-in";

const listSchema = apiActivitySchema.array();

/**
 * The You page's logbook (docs/mockups/profile.html): the account's hikes and the ones on this phone not saved yet,
 * newest first. Loaded lazily, so the recorder, Dexie and the record strings stay out of the page's first load.
 */
export function Logbook() {
  const [rows, setRows] = useState<LogEntry[]>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    const db = recorderDb();
    let server: ApiActivity[] = [];
    let local: Recording[] | undefined;
    let me: string | undefined;
    let asked = false;
    /** Distance and moving time worked out from a recording's points, kept while the recording doesn't change. */
    const worked = new Map<string, LocalEntry>();
    const entry = async (r: Recording): Promise<LocalEntry> => {
      const key = `${r.id}:${r.nextSeq}:${r.endedAt}:${JSON.stringify(r.gaps)}`;
      const done = worked.get(key);
      if (done) return { ...done, recording: r };
      const points = await db.points.where("recordingId").equals(r.id).sortBy("seq");
      const s = trackStats(points, { startedAt: r.startedAt, endedAt: r.endedAt ?? r.startedAt, pauses: r.pauses, autoPauses: r.autoPauses, gaps: r.gaps });
      const e = { recording: r, distanceM: s.distanceM + s.estimatedM, movingS: s.movingS };
      worked.set(key, e);
      return e;
    };
    const build = async () => {
      if (!asked || !local) return;
      const ids = new Set(server.map((a) => a.id));
      const mine = local.filter((r) => inLogbook(r, me) && needsLocalRow(r, ids));
      const entries = await Promise.all(mine.map(entry));
      if (live) setRows(mergeLogbook(server, entries));
    };
    void (async () => {
      me = await logbookAccount();
      if (isSignedIn()) {
        try {
          const res = await fetch("/v1/me/activities", { cache: "no-store" });
          if (!res.ok) throw new Error(String(res.status));
          const gone = deletesWaiting(await outbox().entries());
          server = listSchema.parse(await res.json()).filter((a) => !gone.has(a.id));
        } catch (e) {
          console.error("logbook:", e);
          if (live) setFailed(true);
        }
      }
      asked = true;
      await build();
    })();
    const sub = liveQuery(() => db.recordings.where("state").equals("finished").toArray()).subscribe({
      next: (rs) => {
        local = rs;
        void build().catch(console.error);
      },
      error: console.error,
    });
    return () => {
      live = false;
      sub.unsubscribe();
    };
  }, []);

  return (
    <section aria-labelledby="log-h">
      <h2 id="log-h">{rt("logbook.title")}</h2>
      {failed && <p className="notice">{rt("logbook.loadFailed")}</p>}
      {!rows && <p className="meta" aria-busy="true">…</p>}
      {rows?.length === 0 && <p className="meta">{rt("logbook.empty")}</p>}
      {rows && rows.length > 0 && (
        <>
          <ul className="rows">
            {rows.map((e) => {
              const family = presetFor(e.activity).family;
              const activity = rt(`record.activity.${e.activity}`);
              const title = e.name || e.trailName;
              return (
                <li key={e.id}>
                  <Link className="row" href={`/activities/${e.id}`} prefetch={false}>
                    <span className="family" data-family={family}><svg aria-hidden="true"><use href={`/icons.svg#f-${family}`} /></svg></span>
                    <span className="grow">
                      <strong>{title ?? activity}</strong>
                      <span className="meta">{title ? rt("logbook.meta", { activity, day: dayText(e.startedAt) }) : dayText(e.startedAt)}</span>
                      {e.onPhone && <span className="tag">{rt("logbook.onPhone")}</span>}
                    </span>
                    <span className="end num">{formatDistance(e.distanceM)}<br />{durationText(e.movingS)}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
          <p className="meta" style={{ marginTop: "var(--space-2)" }}>{rt("logbook.note")}</p>
        </>
      )}
    </section>
  );
}
