"use client";
import type { ApiActivityDetail } from "@trailaroo/core/api";
import { DEFAULT_LOCALE, distanceM, formatClimb, formatDistance, resampleProfile } from "@trailaroo/core/client";
import { rt } from "@trailaroo/core/record-i18n";
import { ACTIVITIES, type Activity, estimatedM, type Point, pieces, presetFor, type RecordFamily, type Span, splits } from "@trailaroo/core/recording";
import { liveQuery } from "dexie";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, useEffect, useId, useMemo, useRef, useState } from "react";
import { ElevationProfile } from "@/components/elevation-profile";
import { Sheet } from "@/components/explore/sheet";
import { Icon } from "@/components/icon";
import { NoMap } from "@/components/no-map";
import { signedInAccount } from "@/lib/account";
import { outbox } from "@/lib/outbox";
import type { Recording } from "@/lib/recorder/db";
import { dayText, durationText, paceText, speedText, timeText } from "@/lib/recorder/format";
import type { QueuedChoice } from "@/lib/recorder/gap-answers";
import { localHike, serverHike } from "@/lib/recorder/hike";
import { recorder, recorderDb, uploader } from "@/lib/recorder/recorder";
import { trackLines } from "@/lib/recorder/track-lines";
import { piecesLeft } from "@/lib/recorder/upload";
import { isSignedIn } from "@/lib/signed-in";
import { GapRepairChips, useGapRepair } from "./gap-repair";
import { SplitsTable } from "./splits-table";
import { useRecordMap } from "./use-record-map";

const FAMILIES: RecordFamily[] = ["foot", "technical", "bike", "vehicle", "snow", "water"];

type Source = { kind: "local"; recording: Recording; points: Point[] } | { kind: "server"; activity: ApiActivityDetail; /** Gap choices still on their way to the account. */ queued: QueuedChoice[] };
type UploadState = { saved: boolean; pending: number; signedIn: boolean; /** The API refused it as invalid: it stays on this phone. */ refused?: boolean };
const list = new Intl.ListFormat(DEFAULT_LOCALE, { type: "unit", style: "short" });

/** The elevation profile's heights along the recorded distance (never across a pause or a gap), when the track has heights. */
function profileOf(points: Point[], breaks: Span[]) {
  const samples: { distM: number; elevM: number }[] = [];
  let run = 0;
  for (const piece of pieces(points, breaks)) {
    piece.forEach((p, i) => {
      const prev = piece[i - 1];
      if (prev) run += distanceM([prev.lon, prev.lat], [p.lon, p.lat]);
      if (p.ele !== null) samples.push({ distM: run, elevM: p.ele });
    });
  }
  if (samples.length < 2 || run === 0) return undefined;
  // Over the whole recorded length, like the axis and the map cursor, even where the last stretch has no heights.
  return { profile: resampleProfile(samples, undefined, run), lengthM: run };
}

/** "2 gaps", or "2 gaps, 0.4 km estimated" once any is filled. */
function gapCount(n: number, addedM: number): string {
  const count = n === 1 ? rt("summary.gaps.count.one") : rt("summary.gaps.count.many", { n });
  return addedM > 0 ? rt("summary.gaps.estimated", { count, distance: formatDistance(addedM) }) : count;
}

/**
 * Whether the hike is saved. The visible line counts the pieces down; the one live region (visually hidden) changes
 * only when the state does (uploading, saved, signed out), so a screen reader hears the start and "Saved", not every piece.
 */
function SaveStatus({ s }: { s: UploadState }) {
  const state = s.saved ? "saved" : s.refused ? "refused" : s.signedIn ? "uploading" : "signedOut";
  const n = Math.max(1, s.pending);
  const text = state === "saved" ? rt("summary.saved") : state === "refused" ? rt("summary.refused") : state === "signedOut" ? rt("summary.signedOut") : n === 1 ? rt("summary.uploading.one") : rt("summary.uploading.many", { n });
  // Set after the first paint (so the start is announced too), then again only when the state changes.
  const [announced, setAnnounced] = useState("");
  // biome-ignore lint/correctness/useExhaustiveDependencies: on purpose, only a change of state is announced, not the count
  useEffect(() => setAnnounced(text), [state]);
  return (
    <div className="save-status">
      <p className="visually-hidden" role="status">{announced}</p>
      {state === "signedOut" ? (
        <>
          <p className="status-line" data-state="pending"><Icon small id="i-alert" />{text}</p>
          <p className="meta">{rt("summary.signedOut.body")} <Link href="/you" prefetch={false}>{rt("summary.signIn")}</Link></p>
        </>
      ) : state === "refused" ? (
        <p className="status-line" data-state="removed"><Icon small id="i-alert" />{text}</p>
      ) : (
        <p className="status-line" data-state={state === "saved" ? "live" : "pending"}><Icon small id={state === "saved" ? "i-check" : "i-clock"} />{text}</p>
      )}
    </div>
  );
}

/**
 * A finished hike (docs/mockups/summary.html): whether it's saved, its numbers, map, gaps, elevation and splits, its
 * name, type and note to change, the GPX and FIT downloads, and Delete. From the phone's copy or the account's.
 */
export function Summary({ source, uploadState, onRecordAnother }: { source: Source; uploadState: UploadState; /** On the record screen after Finish. */ onRecordAnother?: () => void }) {
  const router = useRouter();
  const loaded = useMemo(() => (source.kind === "local" ? localHike(source.recording, source.points) : serverHike(source.activity)), [source]);
  const { id } = loaded;
  const map = useRecordMap(loaded.points.length > 1); // fewer draw no map
  const repair = useGapRepair(source);
  const { answer } = repair;
  // The same points as loaded, so the map stays where the hiker left it.
  const hike = useMemo(() => (source.kind === "server" && answer ? { ...serverHike({ ...source.activity, ...answer }), points: loaded.points } : loaded), [source, answer, loaded]);
  const stats = { ...hike.stats, estimatedM: estimatedM(repair.gaps) };
  const breaks = useMemo(() => [...hike.pauses, ...hike.gaps], [hike]);
  const lines = useMemo(() => trackLines(hike.points, breaks), [hike, breaks]);
  const elevation = useMemo(() => profileOf(hike.points, breaks), [hike, breaks]);
  const kms = useMemo(() => splits(hike.points, breaks), [hike, breaks]);
  const pace = presetFor(hike.activity).mainStat === "pace";

  const [name, setName] = useState(hike.name);
  const [activity, setActivity] = useState<Activity>(hike.activity);
  const [note, setNote] = useState(hike.note);
  const [edit, setEdit] = useState<"saving" | "saved" | "failed">();
  // A field changed again after a save: "Changes saved" (or the failure) no longer describes what's in the form.
  // `revision` counts changes, so a save that finishes after another change doesn't say the newer values were saved.
  const revision = useRef(0);
  const changed = () => {
    revision.current++;
    setEdit((e) => (e === "saving" ? e : undefined));
  };
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState<"busy" | "failed">();
  const ids = { name: useId(), type: useId(), note: useId(), unsaved: useId() };
  // Shown in place of the live screen after Finish, the old focus is gone: start a screen reader at the heading.
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (document.activeElement === document.body) heading.current?.focus();
  }, []);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setEdit("saving");
    const asOf = revision.current;
    const change = { name: name.trim(), activity, note: note.trim() };
    const done = (result: "saved" | "failed") => setEdit(revision.current === asOf ? result : undefined);
    try {
      if (source.kind === "local") await uploader().edited(await recorder().update(id, change));
      else {
        // Only in the account: queued for this account, so it waits (rather than being refused) while anyone else is signed in here.
        const owner = await signedInAccount();
        if (!owner) throw new Error("can't tell whose hike this is");
        await outbox().enqueue({ method: "PATCH", path: `/v1/activities/${id}`, body: change, owner });
      }
      done("saved");
    } catch (err) {
      console.error(err);
      done("failed");
    }
  };
  const remove = async () => {
    setDeleting("busy");
    try {
      await uploader().removed(id, source.kind === "server" ? source.activity : undefined);
      router.replace("/you");
    } catch (err) {
      console.error(err);
      setDeleting("failed");
    }
  };

  const total = stats.distanceM + stats.estimatedM;
  const pausedS = Math.max(0, stats.durationS - stats.movingS);
  const gapS = hike.gaps.reduce((sum, g) => sum + Math.max(0, g.to - g.from), 0) / 1000;
  const timeMeta = list.format([pausedS >= 30 && rt("summary.stat.time.paused", { duration: durationText(pausedS) }), gapS >= 30 && rt("summary.stat.time.gaps", { duration: durationText(gapS) })].filter((m) => m !== false));
  const sPerKm = total > 0 && stats.movingS > 0 ? (stats.movingS / total) * 1000 : null;
  const climbMeta = rt(hike.climbSource === "terrain" ? "summary.climb.terrain" : "summary.climb.gps");
  const [creditBefore, creditAfter] = rt("credit.elevation").split("{mapterhorn}");

  return (
    <div className="summary">
      <div className="head-row">
        <Link className="btn btn-icon" href="/you" prefetch={false} aria-label={rt("summary.back")}><Icon id="i-back" /></Link>
        <div>
          <h1 tabIndex={-1} ref={heading}>{rt("summary.title")}</h1>
          <p className="meta">{rt("summary.when", { day: dayText(hike.startedAt), from: timeText(hike.startedAt), to: timeText(hike.endedAt) })}</p>
        </div>
      </div>

      {onRecordAnother && (
        <div className="actions from-record">
          <button type="button" className="btn btn-primary" onClick={onRecordAnother}><Icon small id="i-record" />{rt("summary.recordAnother")}</button>
        </div>
      )}

      <div className="sum">
        <div className="wide">
          <SaveStatus s={uploadState} />
          <p className="privacy"><Icon small id="i-lock" /><strong>{rt("summary.private")}</strong></p>
        </div>

        <section aria-labelledby="stats-h">
          <h2 id="stats-h" className="visually-hidden">{rt("summary.numbers")}</h2>
          <div className="stats big-stats">
            <div className="stat"><span className="value">{durationText(stats.durationS)}</span><span className="label">{rt("summary.stat.time")}</span>{timeMeta && <span className="meta">{timeMeta}</span>}</div>
            <div className="stat"><span className="value">{durationText(stats.movingS)}</span><span className="label">{rt("summary.stat.moving")}</span><span className="meta">{rt("summary.stat.moving.meta")}</span></div>
            <div className="stat"><span className="value">{formatDistance(total)}</span><span className="label">{rt("summary.stat.distance")}</span>{stats.estimatedM > 0 && <span className="meta">{rt("summary.stat.distance.estimated")}</span>}</div>
            <div className="stat"><span className="value">{pace ? paceText(sPerKm) : speedText(sPerKm)}</span><span className="label">{rt(pace ? "summary.stat.pace" : "summary.stat.speed")}</span><span className="meta">{rt("summary.stat.speed.meta")}</span></div>
            <div className="stat"><span className="value">{formatClimb(stats.gainM)}</span><span className="label">{rt("summary.stat.climb")}</span><span className="meta">{climbMeta}</span></div>
            <div className="stat"><span className="value">{formatClimb(stats.lossM)}</span><span className="label">{rt("summary.stat.descent")}</span><span className="meta">{climbMeta}</span></div>
          </div>
          {stats.estimatedM > 0 && (
            <div className="split-dist">
              <p><strong>{rt("summary.recorded", { distance: formatDistance(stats.distanceM) })}</strong> <span className="meta">{rt("summary.recorded.meta")}</span></p>
              <p><strong>{rt("summary.estimated", { distance: formatDistance(stats.estimatedM) })}</strong> <span className="meta">{rt("summary.estimated.meta")}</span></p>
            </div>
          )}
          <p className="meta">{rt(hike.climbSource === "terrain" ? "summary.climb.terrainNote" : "summary.climb.gpsNote")}</p>
          {hike.climbSource === "terrain" && (
            <p className="meta">
              {creditBefore}<a href="https://mapterhorn.com/attribution">Mapterhorn</a>{creditAfter}
            </p>
          )}
        </section>

        {hike.points.length > 1 && (
          <section aria-labelledby="map-h">
            <h2 id="map-h" className="visually-hidden">{rt("summary.map")}</h2>
            <div className="map live-map summary-map">
              {map.why && <NoMap why={map.why} onAgain={map.again} />}
              {map.Shown && <map.Shown trail={repair.trail} points={hike.points} pauses={hike.pauses} gaps={repair.gaps} followMe={false} fit label={rt("summary.map.label")} onCannot={map.onCannot} />}
            </div>
          </section>
        )}

        {hike.gaps.length > 0 && (
          <section aria-labelledby="gaps-h" className="wide">
            <div className="section-head">
              <h2 id="gaps-h">{rt("summary.gaps")}</h2>
              <span className="meta">{gapCount(repair.gaps.length, stats.estimatedM)}</span>
            </div>
            <p className="meta">{rt("summary.gaps.body")}</p>
            <ul className="rows">
              {repair.gaps.map((g, i) => (
                <li key={g.from}>
                  <div className="gap-item">
                    <p>
                      <strong>{rt("summary.gap", { n: i + 1 })}</strong>{" "}
                      <span className="meta">{rt("summary.gap.meta", { from: timeText(g.from), to: timeText(g.to), duration: durationText((g.to - g.from) / 1000), distance: formatDistance(distanceM(g.fromAt, g.toAt)) })}</span>
                    </p>
                    <GapRepairChips gap={g} n={i + 1} trail={repair.trail} onChoose={(c) => void repair.choose(g.from, c)} />
                  </div>
                </li>
              ))}
            </ul>
            <p className="meta">{rt("gap.estimated")}</p>
            {repair.failed && <p className="notice" data-severity="danger" role="alert">{rt("gap.failed")}</p>}
          </section>
        )}

        {elevation && (
          <section className="elev wide" aria-labelledby="elev-h">
            <h2 id="elev-h" className="visually-hidden">{rt("summary.elevation")}</h2>
            <ElevationProfile profile={elevation.profile} lengthM={elevation.lengthM} lines={lines} />
          </section>
        )}

        {kms.length > 0 && (
          <section aria-labelledby="splits-h" className="wide">
            <h2 id="splits-h">{rt("summary.splits")}</h2>
            <SplitsTable splits={kms} />
          </section>
        )}

        <section aria-labelledby="edit-h">
          <h2 id="edit-h">{rt("summary.details")}</h2>
          <form className="sheet-body details-form" onSubmit={(e) => void save(e)}>
            <label className="field" htmlFor={ids.name}>
              <span>{rt("summary.name")}</span>
              <input id={ids.name} name="name" type="text" autoComplete="off" maxLength={80} value={name} placeholder={hike.trailName ?? rt(`record.activity.${activity}`)} onChange={(e) => { setName(e.target.value); changed(); }} />
            </label>
            <label className="field" htmlFor={ids.type}>
              <span>{rt("summary.type")}</span>
              <select id={ids.type} name="activity" value={activity} onChange={(e) => { setActivity(e.target.value as Activity); changed(); }}>
                {FAMILIES.map((f) => (
                  <optgroup key={f} label={rt(`record.family.${f}`)}>
                    {ACTIVITIES.filter((a) => presetFor(a).family === f).map((a) => <option key={a} value={a}>{rt(`record.activity.${a}`)}</option>)}
                  </optgroup>
                ))}
              </select>
            </label>
            <label className="field" htmlFor={ids.note}>
              <span>{rt("summary.note")} <span className="meta">{rt("summary.optional")}</span></span>
              <textarea id={ids.note} name="note" autoComplete="off" maxLength={2000} value={note} onChange={(e) => { setNote(e.target.value); changed(); }} />
            </label>
            <div className="actions">
              <button type="submit" className="btn btn-primary" disabled={edit === "saving"}>{rt("summary.saveChanges")}</button>
              <p className="status-line" data-state={edit === "failed" ? "removed" : "live"} role="status">
                {edit === "saved" && rt("summary.changesSaved")}
                {edit === "failed" && rt("summary.changesFailed")}
              </p>
            </div>
          </form>
        </section>

        <section aria-labelledby="out-h">
          <h2 id="out-h">{rt("summary.copy")}</h2>
          <div className="downloads">
            {uploadState.saved ? (
              <>
                <a className="btn" href={`/v1/activities/${id}/gpx`} download><Icon small id="i-download" />{rt("summary.gpx")}</a>
                <a className="btn" href={`/v1/activities/${id}/fit`} download><Icon small id="i-download" />{rt("summary.fit")}</a>
              </>
            ) : (
              <>
                <button type="button" className="btn" disabled aria-describedby={ids.unsaved}><Icon small id="i-download" />{rt("summary.gpx")}</button>
                <button type="button" className="btn" disabled aria-describedby={ids.unsaved}><Icon small id="i-download" />{rt("summary.fit")}</button>
              </>
            )}
          </div>
          {!uploadState.saved && <p className="meta" id={ids.unsaved}>{rt("summary.copy.unsaved")}</p>}
          <p className="meta">{rt("summary.copy.body")}</p>
          <div className="actions delete-actions">
            <button type="button" className="btn btn-danger" onClick={() => { setDeleting(undefined); setConfirming(true); }}>{rt("summary.delete")}</button>
          </div>
        </section>
      </div>

      <Sheet
        open={confirming}
        busy={deleting === "busy"}
        onClose={() => setConfirming(false)}
        title={rt("summary.delete.title")}
        foot={
          <>
            <button type="button" className="btn" disabled={deleting === "busy"} onClick={() => setConfirming(false)}>{rt("summary.delete.keep")}</button>
            <button type="button" className="btn btn-danger" disabled={deleting === "busy"} onClick={() => void remove()}>{rt("summary.delete.confirm")}</button>
          </>
        }
      >
        <p>{rt("summary.delete.body")}</p>
        <p className="meta">{rt("summary.delete.note")}</p>
        {deleting === "failed" && <p className="notice" data-severity="danger" role="alert">{rt("summary.delete.failed")}</p>}
      </Sheet>
    </div>
  );
}

/**
 * The page's heading and a message in place of a hike (loading, not found, can't be read or loaded), with a way back to
 * the logbook and, where trying again could help, Try again (docs/mockups/summary.html).
 */
export function HikeMessage({ text, loading, danger, onRetry }: { text: string; loading?: boolean; danger?: boolean; onRetry?: () => void }) {
  return (
    <>
      <h1>{rt("summary.title")}</h1>
      {loading ? (
        <p className="meta" role="status">{text}</p>
      ) : (
        <>
          <p className="notice" data-severity={danger ? "danger" : undefined} role="status">{text}</p>
          <div className="actions">
            {onRetry && <button type="button" className="btn btn-primary" onClick={onRetry}>{rt("record.tryAgain")}</button>}
            <Link className={onRetry ? "btn btn-quiet" : "btn"} href="/you" prefetch={false}>{rt("summary.back")}</Link>
          </div>
        </>
      )}
    </>
  );
}

/**
 * The summary of a hike on this phone. It follows the phone's copy as it changes (the upload going up, an edit), so
 * "Uploading N pieces" counts down to "Saved to your account" by itself. N is the requests still to send (piecesLeft).
 */
export function LocalSummary({ id, onRecordAnother }: { id: string; onRecordAnother?: () => void }) {
  const [recording, setRecording] = useState<Recording | null>();
  const [points, setPoints] = useState<Point[]>();
  const [unreadable, setUnreadable] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    void attempt; // Try again reads the phone's copy again
    setUnreadable(false);
    const failed = (e: unknown) => {
      console.error(e);
      setUnreadable(true);
    };
    const db = recorderDb();
    const sub = liveQuery(() => db.recordings.get(id)).subscribe({ next: (r) => setRecording(r ?? null), error: failed });
    recorder().points(id).then(setPoints, failed);
    return () => sub.unsubscribe();
  }, [id, attempt]);
  const source = useMemo(() => (recording && points ? ({ kind: "local", recording, points } as const) : undefined), [recording, points]);
  if (unreadable) return <HikeMessage text={rt("summary.readFailed")} danger onRetry={() => setAttempt((n) => n + 1)} />;
  // Deleted in the account from elsewhere (its points have gone from the phone too), or deleted here.
  if (recording === null || recording?.upload.gone) return <HikeMessage text={rt("summary.notFound")} />;
  if (!source || !recording) return <HikeMessage text={rt("summary.loading")} loading />;
  return <Summary source={source} uploadState={{ saved: recording.upload.saved, pending: piecesLeft(recording), signedIn: isSignedIn(), refused: !!recording.upload.refused }} onRecordAnother={onRecordAnother} />;
}
