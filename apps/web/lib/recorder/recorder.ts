// The recorder: turns GPS fixes into a recording on the phone. It must never lose a hiker's track, so every kept
// fix is written to IndexedDB (with its seq, in one transaction with the recording's nextSeq) before anything else
// hears about it; a reload resumes the open recording with a gap for the time away; and a Web Lock lets only one
// tab record at a time. Load only from lazy chunks: Dexie stays out of first-load JS.
import { distanceM, type Position } from "@trailaroo/core/client";
import { beenBack, follow } from "@trailaroo/core/following";
import { cantTell, type FollowTrail, inBreak, OFF_ROUTE, offRoute } from "@trailaroo/core/navigation";
import {
  type Activity,
  type AutoPauseState,
  autoPause,
  countsForDistance,
  type FilterState,
  type Fix,
  filterFix,
  type Gap,
  isGap,
  type Point,
  presetFor,
  type Span,
  type TrackStats,
  trackStats,
} from "@trailaroo/core/recording";
import Dexie from "dexie";
import { v7 as uuidv7 } from "uuid";
import { forgetAccount, lastAccount, signedInAccount } from "../account";
import { browserLocation, type LocationError, type LocationSource } from "../location";
import { backoffMs, outbox } from "../outbox";
import { isSignedIn, SIGNED_IN_EVENT, sessionEpoch, sessionShared } from "../signed-in";
import { closeAudio, offRouteAlert } from "./alert-sound";
import { openRecorderDb, type RecorderDb, type Recording, type Waypoint } from "./db";
import { setRecordingFlag } from "./recording-flag";
import { createUploader, type Uploader } from "./upload";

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

/**
 * Web Locks, shared by every tab of the app. A browser without them records anyway: it assumes a single tab, so two
 * tabs there could both write (there's no other cross-tab guard to fall back on).
 */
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
/** Where a gap after the last fix starts: time paused by hand isn't a gap, so count from when recording carried on. */
const gapFrom = (r: Recording) => Math.max(r.lastFixAt ?? 0, r.pauses.at(-1)?.to ?? 0);
/** With weak GPS, how far they have to get while staying on the trail before they count as having been on it. */
const ARM_AFTER_M = 100;
/**
 * Where a stored fix leaves the hiker on the trail they follow. `joined`: it carries on from the fix before, with no
 * pause or gap between. `resting`: auto-paused. `start`: where the recording started.
 */
export function onTrail(r: Recording, f: Fix, joined: boolean, resting: boolean, start: Position): Pick<Recording, "armed" | "armFrom" | "following" | "beenBack" | "offRoute" | "onPurpose" | "lastOn" | "inBreak"> {
  if (!r.trail) return {};
  const { following, offM } = follow(r.following, at(f), f.accuracy, r.trail);
  // Until they've been on the trail they can't have left it: they're walking to it. One good fix on it says they have.
  // One weak fix (trees, a gully) doesn't, as it can land there from a car park 55 m away, so weak ones have to stay on
  // the trail for 100 m. That's measured straight from the first of them, so wobble while standing still doesn't add up.
  if (!r.armed) {
    const began = joined ? r.armFrom : undefined;
    if (!countsForDistance(f.accuracy)) return { armFrom: began };
    if (offM > OFF_ROUTE.triggerM) return { armFrom: undefined };
    const armFrom = began ?? at(f);
    if (f.accuracy > OFF_ROUTE.maxAccuracyM && distanceM(armFrom, at(f)) < ARM_AFTER_M) return { armFrom };
  }
  const near = offM <= OFF_ROUTE.triggerM && countsForDistance(f.accuracy);
  const lastOn = near ? at(f) : (r.lastOn ?? following?.p);
  const on = { armed: true, armFrom: undefined, following, lastOn, beenBack: beenBack(r.beenBack === true, following, r.trail, at(f), f.accuracy, start) };
  // While someone rests, GPS drifts on and off the trail. Off or not stays as it was until they walk.
  if (resting) return on;
  const was = r.offRoute ?? { off: false, streak: 0 };
  // Over a break in the mapped trail the right way looks like leaving it, so the alert is held there. Someone already off stays off.
  let held = r.inBreak === true && !near;
  if (offM > OFF_ROUTE.triggerM && !cantTell(offM, f.accuracy)) held = !was.off && lastOn !== undefined && inBreak(lastOn, at(f), r.trail);
  const off = held ? { off: false, streak: 0 } : offRoute(was, offM, f.accuracy);
  return { ...on, inBreak: held, offRoute: off, onPurpose: r.onPurpose === true && off.off };
}
const NOT_HERE = "this tab isn't the one recording";

export function createRecorder({
  db,
  source,
  now = Date.now,
  lock = webLock,
  flag = setRecordingFlag,
  session,
  alert,
  silence,
}: {
  db: RecorderDb;
  source: LocationSource;
  now?: () => number;
  lock?: Lock;
  flag?: (on: boolean) => boolean;
  /** The browser's session hint as a hike starts: started signed in, the hike waits for that session's account (upload.ts). */
  session?: () => { signedIn: boolean; epoch: string };
  /** The sound and buzz for leaving the trail. Here, not on the screen, so it's heard on any page of the app. */
  alert?: () => void;
  /** Lets go of what `alert` needs, once a recording has ended. */
  silence?: () => void;
}) {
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
  /** When the watch last handed over a kept fix (or when it started or the recording was last un-paused). */
  let lastKeptAt = 0;
  /** Set only while this tab holds the lock. Every write checks it (owns()), so a tab that lost the lock can't write. */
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
      (f) => {
        const came = now();
        void serial(() => onFix(f, came)).catch((e) => console.error(e));
      },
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

  /**
   * Writes the whole recording but keeps the stored `upload` and `owner` unless `patch` sets them: those are the
   * uploader's, and another tab's uploader may have just written them, so a GPS fix never puts back an older copy.
   */
  const keepingUpload = (next: Recording, patch: Partial<Recording> = {}) =>
    db.transaction("rw", db.recordings, async () => {
      const cur = await db.recordings.get(next.id);
      const merged: Recording = { ...next, ...(cur && { upload: cur.upload, owner: cur.owner, ownerPending: cur.ownerPending }), ...patch };
      await db.recordings.put(merged);
      return merged;
    });
  async function save(next: Recording, patch?: Partial<Recording>): Promise<Recording> {
    const saved = await keepingUpload(next, patch);
    rec = saved;
    return saved;
  }
  /** Whether this tab holds the lock and is recording `id` (or the open recording) itself. */
  const owns = (id = rec?.id) => isOpen(rec) && rec.id === id && !elsewhere && release !== undefined;
  /** The open recording, if this tab may write it; otherwise the command fails (and the screen says so). */
  function mine(): Recording {
    if (!owns() || !rec) throw new Error(NOT_HERE);
    return rec;
  }

  const findOpen = () => db.recordings.where("state").anyOf("recording", "paused").first();
  const loadPoints = async (id: string): Promise<Point[]> =>
    (await db.points.where("[recordingId+seq]").between([id, Dexie.minKey], [id, Dexie.maxKey]).toArray()).map(({ recordingId: _, ...p }) => p);

  /**
   * Adds a gap from the last stored point to `to` (or stretches the one still open), ending where it began until a
   * fix says otherwise. `opened` is false when there's no point to start it from.
   */
  function withOpenGap(r: Recording, lastPt: Point | undefined, to: number): { next: Recording; opened: boolean } {
    if (r.lastFixAt === undefined || !lastPt) return { next: r, opened: false };
    const from = gapFrom(r);
    const g = r.gaps.at(-1);
    const gaps = g && g.from === from ? [...r.gaps.slice(0, -1), { ...g, to }] : [...r.gaps, { from, to, fromAt: at(lastPt), toAt: at(lastPt) }];
    return { next: { ...r, gaps }, opened: true };
  }

  /** `came`: when it was handed over, which can be well after it was taken (`f.t`). */
  async function onFix(f: Fix, came: number) {
    const r = rec;
    // A fix queued before GPS stopped (storage full, too many failed writes) is dropped: stopped stays stopped until resume().
    if (!isOpen(r) || !owns() || !stopWatch) return;
    const preset = presetFor(r.activity);
    const kept = filterFix(filter, f, preset, r.batterySaver, came);
    if (!kept.keep) {
      filter = kept.state;
      return;
    }
    const prev = lastFix;
    lastKeptAt = came;
    // Or taken before the last pause ended and only here now. (Here before it ended: the phone's clock was put back.)
    const resumedAt = r.pauses.at(-1)?.to ?? 0;
    if (r.state === "paused" || (f.t < resumedAt && came >= resumedAt)) {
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
      const from = gapFrom(r);
      if (isGap(from, f.t)) gaps = [...gaps, { from, to: f.t, fromAt: at(lastPt), toAt: at(f) }];
    }

    // An auto-pause counts from when the person slowed down, and ends at the first fix above the speed.
    const nextAuto = autoPause(auto, f, prev, r.autoPauseOn ? preset.autoPauseKmh : null);
    let autoPauses = r.autoPauses;
    if (nextAuto.paused && !auto.paused) autoPauses = [...autoPauses, { from: nextAuto.slowSince ?? f.t, to: f.t }];
    else if (auto.paused) autoPauses = endLast(autoPauses, f.t);

    const joined = gaps === r.gaps && gapFrom(r) === r.lastFixAt;
    const point: Point = { seq: r.nextSeq, t: f.t, lon: f.lon, lat: f.lat, ele: f.ele, accuracy: f.accuracy, speed: f.speed };
    let next: Recording = { ...r, nextSeq: r.nextSeq + 1, lastFixAt: f.t, gaps, autoPauses, ...onTrail(r, f, joined, nextAuto.paused, at(pts[0] ?? f)) };
    try {
      next = await db.transaction("rw", db.points, db.recordings, async () => {
        await db.points.add({ ...point, recordingId: r.id });
        return keepingUpload(next);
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
    // Auto-pause starting or ending: the stats are worked out now, so the moving clock doesn't count the pause.
    const autoChanged = nextAuto.paused !== auto.paused;
    auto = nextAuto;
    gapOpen = false;
    gpsError = undefined;
    writeFailures = 0;
    publish(autoChanged);
    tell({ type: "point", recording: next, point });
    // Once each time they leave the trail; `onPurpose` is only ever set after that.
    if (next.offRouteOn && next.offRoute?.off && !r.offRoute?.off) alert?.();
  }

  /** With the lock held: carries on with `open`, read after the lock was taken. Lets the lock go if it can't. */
  async function resumeFrom(open: Recording, t: number): Promise<Recording> {
    let loaded: Point[];
    let gap: { next: Recording; opened: boolean };
    try {
      loaded = await loadPoints(open.id);
      const base: Recording = { ...open, hiddenSince: undefined };
      gap = open.state === "recording" ? withOpenGap(base, loaded.at(-1), t) : { next: base, opened: false };
      gap.next = await keepingUpload(gap.next);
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

  /** With the lock held: the open recording as it is now (another tab may have changed it while this one waited). */
  async function findOpenHeld(): Promise<Recording | undefined> {
    try {
      return await findOpen();
    } catch (e) {
      letGo();
      throw e;
    }
  }

  return {
    /** On load: finds the unfinished recording, adds a gap from its last fix to now, and restarts the watch. */
    resume(): Promise<Recording | undefined> {
      const t = now();
      return serial(async () => {
        if (owns() && stopWatch) return rec;
        // A first look without the lock: with nothing open, there's nothing to take.
        const seen = await findOpen();
        if (seen && !(await acquire())) {
          rec = seen;
          elsewhere = true;
          publish();
          return seen;
        }
        const open = seen && (await findOpenHeld());
        if (open) return resumeFrom(open, t);
        letGo();
        if (elsewhere || isOpen(rec)) {
          // Another tab finished or discarded it: this one has nothing to show or record any more.
          stopGps();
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
        if (!(await acquire())) {
          const other = await findOpen();
          elsewhere = true;
          if (other) rec = other;
          publish();
          if (other) return other;
          throw new Error("recording in another tab");
        }
        // Read under the lock: a recording another tab opened while this one waited is carried on, not doubled.
        const open = await findOpenHeld();
        if (open) return resumeFrom(open, t);
        // The flag goes first: a flag with no recording is harmless (the keeper finds none and clears it), a recording
        // with no flag isn't brought back on other pages.
        flag(true);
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
        // Written with the hike, before any account lookup: only an answer for this same session can claim it.
        const s = session?.();
        if (s?.signedIn) r.ownerPending = s.epoch;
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
        const r = mine();
        if (r.state !== "recording") return;
        const autoPauses = auto.paused ? endLast(r.autoPauses, t) : r.autoPauses;
        // A gap still waiting for its first fix ends here: the pause isn't part of it.
        const gaps = gapOpen ? endLast(r.gaps, t) : r.gaps;
        await save({ ...r, state: "paused", pauses: [...r.pauses, { from: t, to: t }], autoPauses, gaps });
        auto = { paused: false };
        gapOpen = false;
        publish();
      });
    },

    unpause(): Promise<void> {
      const t = now();
      return serial(async () => {
        const r = mine();
        if (r.state !== "paused") return;
        lastKeptAt = t; // the time paused doesn't count as lost signal
        await save({ ...r, state: "recording", pauses: endLast(r.pauses, t) });
        publish();
      });
    },

    /** Closes an open pause, marks the recording finished, then stops the watch. If the save fails, it keeps recording. */
    finish(): Promise<Recording> {
      const t = now();
      return serial(async () => {
        const r = mine();
        const pauses = r.state === "paused" ? endLast(r.pauses, t) : r.pauses;
        const autoPauses = auto.paused ? endLast(r.autoPauses, t) : r.autoPauses;
        // No fix for over 60 s up to Finish (GPS lost, storage full): that stretch is a gap too.
        let gaps = r.gaps;
        const lastPt = pts.at(-1);
        if (r.state === "recording" && r.lastFixAt !== undefined && lastPt) {
          if (gapOpen) gaps = endLast(gaps, t);
          else if (isGap(gapFrom(r), t)) gaps = withOpenGap(r, lastPt, t).next.gaps;
        }
        const next: Recording = { ...r, state: "finished", endedAt: t, pauses, autoPauses, gaps, hiddenSince: undefined };
        // Fixes that come in meanwhile wait in the queue: kept if this save fails, dropped once it's finished.
        const done = await save(next);
        stopGps();
        letGo();
        silence?.();
        auto = { paused: false };
        gapOpen = false;
        publish();
        tell({ type: "finished", recording: done });
        return done;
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
        silence?.();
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
        const r = mine();
        const p = lastFix ?? pts.at(-1);
        if (!p) return undefined;
        const w: Waypoint = { id: uuidv7(), recordingId: r.id, t, lon: p.lon, lat: p.lat, name };
        await db.waypoints.add(w);
        return w;
      });
    },

    /** Also how the uploader saves `upload` and `owner`, so a point written next doesn't put back an older copy. */
    update(id: string, patch: Partial<Pick<Recording, "name" | "note" | "activity" | "gaps" | "upload" | "owner" | "ownerPending">>): Promise<Recording> {
      return serial(async () => {
        if (owns(id) && rec) {
          const saved = await save(rec, patch);
          publish();
          return saved;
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

    /** "I'm going this way on purpose": quiet until back on the trail. */
    leaveOnPurpose(): Promise<void> {
      return serial(async () => {
        await save({ ...mine(), onPurpose: true });
        publish();
      });
    },

    /** How the gap that starts at `from` is filled. Only that gap changes, so one added meanwhile stays; points never change. */
    repairGap(id: string, from: number, choice: Pick<Gap, "repair" | "addedM">): Promise<Recording> {
      const filled = (gaps: Gap[]) => gaps.map((g) => (g.from === from ? { from: g.from, to: g.to, fromAt: g.fromAt, toAt: g.toAt, ...choice } : g));
      return serial(async () => {
        if (owns(id) && rec) {
          const saved = await save({ ...rec, gaps: filled(rec.gaps) });
          publish();
          return saved;
        }
        const r = await db.transaction("rw", db.recordings, async () => {
          const cur = await db.recordings.get(id);
          if (!cur) throw new Error("no such recording");
          const next = { ...cur, gaps: filled(cur.gaps) };
          await db.recordings.put(next);
          return next;
        });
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
        if (!owns() || !rec || rec.hiddenSince !== undefined) return;
        await save({ ...rec, hiddenSince: t });
      }).catch((e) => console.error(e));
    },

    /** Any time hidden is a gap, from the last point to the first fix after coming back. */
    pageVisible(): void {
      const t = now();
      void serial(async () => {
        if (!owns() || !rec || rec.hiddenSince === undefined) return;
        // As after a reload: the first fix back is often a rough guess, and good ones after it would look like glitches.
        filter = { started: false, sinceKept: 0 };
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
let sharedUploader: Uploader | undefined;
let sharedDb: RecorderDb | undefined;
/**
 * The app's one recorder (the first call picks its GPS source: dev builds pass a replay one). Resumes an unfinished
 * recording, marks the time the page is hidden as a gap, and uploads recordings through the app's outbox.
 */
export function recorder(source: LocationSource = browserLocation): Recorder {
  if (!shared) {
    const db = openRecorderDb();
    sharedDb = db;
    const r = createRecorder({ db, source, alert: offRouteAlert, silence: closeAudio, session: () => ({ signedIn: isSignedIn(), epoch: sessionEpoch() }) });
    shared = r;
    const box = outbox();
    const up = createUploader({ db, outbox: box, account: signedInAccount, lastAccount, session: () => ({ signedIn: isSignedIn(), epoch: sessionEpoch(), shared: sessionShared() }), save: (id, patch) => r.update(id, patch) });
    sharedUploader = up;
    r.on((e) => void up[e.type](e.recording).catch(() => {})); // logged by the uploader
    let askAgain: ReturnType<typeof setTimeout> | undefined;
    let latest = 0;
    const resume = () => void up.resume().catch((e) => console.error("upload: couldn't resume", e));
    const carryOn = (tries = 0) => {
      clearTimeout(askAgain);
      forgetAccount();
      const attempt = ++latest;
      const epoch = sessionEpoch();
      const me = signedInAccount();
      if (tries === 0) resume();
      // "online" can fire just before requests get through. With no answer to who is signed in, nothing goes up, so it's
      // asked again after a while (longer each time), and uploads carry on once there's an answer. Not while offline (the
      // next "online" does it), nor for another session, which asks for itself.
      void me.then((id) => {
        if (attempt !== latest || sessionEpoch() !== epoch || !sessionShared()) return;
        if (id !== undefined) {
          if (tries > 0) resume();
        } else if (isSignedIn() && navigator.onLine) {
          askAgain = setTimeout(() => navigator.onLine && sessionEpoch() === epoch && carryOn(tries + 1), backoffMs(tries + 1));
        }
      });
    };
    window.addEventListener("online", () => carryOn());
    window.addEventListener(SIGNED_IN_EVENT, () => carryOn());
    box.subscribe((e) => e.type === "sign-in-needed" && forgetAccount());
    document.addEventListener("visibilitychange", () => (document.hidden ? r.pageHidden() : r.pageVisible()));
    // The uploader starts once the recorder has resumed, so the two don't write the open recording at once.
    r.resume()
      .catch((e) => console.error("recorder: couldn't resume", e))
      .finally(() => carryOn());
  }
  return shared;
}

/** The app's uploader (`edited` after a change on the summary, `pending` for what's still to send). */
export function uploader(): Uploader {
  recorder();
  return sharedUploader as Uploader;
}

/** The phone's recordings database the app's recorder uses (the summary and the logbook read it). */
export function recorderDb(): RecorderDb {
  recorder();
  return sharedDb as RecorderDb;
}
