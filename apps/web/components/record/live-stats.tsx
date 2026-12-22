"use client";
import { DEFAULT_LOCALE, formatDistance } from "@trailaroo/core/client";
import { rt } from "@trailaroo/core/record-i18n";
import { type Fix, type Point, type Preset, recentPaceSPerKm, type TrackStats } from "@trailaroo/core/recording";
import type { CSSProperties, ReactNode } from "react";
import { Icon } from "@/components/icon";
import type { Recording } from "@/lib/recorder/db";
import { clock, paceText, speedText } from "@/lib/recorder/format";

const number = new Intl.NumberFormat(DEFAULT_LOCALE, { maximumFractionDigits: 0 });

/** "40 s", "4 min", "1 h 5 min": seconds under a minute, then minutes. */
const minutes = (ms: number) => {
  const s = Math.round(ms / 1000);
  if (s < 60) return rt("record.duration.sec", { s: Math.max(1, s) });
  const m = Math.max(1, Math.round(ms / 60_000));
  return m < 60 ? rt("record.duration.min", { m }) : rt("record.duration.hm", { h: Math.floor(m / 60), m: m % 60 });
};

/** The clock numbers the panel and the pocket screen share: elapsed time, moving time and distance, moving on every second. */
export function liveNumbers(rec: Recording, stats: TrackStats | undefined, statsAt: number, autoPaused: boolean, now: number) {
  const elapsedS = Math.max(0, ((rec.endedAt ?? now) - rec.startedAt) / 1000);
  // Stats are worked out at most every 5 s; the moving clock carries on from there while the person is moving.
  const moving = rec.state === "recording" && !autoPaused;
  const movingS = stats ? Math.min(elapsedS, stats.movingS + (moving ? Math.max(0, now - statsAt) / 1000 : 0)) : elapsedS;
  return { elapsedS, movingS, distanceM: stats?.distanceM ?? 0 };
}

/** A dash on screen, "Not available yet" to a screen reader. */
const NA = (
  <>
    <span aria-hidden="true">–</span>
    <span className="visually-hidden">{rt("record.stat.na")}</span>
  </>
);

function Stat({ value, label }: { value: ReactNode; label: string }) {
  return (
    <div className="stat">
      <span className="value">{value}</span>
      <span className="label">{label}</span>
    </div>
  );
}

type Props = {
  rec: Recording;
  stats?: TrackStats;
  statsAt: number;
  preset: Preset;
  points: Point[];
  lastFix?: Fix;
  autoPaused: boolean;
  now: number;
  /** The battery and screen line, then the buttons. */
  children: ReactNode;
};

/**
 * The text version of the live map: time, distance, pace or speed, climb and gaps, as words and numbers
 * (docs/mockups/record.html). Climb comes from GPS altitude, so it's labelled approximate.
 */
export function LiveStats({ rec, stats, statsAt, preset, points, lastFix, autoPaused, now, children }: Props) {
  const { elapsedS, movingS, distanceM } = liveNumbers(rec, stats, statsAt, autoPaused, now);
  const pace = preset.mainStat === "time" ? undefined : recentPaceSPerKm(points, now, [...rec.pauses, ...rec.gaps]);
  const high = lastFix?.ele ?? points.at(-1)?.ele ?? null;
  const closed = rec.gaps.filter((g) => g.to > g.from);
  const gapMs = closed.reduce((sum, g) => sum + (g.to - g.from), 0);
  return (
    <section className="panel" aria-labelledby="live-h" data-text-version>
      <h2 id="live-h" className="visually-hidden">{rt("record.live.heading")}</h2>
      <div className="stats big" style={{ "--cols": preset.mainStat === "time" ? 2 : 3 } as CSSProperties}>
        <Stat value={clock(elapsedS)} label={rt("record.stat.time")} />
        <Stat value={formatDistance(distanceM)} label={rt("record.stat.distance")} />
        {preset.mainStat === "pace" && <Stat value={pace == null ? NA : paceText(pace)} label={rt("record.stat.pace")} />}
        {preset.mainStat === "speed" && <Stat value={pace == null ? NA : speedText(pace)} label={rt("record.stat.speed")} />}
      </div>
      <div className="stats small">
        <Stat value={clock(movingS)} label={rt("record.stat.moving")} />
        <Stat value={stats ? number.format(stats.gainM) : NA} label={rt("record.stat.up")} />
        <Stat value={stats ? number.format(stats.lossM) : NA} label={rt("record.stat.down")} />
        <Stat value={high === null ? NA : number.format(high)} label={rt("record.stat.high")} />
      </div>
      <p className="meta">{rt("record.stat.climbNote")}</p>
      {rec.state === "paused" && (
        <p className="paused-note"><Icon small id="i-pause" />{rt(rec.trail && rec.offRouteOn ? "record.paused.noteFollowing" : "record.paused.note")}</p>
      )}
      {rec.state === "recording" && autoPaused && (
        <p className="paused-note"><Icon small id="i-pause" />{rt("record.autoPaused.note")}</p>
      )}
      {stats && stats.estimatedM > 0 && <p className="meta">{rt("record.stat.estimated", { distance: formatDistance(stats.estimatedM) })}</p>}
      {closed.length > 0 && (
        <p className="meta">{closed.length === 1 ? rt("record.gaps.one", { duration: minutes(gapMs) }) : rt("record.gaps.many", { n: closed.length, duration: minutes(gapMs) })}</p>
      )}
      {children}
    </section>
  );
}
