"use client";
import { type ApiActivity, apiActivitySchema } from "@trailaroo/core/api";
import { formatDistance } from "@trailaroo/core/client";
import { rt } from "@trailaroo/core/record-i18n";
import { presetFor, trackStats } from "@trailaroo/core/recording";
import { liveQuery } from "dexie";
import Link from "next/link";
import { useEffect, useState } from "react";
import type { Recording } from "@/lib/recorder/db";
import { dayText, durationText } from "@/lib/recorder/format";
import { goneFromAccount, inLogbook, type LocalEntry, type LogEntry, logbookAccount, mergeLogbook, needsLocalRow } from "@/lib/recorder/hike";
import { recorderDb, uploader } from "@/lib/recorder/recorder";
import { isSignedIn } from "@/lib/signed-in";

const listSchema = apiActivitySchema.array();

/**
 * The You page's logbook (docs/mockups/profile.html): the account's hikes and the ones on this phone not saved yet,
 * newest first. Loaded lazily, so the recorder, Dexie and the record strings stay out of the page's first load.
 */
export function Logbook() {
  const [rows, setRows] = useState<LogEntry[]>();
  const [failed, setFailed] = useState(false);
  const [unreadable, setUnreadable] = useState(false);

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
      const deleted = new Set(local.filter((r) => r.upload.deleted).map((r) => r.id));
      if (live) setRows(mergeLogbook(server, entries, deleted));
    };
    const unread = (e: unknown) => {
      console.error("logbook:", e);
      if (live) setUnreadable(true);
    };
    const finished = () => db.recordings.where("state").equals("finished").toArray();
    void (async () => {
      me = await logbookAccount().catch(() => undefined);
      if (isSignedIn()) {
        // Hikes already saved before the list is asked for are in it, unless they were deleted elsewhere.
        const savedBefore = new Set((await finished().catch(() => [])).filter((r) => r.upload.saved).map((r) => r.id));
        try {
          const res = await fetch("/v1/me/activities", { cache: "no-store" });
          if (!res.ok) throw new Error(String(res.status));
          server = listSchema.parse(await res.json());
          for (const id of goneFromAccount(local ?? (await finished()), savedBefore, server, me)) void uploader().missing(id).catch(console.error);
        } catch (e) {
          console.error("logbook:", e);
          if (live) setFailed(true);
        }
      }
      asked = true;
      await build().catch(unread);
    })();
    const sub = liveQuery(finished).subscribe({
      next: (rs) => {
        local = rs;
        void build().catch(unread);
      },
      error: (e) => {
        unread(e);
        local = [];
        void build().catch(console.error);
      },
    });
    return () => {
      live = false;
      sub.unsubscribe();
    };
  }, []);

  return (
    <section aria-labelledby="log-h">
      <h2 id="log-h">{rt("logbook.title")}</h2>
      {unreadable && <p className="notice" data-severity="danger">{rt("logbook.readFailed")}</p>}
      {failed && <p className="notice">{rt("logbook.loadFailed")}</p>}
      {!rows && !unreadable && <p className="meta" role="status">{rt("logbook.loading")}</p>}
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
                    <span className="end num"><span>{formatDistance(e.distanceM)}</span><span>{durationText(e.movingS)}</span></span>
                  </Link>
                </li>
              );
            })}
          </ul>
          <p className="meta log-note">{rt("logbook.note")}</p>
        </>
      )}
    </section>
  );
}
