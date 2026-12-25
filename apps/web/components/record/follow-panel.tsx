"use client";
import { formatDistance, distanceM as metresBetween, type Position } from "@trailaroo/core/client";
import { onTrailAt, progressOf } from "@trailaroo/core/following";
import { bearingDeg, type FollowTrail, inSeparatePieces, nearestOnTrail, OFF_ROUTE, sunset, timeToGoS } from "@trailaroo/core/navigation";
import { rt } from "@trailaroo/core/record-i18n";
import { unrecordedS } from "@trailaroo/core/recording";
import type { CSSProperties } from "react";
import { Icon } from "@/components/icon";
import type { alertNote } from "@/lib/recorder/alert-note";
import type { Recording } from "@/lib/recorder/db";
import { durationText, timeText } from "@/lib/recorder/format";
import { compassText } from "./direction";

function Stat({ value, label }: { value?: string; label: string }) {
  return (
    <div className="stat">
      <span className="value">
        {value ?? (
          <>
            <span aria-hidden="true">–</span>
            <span className="visually-hidden">{rt("record.stat.na")}</span>
          </>
        )}
      </span>
      <span className="label">{label}</span>
    </div>
  );
}

/**
 * What the sunset line counts: to the `end`; to the end and back (`return`); `straight` back to where they started, the
 * shortest it can be; or back from the far end of a one-way trail, in case that's what they do (`ifBack`).
 */
const SUN = {
  end: ["record.sun.before.title", "record.sun.before.body", "record.sun.after.title", "record.sun.after.body"],
  return: ["record.sun.before.title", "record.sun.before.return", "record.sun.after.title", "record.sun.after.return"],
  straight: ["record.sun.before.straight.title", "record.sun.before.straight", "record.sun.after.straight.title", "record.sun.after.straight"],
  ifBack: ["record.sun.before.ifBack.title", "record.sun.before.ifBack", "record.sun.after.ifBack.title", "record.sun.after.body"],
} as const;

/** Whether they're back before the sun goes, at the pace so far. */
function SunLine({ backS, now, at, counts }: { backS: number; now: number; at: Position; counts: keyof typeof SUN }) {
  const sun = sunset(new Date(now), at)?.getTime();
  if (sun === undefined) return null;
  const spareS = (sun - now) / 1000 - backS;
  const late = spareS < 0;
  const duration = durationText(Math.abs(spareS));
  const [beforeTitle, before, afterTitle, after] = SUN[counts];
  return (
    <p className={late ? "sun-late" : undefined}>
      <Icon small id="i-sunset" />{" "}
      <strong>{late ? rt(afterTitle, { duration }) : rt(beforeTitle)}</strong>{" "}
      {late ? rt(after, { time: timeText(sun) }) : rt(before, { duration })}
    </p>
  );
}

type Props = { rec: Recording; trail: FollowTrail; movingS: number; distanceM: number; now: number; at?: Position; /** Where the recording started. */ start?: Position; /** Why a wrong turn might not raise the alert. */ note?: ReturnType<typeof alertNote> };

/**
 * How far along the followed trail (docs/mockups/record.html): done, to go, time to go and sunset, as text. Someone
 * who has turned back sees the way back instead, someone who finished a loop away from where they started sees how far
 * off that is, and until it's clear which way they're going it says so rather than guess. The same when the place on the
 * trail is old, or the trail's map is in separate pieces. Under it, why a wrong turn might not raise the alert, unless
 * something else on the screen says so already.
 */
export function FollowPanel({ rec, trail, movingS, distanceM, now, at, start, note }: Props) {
  const p = rec.following && progressOf(rec.following, trail);
  const pieces = inSeparatePieces(trail);
  /** Not on the trail yet: how far away it is, and what starts there. */
  const away = (from: Position) => {
    const to = nearestOnTrail(from, trail);
    const starts = pieces ? (rec.offRouteOn ? "record.progress.away.alerts" : undefined) : rec.offRouteOn ? "record.progress.away.both" : "record.progress.away.progress";
    const distM = metresBetween(from, to);
    // While paused no fix is looked at, so being close says nothing about how accurate GPS is.
    if (distM <= OFF_ROUTE.triggerM && rec.state !== "paused") return <p>{rt("record.progress.close")}{starts && ` ${rt(starts)}`}</p>;
    return <p>{rt("record.progress.away", { distance: formatDistance(distM), compass: compassText(bearingDeg(from, to)) })}{starts && ` ${rt(starts)}`}</p>;
  };
  const body = () => {
    if (pieces) return <>{!rec.armed && at && away(at)}<p>{rt("record.progress.pieces")}</p></>;
    if (!p) {
      if (!rec.armed && at) return away(at);
      return <p>{rt(rec.armed && !rec.offRoute?.off && !rec.inBreak ? "record.progress.weak" : "record.progress.notYet")}</p>;
    }
    if (rec.beenBack) return <p><strong>{rt(p.finished ? "record.progress.finished.back" : "record.progress.back")}</strong></p>;
    // The pace is over everything walked, not the place on the trail: that's the same only when they started at its start.
    // Time in a gap has no recorded distance, so it's left out, or the pace would come out too slow.
    const pacedS = Math.max(0, movingS - unrecordedS(rec));
    const sunLine = (leftM: number, counts: keyof typeof SUN) => {
      const backS = timeToGoS(leftM, pacedS, distanceM);
      return backS !== null && at && <SunLine backS={backS} now={now} at={at} counts={counts} />;
    };
    if (p.finished) {
      const leftM = at && start && metresBetween(at, start);
      return (
        <>
          <p><strong>{rt("record.progress.finished")}</strong>{leftM !== undefined && ` ${rt("record.progress.finished.away", { distance: formatDistance(leftM) })}`}</p>
          {leftM !== undefined && sunLine(leftM, "straight")}
        </>
      );
    }
    if (!onTrailAt(rec.following, at)) return <p>{rt("record.progress.moved")}</p>;
    if (p.toGoM === null || p.returnM === null) return <p>{rt("record.progress.unclear")}</p>;
    if (p.atEnd) {
      return (
        <>
          <p><strong>{rt("record.progress.end")}</strong> {rt("record.progress.end.back", { distance: formatDistance(p.returnM) })}</p>
          {sunLine(p.returnM, "ifBack")}
        </>
      );
    }
    const goS = timeToGoS(p.toGoM, pacedS, distanceM);
    const back = p.towards === "start";
    return (
      <>
        <div className="stats small" style={{ "--cols": back ? 2 : 3 } as CSSProperties}>
          {p.doneM !== null && <Stat value={formatDistance(p.doneM)} label={rt("record.progress.done")} />}
          <Stat value={formatDistance(p.toGoM)} label={rt(back ? "record.progress.toStart" : "record.progress.toGo")} />
          <Stat value={goS === null ? undefined : durationText(goS)} label={rt("record.progress.time")} />
        </div>
        {p.doneM !== null && (
          <div className="track-bar" aria-hidden="true"><i style={{ width: `${(100 * p.doneM) / Math.max(1, p.doneM + p.toGoM)}%` }} /></div>
        )}
        {back && <p>{rt("record.progress.turned")}</p>}
        {sunLine(p.returnM, p.returnM > p.toGoM ? "return" : "end")}
      </>
    );
  };
  const said = note === "record.offRoute.pausedBody" || note === "record.offRoute.quiet" || (note === "record.alerts.notYet" && at !== undefined);
  return (
    <section className="progress" aria-label={rt("record.progress.heading")}>
      {body()}
      {note && !said && <p>{rt(note)}</p>}
    </section>
  );
}

/** The pocket screen's line about what's left: "3.6 km to go". */
export function toGoText(rec: Recording, at: Position | undefined): string | undefined {
  const p = rec.trail && onTrailAt(rec.following, at) && progressOf(rec.following, rec.trail);
  if (!p || p.toGoM === null || p.finished) return undefined;
  return rt(p.towards === "start" ? "record.pocket.toStart" : "record.pocket.toGo", { distance: formatDistance(p.toGoM) });
}
