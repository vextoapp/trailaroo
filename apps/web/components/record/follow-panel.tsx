"use client";
import { formatDistance, distanceM as metresBetween, type Position } from "@trailaroo/core/client";
import { onTrailAt, progressOf } from "@trailaroo/core/following";
import { bearingDeg, type FollowTrail, nearestOnTrail, sunset, timeToGoS } from "@trailaroo/core/navigation";
import { rt } from "@trailaroo/core/record-i18n";
import { unrecordedS } from "@trailaroo/core/recording";
import type { CSSProperties } from "react";
import { Icon } from "@/components/icon";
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

/** Whether they're back before the sun goes, at the pace so far. `andBack`: the way back from the end is counted too. */
function SunLine({ backS, now, at, andBack }: { backS: number; now: number; at: Position; andBack: boolean }) {
  const sun = sunset(new Date(now), at)?.getTime();
  if (sun === undefined) return null;
  const spareS = (sun - now) / 1000 - backS;
  const duration = durationText(Math.abs(spareS));
  return (
    <p className={spareS < 0 ? "sun-late" : undefined}>
      <Icon small id="i-sunset" />{" "}
      <strong>{spareS < 0 ? rt("record.sun.after.title", { duration }) : rt("record.sun.before.title")}</strong>{" "}
      {spareS < 0
        ? rt(andBack ? "record.sun.after.return" : "record.sun.after.body", { time: timeText(sun) })
        : rt(andBack ? "record.sun.before.return" : "record.sun.before.body", { duration })}
    </p>
  );
}

type Props = { rec: Recording; trail: FollowTrail; movingS: number; distanceM: number; now: number; at?: Position };

/**
 * How far along the followed trail (docs/mockups/record.html): done, to go, time to go and sunset, as text. Someone
 * who has turned back sees the way back instead, and until it's clear which way they're going it says so rather than guess.
 * The same when the place on the trail is old, or a break in the mapped trail hides what's left.
 */
export function FollowPanel({ rec, trail, movingS, distanceM, now, at }: Props) {
  const p = rec.following && progressOf(rec.following, trail);
  const body = () => {
    if (!p) {
      if (!at) return <p>{rt("record.progress.notYet")}</p>;
      const to = nearestOnTrail(at, trail);
      return <p>{rt("record.progress.away", { distance: formatDistance(metresBetween(at, to)), compass: compassText(bearingDeg(at, to)) })}</p>;
    }
    if (p.finished) return <p><strong>{rt("record.progress.finished")}</strong></p>;
    if (p.broken) return <p>{rt("record.progress.broken")}</p>;
    if (!onTrailAt(rec.following, at)) return <p>{rt("record.progress.moved")}</p>;
    if (p.toGoM === null || p.returnM === null) return <p>{rt("record.progress.unclear")}</p>;
    // The pace is over everything walked, not the place on the trail: that's the same only when they started at its start.
    // Time in a gap has no recorded distance, so it's left out, or the pace would come out too slow.
    const pacedS = Math.max(0, movingS - unrecordedS(rec));
    const goS = timeToGoS(p.toGoM, pacedS, distanceM);
    const backS = timeToGoS(p.returnM, pacedS, distanceM);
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
        {backS !== null && at && <SunLine backS={backS} now={now} at={at} andBack={p.returnM > p.toGoM} />}
      </>
    );
  };
  return (
    <section className="progress" aria-label={rt("record.progress.heading")}>
      {body()}
    </section>
  );
}

/** The pocket screen's line about what's left: "3.6 km to go". */
export function toGoText(rec: Recording, at: Position | undefined): string | undefined {
  const p = rec.trail && onTrailAt(rec.following, at) && progressOf(rec.following, rec.trail);
  if (!p || p.toGoM === null || p.finished) return undefined;
  return rt(p.towards === "start" ? "record.pocket.toStart" : "record.pocket.toGo", { distance: formatDistance(p.toGoM) });
}
