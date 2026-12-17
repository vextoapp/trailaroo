// The recorder: turns GPS fixes into a recording on the phone. It must never lose a hiker's track, so every kept
// fix is written to IndexedDB (with its seq, in one transaction with the recording's nextSeq) before anything else
// hears about it; a reload resumes the open recording with a gap for the time away; and a Web Lock lets only one
// tab record at a time. Load only from lazy chunks: Dexie stays out of first-load JS.
import type { Position } from "@trailaroo/core/client";
import type { FollowTrail } from "@trailaroo/core/navigation";
import {
  type Activity,
  type AutoPauseState,
  autoPause,
  type FilterState,
  type Fix,
  filterFix,
  isGap,
  type Point,
  presetFor,
  type Span,
  type TrackStats,
  trackStats,
} from "@trailaroo/core/recording";
import Dexie from "dexie";
import { v7 as uuidv7 } from "uuid";
import { browserLocation, type LocationError, type LocationSource } from "../location";
import { openRecorderDb, type RecorderDb, type Recording, type Waypoint } from "./db";

export type LiveSnapshot = {
  recording: Recording | undefined;
  lastFix?: Fix;
  stats?: TrackStats;
  /** When `stats` were worked out (the moving clock carries on from there). */
  statsAt: number;
  autoPaused: boolean;
  elsewhere: boolean;
  storageFull: boolean;
  /** Why GPS stopped, until the next kept fix. */
  gpsError?: LocationError["reason"];
  /** The last point couldn't be saved (not for lack of space). */
  writeFailed: boolean;
};
export type RecorderEvent = { type: "point"; recording: Recording; point: Point } | { type: "started" | "finished"; recording: Recording };

/** Runs `fn` while holding the named lock, if it's free now. Resolves false at once if another holder has it. */
type Lock = (name: string, fn: () => Promise<void>) => Promise<boolean>;
const LOCK_NAME = "trailaroo-recorder";
/** Stats cover every point, so while recording they're recomputed at most this often (and at every command). */
const STATS_EVERY_MS = 5000;
/** After this many failed point writes in a row the recorder stops, rather than look live while keeping nothing. */
const MAX_WRITE_FAILURES = 3;
/** Recording, not paused, and no fix kept for this long: GPS is lost (the browser's own timeout errors are dropped, so this is how it shows). */
const SIGNAL_LOST_MS = 30_000;
const SIGNAL_CHECK_MS = 5000;

/** Web Locks, shared by every tab of the app. A browser without them records anyway (no second tab to guard against). */
const webLock: Lock = async (name, fn) => {
  if (typeof navigator === "undefined" || !navigator.locks) return fn().then(() => true);
  return await navigator.locks.request(name, { ifAvailable: true }, async (held) => {
    if (!held) return false; // another tab is recording
    await fn();
    return true;
  });
};

/** Dexie may hand the QuotaExceededError over as the inner error of an AbortError. */
const isQuota = (e: unknown) => {
  const err = e as { name?: string; inner?: { name?: string } } | null;
  return err?.name === "QuotaExceededError" || err?.inner?.name === "QuotaExceededError";
};

const at = (p: { lon: number; lat: number }): Position => [p.lon, p.lat];
const isOpen = (r: Recording | undefined): r is Recording => r !== undefined && r.state !== "finished";
/** A copy of `spans` with the last one ending at `to`. */
const endLast = <S extends Span>(spans: S[], to: number): S[] => spans.map((s, i) => (i === spans.length - 1 ? { ...s, to } : s));

export function createRecorder({ db, source, now = Date.now, lock = webLock }: { db: RecorderDb; source: LocationSource; now?: () => number; lock?: Lock }) {
  let rec: Recording | undefined;
  let pts: Point[] = [];
  let lastFix: Fix | undefined;
  let filter: FilterState = { started: false, sinceKept: 0 };
  let auto: AutoPauseState = { paused: false };
  /** The last gap waits for its end position: the first fix after a reload or a hidden page. */
  let gapOpen = false;
  let elsewhere = false;
  let storageFull = false;
  let gpsError: LocationError["reason"] | undefined;
  let writeFailures = 0;
  let stats: TrackStats | undefined;
  let statsAt = Number.NEGATIVE_INFINITY;
  let stopWatch: (() => void) | undefined;
  let signalTimer: ReturnType<typeof setInterval> | undefined;
  /** When the watch last gave us a kept fix (or when it started or the recording was last un-paused). */
  let lastKeptAt = 0;
  let release: (() => void) | undefined;
  const subs = new Set<(s: LiveSnapshot) => void>();
  const listeners = new Set<(e: RecorderEvent) => void>();

  // Fixes and commands run one at a time, in order, so two writes can never take the same seq.
  let chain: Promise<unknown> = Promise.resolve();
  function serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = chain.then(fn);
    chain = run.catch(() => {});
    return run;
  }

  function refreshStats(force: boolean) {
    const r = rec;
    const t = now();
    if (!r) stats = undefined;
    else if (force || t - statsAt >= STATS_EVERY_MS) {
      const end = r.endedAt ?? t;
      const pauses = r.state === "paused" ? endLast(r.pauses, end) : r.pauses;
      stats = trackStats(pts, { startedAt: r.startedAt, endedAt: end, pauses, autoPauses: r.autoPauses, gaps: r.gaps });
      statsAt = t;
    }
  }
  const snapshot = (): LiveSnapshot => ({ recording: rec, lastFix, stats, statsAt, autoPaused: auto.paused, elsewhere, storageFull, gpsError, writeFailed: writeFailures > 0 });
  /** Tells subscribers. `force` recomputes the stats now; a new fix alone recomputes them at most every 5 s. */
  const publish = (force = true) => {
    refreshStats(force);
    const s = snapshot();
    for (const l of subs) l(s);
  };
  const tell = (e: RecorderEvent) => {
    for (const l of listeners) l(e);
  };

  /** Takes the one-tab lock and holds it until `letGo`. */
  function acquire(): Promise<boolean> {
    if (release) return Promise.resolve(true);
    return new Promise((resolve) => {
      lock(LOCK_NAME, () => new Promise<void>((done) => {
        release = done;
        resolve(true);
      })).then(
        (ok) => !ok && resolve(false),
        () => resolve(false),
      );
    });
  }
  const letGo = () => {
    release?.();
    release = undefined;
  };

  function watchGps() {
    stopGps();
    filter = { started: false, sinceKept: 0 };
    auto = { paused: false };
    lastKeptAt = now();
    signalTimer = setInterval(() => void serial(checkSignal), SIGNAL_CHECK_MS);
    stopWatch = source.watch(
      (f) => void serial(() => onFix(f)).catch((e) => console.error(e)),
      // In order with the fixes. The watch carries on; the time without fixes becomes a gap by the usual rules.
      (e) =>
        void serial(async () => {
          gpsError = e.reason;
          publish(false);
        }),
    );
  }
  /** No kept fix for 30 s while recording (not paused by hand or by auto-pause): say GPS is lost, until the next kept fix. */
  async function checkSignal() {
    if (!isOpen(rec) || rec.state !== "recording" || auto.paused || elsewhere || storageFull || gpsError !== undefined) return;
    if (now() - lastKeptAt < SIGNAL_LOST_MS) return;
    gpsError = "unavailable";
    publish(false);
  }
  function stopGps() {
    clearInterval(signalTimer);
    signalTimer = undefined;
    stopWatch?.();
    stopWatch = undefined;
  }

  async function save(next: Recording) {
    await db.recordings.put(next);
    rec = next;
  }
  /** Whether this tab holds the lock and is recording `id` (or the open recording) itself. */
  const owns = (id = rec?.id) => isOpen(rec) && rec.id === id && !elsewhere && release !== undefined;

  const findOpen = () => db.recordings.where("state").anyOf("recording", "paused").first();
  const loadPoints = async (id: string): Promise<Point[]> =>
    (await db.points.where("[recordingId+seq]").between([id, Dexie.minKey], [id, Dexie.maxKey]).toArray()).map(({ recordingId: _, ...p }) => p);

  /**
   * Adds a gap from the last stored point to `to` (or stretches the one still open), ending where it began until a
   * fix says otherwise. `opened` is false when there's no point to start it from.
   */
  function withOpenGap(r: Recording, lastPt: Point | undefined, to: number): { next: Recording; opened: boolean } {
    if (r.lastFixAt === undefined || !lastPt) return { next: r, opened: false };
    const g = r.gaps.at(-1);
    const gaps = g && g.from === r.lastFixAt ? [...r.gaps.slice(0, -1), { ...g, to }] : [...r.gaps, { from: r.lastFixAt, to, fromAt: at(lastPt), toAt: at(lastPt) }];
    return { next: { ...r, gaps }, opened: true };
  }

  async function onFix(f: Fix) {
    if (!isOpen(rec) || elsewhere || storageFull) return;
    const r = rec;
    const preset = presetFor(r.activity);
    const kept = filterFix(filter, f, preset, r.batterySaver);
    if (!kept.keep) {
      filter = kept.state;
      return;
    }
    const prev = lastFix;
    lastKeptAt = f.t;
    if (r.state === "paused") {
      // Shown, not stored.
      filter = kept.state;
      lastFix = f;
      gpsError = undefined;
      return publish(false);
    }

    let gaps = r.gaps;
    const lastPt = pts.at(-1);
    const g = gaps.at(-1);
    if (gapOpen && g) gaps = [...gaps.slice(0, -1), { ...g, to: f.t, toAt: at(f) }];
    else if (r.lastFixAt !== undefined && lastPt) {
      // Time paused by hand isn't a gap: count from when recording carried on.
      const from = Math.max(r.lastFixAt, r.pauses.at(-1)?.to ?? 0);
      if (isGap(from, f.t)) gaps = [...gaps, { from, to: f.t, fromAt: at(lastPt), toAt: at(f) }];
    }

    // An auto-pause counts from when the person slowed down, and ends at the first fix above the speed.
    const nextAuto = autoPause(auto, f, prev, r.autoPauseOn ? preset.autoPauseKmh : null);
    let autoPauses = r.autoPauses;
    if (nextAuto.paused && !auto.paused) autoPauses = [...autoPauses, { from: nextAuto.slowSince ?? f.t, to: f.t }];
    else if (auto.paused) autoPauses = endLast(autoPauses, f.t);

    const point: Point = { seq: r.nextSeq, t: f.t, lon: f.lon, lat: f.lat, ele: f.ele, accuracy: f.accuracy, speed: f.speed };
    const next: Recording = { ...r, nextSeq: r.nextSeq + 1, lastFixAt: f.t, gaps, autoPauses };
    try {
      await db.transaction("rw", db.points, db.recordings, async () => {
        await db.points.add({ ...point, recordingId: r.id });
        await db.recordings.put(next);
      });
    } catch (e) {
      // Nothing moves on: the fix isn't shown, the filter doesn't count it, and the seq stays free.
      if (isQuota(e)) storageFull = true;
      else {
        console.error(e);
        writeFailures++;
      }
      if (storageFull || writeFailures >= MAX_WRITE_FAILURES) stopGps();
      return publish();
    }
    rec = next;
    pts.push(point);
    filter = kept.state;
    lastFix = f;
    auto = nextAuto;
    gapOpen = false;
    gpsError = undefined;
    writeFailures = 0;
    publish(false);
    tell({ type: "point", recording: next, point });
  }

  async function resumeFrom(open: Recording, t: number): Promise<Recording> {
    if (!(await acquire())) {
      rec = open;
      elsewhere = true;
      publish();
      return open;
    }
    let loaded: Point[];
    let gap: { next: Recording; opened: boolean };
    try {
      loaded = await loadPoints(open.id);
      const base: Recording = { ...open, hiddenSince: undefined };
      gap = open.state === "recording" ? withOpenGap(base, loaded.at(-1), t) : { next: base, opened: false };
      await db.recordings.put(gap.next);
    } catch (e) {
      letGo(); // a later resume() tries again
      throw e;
    }
    rec = gap.next;
    pts = loaded;
    gapOpen = gap.opened;
    elsewhere = false;
    storageFull = false;
    writeFailures = 0;
    lastFix = undefined;
    watchGps();
    publish();
    return rec;
  }

  return {
    /** On load: finds the unfinished recording, adds a gap from its last fix to now, and restarts the watch. */
    resume(): Promise<Recording | undefined> {
      const t = now();
      return serial(async () => {
        if (owns() && stopWatch) return rec;
        const open = await findOpen();
        if (open) return resumeFrom(open, t);
        if (elsewhere) {
          // The other tab finished or discarded it: this one has nothing to show or record any more.
          rec = undefined;
          elsewhere = false;
          publish();
        }
        return undefined;
      });
    },

    /** Starts a recording, or returns the one already running (here or in another tab). */
    start(o: { activity: Activity; trail?: FollowTrail; batterySaver: boolean; autoPauseOn: boolean; offRouteOn: boolean }): Promise<Recording> {
      const t = now();
      return serial(async () => {
        if (isOpen(rec)) return rec;
        const open = await findOpen();
        if (open) return resumeFrom(open, t);
        if (!(await acquire())) {
          elsewhere = true;
          publish();
          throw new Error("recording in another tab");
        }
        const r: Recording = {
          id: uuidv7(),
          activity: o.activity,
          trail: o.trail,
          state: "recording",
          startedAt: t,
          pauses: [],
          autoPauses: [],
          gaps: [],
          nextSeq: 0,
          batterySaver: o.batterySaver,
          autoPauseOn: o.autoPauseOn,
          offRouteOn: o.offRouteOn,
          upload: { created: false, sentSeq: 0, finishQueued: false, saved: false },
        };
        try {
          await db.recordings.add(r);
        } catch (e) {
          letGo();
          if (isQuota(e)) {
            storageFull = true;
            publish();
          }
          throw e;
        }
        rec = r;
        pts = [];
        lastFix = undefined;
        gapOpen = false;
        elsewhere = false;
        storageFull = false;
        gpsError = undefined;
        writeFailures = 0;
        watchGps();
        publish();
        tell({ type: "started", recording: r });
        return r;
      });
    },

    pause(): Promise<void> {
      const t = now();
      return serial(async () => {
        if (rec?.state !== "recording" || elsewhere) return;
        const autoPauses = auto.paused ? endLast(rec.autoPauses, t) : rec.autoPauses;
        auto = { paused: false };
        await save({ ...rec, state: "paused", pauses: [...rec.pauses, { from: t, to: t }], autoPauses });
        publish();
      });
    },

    unpause(): Promise<void> {
      const t = now();
      return serial(async () => {
        if (rec?.state !== "paused" || elsewhere) return;
        lastKeptAt = t; // the time paused doesn't count as lost signal
        await save({ ...rec, state: "recording", pauses: endLast(rec.pauses, t) });
        publish();
      });
    },

    /** Stops the watch, closes an open pause and marks the recording finished. */
    finish(): Promise<Recording> {
      const t = now();
      return serial(async () => {
        if (!isOpen(rec) || elsewhere) throw new Error("no recording to finish in this tab");
        stopGps();
        const r = rec;
        const pauses = r.state === "paused" ? endLast(r.pauses, t) : r.pauses;
        const autoPauses = auto.paused ? endLast(r.autoPauses, t) : r.autoPauses;
        // No fix for over 60 s up to Finish (GPS lost, storage full): that stretch is a gap too.
        let gaps = r.gaps;
        const lastPt = pts.at(-1);
        if (r.state === "recording" && r.lastFixAt !== undefined && lastPt) {
          if (gapOpen) gaps = endLast(gaps, t);
          else if (isGap(Math.max(r.lastFixAt, r.pauses.at(-1)?.to ?? 0), t)) gaps = withOpenGap(r, lastPt, t).next.gaps;
        }
        const next: Recording = { ...r, state: "finished", endedAt: t, pauses, autoPauses, gaps, hiddenSince: undefined };
        await save(next);
        letGo();
        auto = { paused: false };
        publish();
        tell({ type: "finished", recording: next });
        return next;
      });
    },

    /** Deletes a recording with its points and waypoints. */
    discard(id: string): Promise<void> {
      return serial(async () => {
        if (!owns(id) && isOpen(await db.recordings.get(id))) throw new Error("recording is open in another tab");
        await db.transaction("rw", db.recordings, db.points, db.waypoints, async () => {
          await db.points.where("recordingId").equals(id).delete();
          await db.waypoints.where("recordingId").equals(id).delete();
          await db.recordings.delete(id);
        });
        if (rec?.id !== id) return;
        stopGps();
        letGo();
        rec = undefined;
        pts = [];
        lastFix = undefined;
        auto = { paused: false };
        elsewhere = false;
        publish();
      });
    },

    /** Saves where you are now, with an optional name. Undefined until there's a fix. */
    addWaypoint(name?: string): Promise<Waypoint | undefined> {
      const t = now();
      return serial(async () => {
        const p = lastFix ?? pts.at(-1);
        if (!isOpen(rec) || elsewhere || !p) return undefined;
        const w: Waypoint = { id: uuidv7(), recordingId: rec.id, t, lon: p.lon, lat: p.lat, name };
        await db.waypoints.add(w);
        return w;
      });
    },

    update(id: string, patch: Partial<Pick<Recording, "name" | "note" | "activity" | "gaps">>): Promise<Recording> {
      return serial(async () => {
        if (rec?.id === id && !elsewhere) {
          await save({ ...rec, ...patch });
          publish();
          return rec;
        }
        // Not this tab's to write whole (another tab may be adding points): change only these fields.
        if (!(await db.recordings.update(id, patch))) throw new Error("no such recording");
        const r = (await db.recordings.get(id)) as Recording;
        if (rec?.id === id) {
          rec = r;
          publish();
        }
        return r;
      });
    },

    pageHidden(): void {
      const t = now();
      void serial(async () => {
        if (!isOpen(rec) || elsewhere || rec.hiddenSince !== undefined) return;
        await save({ ...rec, hiddenSince: t });
      }).catch((e) => console.error(e));
    },

    /** Any time hidden is a gap, from the last point to the first fix after coming back. */
    pageVisible(): void {
      const t = now();
      void serial(async () => {
        if (!isOpen(rec) || elsewhere || rec.hiddenSince === undefined) return;
        const base: Recording = { ...rec, hiddenSince: undefined };
        const gap = base.state === "recording" ? withOpenGap(base, pts.at(-1), t) : { next: base, opened: false };
        await save(gap.next);
        if (gap.opened) gapOpen = true;
        publish();
      }).catch((e) => console.error(e));
    },

    /** Every stored point, in seq order, including every fix already received. */
    points: (id: string): Promise<Point[]> => serial(() => loadPoints(id)),

    /** Calls `l` now and after every change. */
    subscribe(l: (s: LiveSnapshot) => void): () => void {
      subs.add(l);
      l(snapshot());
      return () => subs.delete(l);
    },

    on(l: (e: RecorderEvent) => void): () => void {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
}
export type Recorder = ReturnType<typeof createRecorder>;

let shared: Recorder | undefined;
/** The app's one recorder (the first call picks its GPS source: dev builds pass a replay one). Resumes an unfinished recording, and marks the time the page is hidden as a gap. */
export function recorder(source: LocationSource = browserLocation): Recorder {
  if (!shared) {
    const r = createRecorder({ db: openRecorderDb(), source });
    shared = r;
    document.addEventListener("visibilitychange", () => (document.hidden ? r.pageHidden() : r.pageVisible()));
    r.resume().catch((e) => console.error("recorder: couldn't resume", e));
  }
  return shared;
}
