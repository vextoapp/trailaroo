"use client";
import { DEFAULT_LOCALE, formatDistance } from "@trailaroo/core/client";
import { rt } from "@trailaroo/core/record-i18n";
import { type Fix, type Point, type Preset, recentPaceSPerKm, type TrackStats } from "@trailaroo/core/recording";
import type { CSSProperties, ReactNode } from "react";
import { Icon } from "@/components/icon";
import type { Recording } from "@/lib/recorder/db";
import { clock, paceText, speedText } from "@/lib/recorder/format";

const number = new Intl.NumberFormat(DEFAULT_LOCALE, { maximumFractionDigits: 0 });

/** "4 min", "1 h 5 min": gaps are over a minute, so minutes are the unit. */
const minutes = (ms: number) => {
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
  const pace = preset.mainStat === "time" ? undefined : recentPaceSPerKm(points, now);
  const high = lastFix?.ele ?? points.at(-1)?.ele ?? null;
  const closed = rec.gaps.filter((g) => g.to > g.from);
  const gapMs = closed.reduce((sum, g) => sum + (g.to - g.from), 0);
  return (
    <section className="panel" aria-labelledby="live-h" data-text-version>
      <h2 id="live-h" className="visually-hidden">{rt("record.live.heading")}</h2>
      <div className="stats big" style={{ "--cols": preset.mainStat === "time" ? 2 : 3 } as CSSProperties}>
        <div className="stat"><span className="value">{clock(elapsedS)}</span><span className="label">{rt("record.stat.time")}</span></div>
        <div className="stat"><span className="value">{formatDistance(distanceM)}</span><span className="label">{rt("record.stat.distance")}</span></div>
        {preset.mainStat === "pace" && <div className="stat"><span className="value">{paceText(pace ?? null)}</span><span className="label">{rt("record.stat.pace")}</span></div>}
        {preset.mainStat === "speed" && <div className="stat"><span className="value">{speedText(pace ?? null)}</span><span className="label">{rt("record.stat.speed")}</span></div>}
      </div>
      <div className="stats small">
        <div className="stat"><span className="value">{clock(movingS)}</span><span className="label">{rt("record.stat.moving")}</span></div>
        <div className="stat"><span className="value">{stats ? number.format(stats.gainM) : "–"}</span><span className="label">{rt("record.stat.up")}</span></div>
        <div className="stat"><span className="value">{stats ? number.format(stats.lossM) : "–"}</span><span className="label">{rt("record.stat.down")}</span></div>
        <div className="stat"><span className="value">{high === null ? "–" : number.format(high)}</span><span className="label">{rt("record.stat.high")}</span></div>
      </div>
      <p className="meta">{rt("record.stat.climbNote")}</p>
      {rec.state === "paused" && (
        <p className="paused-note"><Icon small id="i-pause" />{rt("record.paused.note")}</p>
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
