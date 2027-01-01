"use client";
import { formatDistance, KEEP_OPEN_SEEN_KEY, type Position } from "@trailaroo/core/client";
import type { FollowTrail } from "@trailaroo/core/navigation";
import { rt } from "@trailaroo/core/record-i18n";
import { type Point, presetFor } from "@trailaroo/core/recording";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import * as z from "zod/mini";
import { Sheet } from "@/components/explore/sheet";
import { Icon } from "@/components/icon";
import { NoMap } from "@/components/no-map";
import { readStored, writeStored } from "@/lib/device-store";
import type { LocationSource } from "@/lib/location";
import { alertNote } from "@/lib/recorder/alert-note";
import { unlockAudio, unlockOnTap } from "@/lib/recorder/alert-sound";
import { watchBattery } from "@/lib/recorder/battery";
import { loadFollowTrail } from "@/lib/recorder/follow-trail";
import { clock } from "@/lib/recorder/format";
import { type LiveSnapshot, type Recorder, recorder, uploader } from "@/lib/recorder/recorder";
import { setRecordingFlag } from "@/lib/recorder/recording-flag";
import { awakeHeld, keepAwake, retryAwake, subscribeAwake, wakeLockSupported } from "@/lib/recorder/wake-lock";
import { RecordAlerts } from "./alerts";
import { EmergencySheet } from "./emergency-sheet";
import { FollowPanel, toGoText } from "./follow-panel";
import { GapNotice, GapStatus, gapToAsk, type RepairChoice } from "./gap-repair";
import { LiveStats, liveNumbers } from "./live-stats";
import { OffRouteBanner } from "./offroute-banner";
import { PocketScreen, pocketAlert } from "./pocket-screen";
import { ElsewherePanel, ReadyPanel, type StartOptions } from "./ready-panel";
import { RouteBack, useWays, type Way, wayText } from "./route-back";
import { LocalSummary } from "./summary";
import { useRecordMap } from "./use-record-map";
import { useTrailDownload } from "./use-trail-download";

const seenSchema = z.literal(true);
/** The finished recording whose summary was left: coming back to Record starts afresh (the logbook still has it). */
let leftSummary: string | undefined;

/** Dev builds only: `/record?gps=replay` walks a track instead of reading GPS. The import is cut from production builds. */
async function devSource(slug: string | null): Promise<LocationSource | undefined> {
  if (process.env.NODE_ENV !== "production" && new URLSearchParams(location.search).get("gps") === "replay") {
    const [{ replaySource }, { REPLAY_TRACK }] = await Promise.all([import("@/lib/replay-location"), import("@/lib/dev/replay-track")]);
    const trail = slug ? await loadFollowTrail(slug) : undefined;
    return replaySource(trail ? trail.lines.flat() : REPLAY_TRACK, { speedMps: 3 });
  }
  return undefined;
}

/** The trail in `/record?trail=…`, read in the browser so the page stays static and opens offline. */
function useFollowTrail(slug: string | null) {
  const [got, setGot] = useState<{ slug: string; trail?: FollowTrail }>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    void attempt; // Try again loads it again
    setGot(undefined);
    if (!slug) return;
    let live = true;
    void loadFollowTrail(slug).then((trail) => live && setGot({ slug, trail }));
    return () => {
      live = false;
    };
  }, [slug, attempt]);
  const mine = slug !== null && got?.slug === slug;
  return { trail: mine ? got.trail : undefined, loading: slug !== null && !mine, failed: mine && !got.trail, retry: () => setAttempt((n) => n + 1) };
}

/** The current time, moving on every second while `on`. */
function useNow(on: boolean): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [on]);
  return now;
}

/**
 * The record screen (docs/mockups/record.html): pick an activity, record with a live map and a text panel of stats,
 * a black pocket screen, and the alerts that say when the track isn't being kept. The recorder is a module singleton, so
 * leaving this page doesn't stop a recording; coming back picks it up. Loaded lazily (lazy-record.tsx).
 */
export default function RecordScreen() {
  const slug = useSearchParams().get("trail") || null; // `?trail=` with nothing after it is no trail
  const following = useFollowTrail(slug);
  const [rec, setRec] = useState<Recorder>();
  const [snap, setSnap] = useState<LiveSnapshot>();
  const [opened, setOpened] = useState<"loading" | "ok" | "failed">("loading");
  const [starting, setStarting] = useState(false);
  const [startFailed, setStartFailed] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [pocket, setPocket] = useState(false);
  const [emergency, setEmergency] = useState(false);
  const [frame, setFrame] = useState<[Position, Position]>();
  const [follow, setFollow] = useState(true);
  // "Start this trail" was tapped while something else is recording: said until they close it.
  const [otherSeen, setOtherSeen] = useState<string | null>(null);
  const [note, setNote] = useState<{ text: string; n: number }>();
  const [dismissed, setDismissed] = useState(() => leftSummary);
  const [keepOpenSeen] = useState(() => readStored(KEEP_OPEN_SEEN_KEY, seenSchema) === true);
  const awake = useSyncExternalStore(subscribeAwake, awakeHeld, () => false);
  const [failed, setFailed] = useState<"finish" | "command">();
  const [finishing, setFinishing] = useState(false);
  // Finishing that takes over 10 s (a stuck write): the sheet can be closed again; the finish carries on regardless.
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!finishing) return;
    const id = setTimeout(() => setSlow(true), 10_000);
    return () => clearTimeout(id);
  }, [finishing]);
  const [battery, setBattery] = useState<{ level: number; hoursLeft: number | null }>();
  const [track, setTrack] = useState<Point[]>([]);
  // Reading the stored points failed: say so, and Try again reads them again (each try bumps `trackTry`).
  const [trackFailed, setTrackFailed] = useState(false);
  const [trackTry, setTrackTry] = useState(0);
  const points = useRef<Point[]>([]);
  const latest = useRef<LiveSnapshot>(undefined);

  const open = snap?.recording?.state === "finished" ? undefined : snap?.recording;
  const finishedId = snap?.recording?.state === "finished" ? snap.recording.id : undefined;
  useEffect(() => {
    if (!finishedId) return;
    return () => {
      leftSummary = finishedId;
    };
  }, [finishedId]);
  const active = open !== undefined && !snap?.elsewhere;
  const download = useTrailDownload(following.trail?.slug, open?.trail?.slug);
  const now = useNow(active);
  // The waypoint message goes after a few seconds; each new one is announced again.
  useEffect(() => {
    if (!note) return;
    const id = setTimeout(() => setNote(undefined), 4000);
    return () => clearTimeout(id);
  }, [note]);

  // The recorder: one for the whole app. Opening it resumes an unfinished recording (adding a gap for the time away).
  const openRecorder = useCallback(async (r: Recorder) => {
    setOpened("loading");
    try {
      await r.resume();
      setOpened("ok");
    } catch (e) {
      console.error(e);
      setOpened("failed");
    }
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per visit; the slug only picks a dev replay track
  useEffect(() => {
    let live = true;
    void devSource(slug).then((source) => {
      if (!live) return;
      const r = recorder(source);
      setRec(r);
      void openRecorder(r);
    });
    return () => {
      live = false;
    };
  }, [openRecorder]);
  useEffect(() => {
    if (!rec) return;
    return rec.subscribe((s) => {
      latest.current = s;
      setSnap(s);
    });
  }, [rec]);

  // Another tab was recording: take over once it's closed, when this tab is looked at again.
  const elsewhere = snap?.elsewhere === true;
  useEffect(() => {
    if (!rec || !elsewhere) return;
    const back = () => !document.hidden && void rec.resume().catch(console.error);
    document.addEventListener("visibilitychange", back);
    return () => document.removeEventListener("visibilitychange", back);
  }, [rec, elsewhere]);

  // The header's Recording dot.
  const isOpen = open !== undefined;
  const [flagBlocked, setFlagBlocked] = useState(false);
  useEffect(() => {
    if (opened === "ok") setFlagBlocked(!setRecordingFlag(isOpen));
  }, [opened, isOpen]);
  const alerting = active && open?.trail !== undefined && open.offRouteOn;
  // Normally the RecordingKeeper (in the layout) holds the screen lock, and lets the alert sound after a reload. If storage
  // blocked the flag it never mounts, so do both here.
  useEffect(() => {
    if (!active || !flagBlocked) return;
    const lock = keepAwake();
    return () => lock.release();
  }, [active, flagBlocked]);
  useEffect(() => (alerting && flagBlocked ? unlockOnTap() : undefined), [alerting, flagBlocked]);

  // The screen is kept on by the RecordingKeeper in the layout (so it also holds on other pages); the battery is watched here.
  useEffect(() => {
    if (!active) return;
    return watchBattery(setBattery);
  }, [active]);

  // Every point of the open recording, for the map and the pace: those on the phone, then each new one.
  const recId = open?.id;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `trackTry` reruns the read
  useEffect(() => {
    if (!rec || !recId) {
      points.current = [];
      setTrack([]);
      return;
    }
    let live = true;
    let loaded = false;
    const early: Point[] = [];
    const add = (p: Point) => {
      if (p.seq <= (points.current.at(-1)?.seq ?? -1)) return;
      points.current.push(p);
      setTrack((t) => [...t, p]);
    };
    const off = rec.on((e) => {
      if (e.type !== "point" || e.recording.id !== recId) return;
      if (loaded) add(e.point);
      else early.push(e.point);
    });
    rec.points(recId).then(
      (all) => {
        if (!live) return;
        points.current = all;
        loaded = true;
        setTrack(all);
        setTrackFailed(false);
        for (const p of early) add(p);
      },
      (e) => {
        console.error(e);
        if (live) setTrackFailed(true);
      },
    );
    return () => {
      live = false;
      off();
    };
  }, [rec, recId, trackTry]);

  // Where they are: the last fix, or after a reload the last point saved, until GPS answers.
  const here = snap?.lastFix ?? track.at(-1);
  const at: Position | undefined = here && [here.lon, here.lat];
  const start0: Position | undefined = track[0] && [track[0].lon, track[0].lat];
  const map = useRecordMap(active); // not before Start: many only look at this screen
  const onMap = map.Shown !== undefined;
  const ways = useWays({ on: active && !pocket, here: at, trail: open?.trail, off: open?.offRoute?.off === true, start: start0 });

  const tryAgain = () => rec && void rec.resume().catch(console.error);
  const start = async (o: StartOptions) => {
    if (!rec) return;
    if (following.trail && o.offRouteOn) unlockAudio(); // first, while this is still the tap
    setStarting(true);
    setStartFailed(false);
    setOtherSeen(slug); // started from here, with the trail or knowing it couldn't be loaded
    try {
      await rec.start({ ...o, trail: following.trail });
      writeStored(KEEP_OPEN_SEEN_KEY, true);
    } catch (e) {
      console.error(e);
      // The two-tabs race: the recorder has already said "recording in another tab", which this screen shows.
      if (!latest.current?.elsewhere) setStartFailed(true);
    } finally {
      setStarting(false);
    }
  };
  /** A command that failed says so on screen (never only in the console), and clears when the next one works. */
  const command = async (fn: () => Promise<unknown>) => {
    setFailed(undefined);
    try {
      return await fn();
    } catch (e) {
      console.error(e);
      setFailed("command");
      return undefined;
    }
  };
  const waypoint = async () => {
    const ok = await command(async () => (await rec?.addWaypoint()) ?? null);
    if (ok !== undefined) setNote({ text: rt(ok ? "record.waypoint.saved" : "record.waypoint.noFix"), n: Date.now() });
  };
  /** Shows a line back on the map: both ends in view, so the map stops following. */
  const showWay = (way: Way) => {
    if (!at || !onMap) return;
    setFollow(false);
    setFrame([at, way.to]);
    document.querySelector(".live-map")?.scrollIntoView({ block: "nearest" });
  };
  /** The choice is also told to the uploader: made just as Finish saves, it may miss the finish that went up. */
  const repairGap = async (id: string, from: number, choice: RepairChoice) => {
    const saved = await rec?.repairGap(id, from, choice);
    if (saved) void uploader().edited(saved).catch(() => {}); // logged by the uploader
  };
  /** For a choice whose buttons go away: focus moves to the heading rather than being lost. */
  const settle = async (fn: () => Promise<unknown>) => {
    await command(fn);
    document.querySelector<HTMLElement>("main h1")?.focus({ preventScroll: true });
  };
  // The sheet stays open until the recorder has saved the finish; if it can't, it says so and Finish tries again.
  const finish = async () => {
    setFinishing(true);
    setFailed(undefined);
    try {
      await rec?.finish();
      setConfirming(false);
      setPocket(false);
    } catch (e) {
      console.error(e);
      setFailed("finish");
    } finally {
      setFinishing(false);
    }
  };

  // When the screen swaps (ready, live, finished), focus goes to the new heading, so a screen reader starts there.
  const view = !snap || opened !== "ok" ? "loading" : snap.elsewhere ? "elsewhere" : !snap.recording || (snap.recording.state === "finished" && dismissed === snap.recording.id) ? "ready" : snap.recording.state === "finished" ? "finished" : "live";
  const shown = useRef(view);
  useEffect(() => {
    const before = shown.current;
    shown.current = view;
    if (before !== view && before !== "loading" && view !== "loading") document.querySelector<HTMLElement>("main h1")?.focus();
  }, [view]);

  const h1 = <h1 tabIndex={-1} className={snap?.recording ? "visually-hidden" : undefined}>{rt("record.title")}</h1>;
  if (opened === "failed") {
    return (
      <div className="ready">
        {h1}
        <div className="notice loud" data-severity="danger" role="alert">
          <Icon id="i-alert" />
          <div>
            <h2>{rt("record.error.open.title")}</h2>
            <p>{rt("record.error.open.body")}</p>
          </div>
          <div className="actions"><button type="button" className="btn btn-primary" onClick={() => rec && void openRecorder(rec)}>{rt("record.tryAgain")}</button></div>
        </div>
      </div>
    );
  }
  if (!snap || opened === "loading") {
    return (
      <div className="ready">
        {h1}
        <p className="meta" role="status">{rt("record.loading")}</p>
      </div>
    );
  }
  if (snap.elsewhere) return <ElsewherePanel onCheck={tryAgain} />;

  const r = snap.recording;
  if (!r || (r.state === "finished" && dismissed === r.id)) {
    return (
      <>
        {startFailed && <p className="notice" data-severity="danger" role="alert">{rt("record.error.start")}</p>}
        <ReadyPanel trail={following.trail} download={download} loading={following.loading} failed={following.failed} onRetry={following.retry} starting={starting} keepOpenSeen={keepOpenSeen} onStart={(o) => void start(o)} />
      </>
    );
  }
  // Finished: the summary is part of this screen, so finishing offline still shows it.
  if (r.state === "finished") return <LocalSummary id={r.id} onRecordAnother={() => setDismissed(r.id)} />;
  const statsAt = snap.statsAt;
  const numbers = liveNumbers(r, snap.stats, statsAt, snap.autoPaused, now);

  const paused = r.state === "paused";
  const gap = gapToAsk(r.gaps);
  const alerts = alertNote(r, { ...snap, accuracy: snap.lastFix?.accuracy });
  const level = battery ? Math.round(battery.level * 100) : undefined;
  return (
    <div className="live">
      {h1}
      <div className="banner-slot">
        <RecordAlerts snap={snap} onTryAgain={tryAgain} />
        {slug && slug !== r.trail?.slug && slug !== otherSeen && (
          <div className="notice loud" data-severity="warning" role="alert">
            <Icon id="i-alert" />
            <div>
              <h2>{rt("record.otherTrail.title")}</h2>
              <p>{rt("record.otherTrail.body")}</p>
            </div>
            <div className="actions"><button type="button" className="btn" onClick={() => void settle(async () => setOtherSeen(slug))}>{rt("record.otherTrail.ok")}</button></div>
          </div>
        )}
        {trackFailed && (
          <div className="notice" data-severity="warning" role="alert">
            <Icon id="i-alert" />
            <div><p>{rt("record.error.track")}</p></div>
            <div className="actions"><button type="button" className="btn" onClick={() => setTrackTry((n) => n + 1)}>{rt("record.tryAgain")}</button></div>
          </div>
        )}
        {(failed === "command" || (failed === "finish" && !confirming)) && (
          <div className="notice loud" data-severity="danger" role="alert">
            <Icon id="i-alert" />
            <div><p>{rt(failed === "finish" ? "record.error.finish" : "record.error.command")}</p></div>
          </div>
        )}
        {r.trail && r.offRouteOn && (
          <OffRouteBanner
            way={r.offRoute?.off ? ways.ways.trail : undefined}
            quiet={r.onPurpose === true}
            onMap={onMap}
            paused={paused}
            heading={ways.heading}
            onRouteBack={() => {
              if (ways.ways.trail) showWay(ways.ways.trail);
              ways.show("trail");
            }}
            onPurpose={() => void settle(async () => rec?.leaveOnPurpose())}
          />
        )}
        <GapStatus gap={gap} />
        {gap && <GapNotice key={gap.from} gap={gap} trail={r.trail} onChoose={(c) => void settle(() => repairGap(r.id, gap.from, c))} />}
      </div>
      <div className="map-col">
        <div className="map live-map">
          {map.Shown && (
            <map.Shown
              trail={r.trail} points={track} pauses={r.pauses} gaps={r.gaps} here={snap.lastFix} followMe={follow} onUserMove={() => setFollow(false)}
              back={ways.lines} point={ways.point} heading={ways.heading} frame={frame} onPick={ways.picking ? ways.pick : undefined} onCannot={map.onCannot}
            />
          )}
          {map.why ? <NoMap why={map.why} rest={rt("record.map.without")} onAgain={map.again} /> : onMap && (
            <div className="map-controls">
              <button type="button" className="btn btn-icon" aria-pressed={follow} aria-label={rt("record.map.centre")} onClick={() => setFollow(true)}>
                <Icon id="i-locate" />
              </button>
              <button
                type="button" className="btn btn-icon" aria-pressed={ways.picking} aria-label={rt("record.compass.button")}
                onClick={() => {
                  if (!ways.picking) setFollow(false); // so the map holds still to be tapped
                  ways.togglePicking();
                }}
              >
                <Icon id="i-compass" />
              </button>
            </div>
          )}
        </div>
        {ways.picking && onMap && (
          <p className="meta">
            {ways.picked && ways.ways.point ? <><strong>{rt("record.compass.picked")}</strong> {wayText(ways.ways.point, ways.heading)}</> : rt("record.compass.help")}
          </p>
        )}
        {/* Always mounted, so what's added to it is read out: the help, then each point picked, once. */}
        <p className="visually-hidden" role="status" aria-atomic="false">
          <span>{ways.picking && onMap && (ways.picked ? `${rt("record.compass.picked")} ${wayText(ways.picked)}` : rt("record.compass.help"))}</span>{" "}
          <span>{ways.noCompass && rt("record.compass.noCompass")}</span>
        </p>
      </div>
      <LiveStats rec={r} stats={snap.stats} statsAt={statsAt} preset={presetFor(r.activity)} points={points.current} lastFix={snap.lastFix} autoPaused={snap.autoPaused} now={now}>
        {r.trail && <FollowPanel rec={r} trail={r.trail} movingS={numbers.movingS} distanceM={numbers.distanceM} now={now} at={at} start={start0} note={alerts} />}
        <div className="ways">
          {ways.noCompass && <p className="meta">{rt("record.compass.noCompass")}</p>}
          <RouteBack ways={ways} onMap={onMap} onShow={showWay} />
        </div>
        <div className="controls">
          <button type="button" className="btn btn-primary pause" onClick={() => void command(async () => (paused ? rec?.unpause() : rec?.pause()))}>
            <Icon id={paused ? "i-play" : "i-pause"} />
            {rt(paused ? "record.resume" : "record.pause")}
          </button>
          <button type="button" className="btn" onClick={() => { setFailed(undefined); setConfirming(true); }}>
            <Icon id="i-stop" />
            {rt("record.finish")}
          </button>
          <button type="button" className="btn" onClick={() => void waypoint()}>
            <Icon id="i-pin" />
            {rt("record.waypoint")}
          </button>
          <button type="button" className="btn" onClick={() => setPocket(true)}>
            <Icon id="i-lock" />
            {rt("record.pocket")}
          </button>
          <button type="button" className="btn btn-danger emergency" onClick={() => setEmergency(true)}>
            <Icon id="i-sos" />
            {rt("record.emergency")}
          </button>
        </div>
        <div className="meta">
          <p role="status"><span key={note?.n}>{note?.text}</span></p>
          <p>
            <Icon small id="i-battery" /> {rt(awake ? "record.screenOn" : "record.screenMayLock")}{" "}
            {!awake && wakeLockSupported() && (
              <button type="button" className="btn btn-quiet" onClick={retryAwake}>{rt("record.screenRetry")}</button>
            )}{" "}
            {level !== undefined && (battery?.hoursLeft ? rt("record.battery.left", { level, duration: hoursText(battery.hoursLeft) }) : rt("record.battery", { level }))}
          </p>
        </div>
      </LiveStats>
      {pocket && <PocketScreen time={clock(numbers.elapsedS)} distance={formatDistance(numbers.distanceM)} toGo={toGoText(r, at)} alert={pocketAlert(snap)} note={alerts && rt(alerts)} onClose={() => setPocket(false)} />}
      <EmergencySheet open={emergency} onClose={() => setEmergency(false)} rec={r} here={here} now={now} />
      <Sheet
        open={confirming}
        busy={finishing && !slow}
        onClose={() => setConfirming(false)}
        title={rt("record.finish.title")}
        foot={
          <>
            <button type="button" className="btn" disabled={finishing && !slow} onClick={() => setConfirming(false)}>{rt("record.finish.keep")}</button>
            <button type="button" className="btn btn-primary" disabled={finishing} onClick={() => void finish()}>{rt("record.finish")}</button>
          </>
        }
      >
        <p>{rt(r.upload.gone ? "record.finish.gone" : "record.finish.body", { distance: formatDistance(numbers.distanceM), time: clock(numbers.elapsedS) })}</p>
        {finishing && slow && <p className="meta" role="status">{rt("record.finish.slow")}</p>}
        {failed === "finish" && (
          <div className="notice loud" data-severity="danger" role="alert">
            <Icon id="i-alert" />
            <div><p>{rt("record.error.finish")}</p></div>
          </div>
        )}
      </Sheet>
    </div>
  );
}

/** "3 h 30 min", to the nearest 5 minutes. */
function hoursText(hours: number): string {
  const mins = Math.max(5, Math.round((hours * 60) / 5) * 5);
  return mins < 60 ? rt("record.duration.min", { m: mins }) : rt("record.duration.hm", { h: Math.floor(mins / 60), m: mins % 60 });
}
