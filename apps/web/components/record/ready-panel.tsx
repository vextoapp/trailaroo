"use client";
import { formatDistance } from "@trailaroo/core/client";
import type { FollowTrail } from "@trailaroo/core/navigation";
import { ot } from "@trailaroo/core/offline-i18n";
import { rt } from "@trailaroo/core/record-i18n";
import { ACTIVITIES, type Activity, presetFor, type RecordFamily } from "@trailaroo/core/recording";
import Link from "next/link";
import { useId, useState } from "react";
import DownloadStateBox from "@/components/downloads/download-state";
import { useHeld, useOnline, type useStart } from "@/components/downloads/use-held";
import { Icon } from "@/components/icon";
import { canDownload, worksOffline } from "@/lib/downloads/index-store";
import { wakeLockSupported } from "@/lib/recorder/wake-lock";

export type StartOptions = { activity: Activity; batterySaver: boolean; autoPauseOn: boolean; offRouteOn: boolean };

const FAMILIES: RecordFamily[] = ["foot", "technical", "bike", "vehicle", "snow", "water"];
const DEFAULT_ACTIVITY: Activity = "hiking";

/** Each family's own defaults (design > Location presets): auto-pause where it has one, wrong-turn alerts for foot, bike and snowshoe. */
const defaultsFor = (activity: Activity) => {
  const p = presetFor(activity);
  return { autoPauseOn: p.autoPauseKmh !== null, offRouteOn: p.offRouteDefault };
};

function Switch({ label, help, checked, onChange }: { label: string; help: string; checked: boolean; onChange: (on: boolean) => void }) {
  const id = useId();
  const helpId = `${id}-help`;
  return (
    <li className="row">
      <div className="grow">
        <label htmlFor={id}><strong>{label}</strong></label>
        <span className="meta" id={helpId}>{help}</span>
      </div>
      {/* biome-ignore lint/a11y/useAriaPropsForRole: a native checkbox already exposes its checked state to the browser */}
      <input id={id} className="switch" type="checkbox" role="switch" aria-describedby={helpId} checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </li>
  );
}

/** Whether the map works offline, before they go. It never stops anyone recording. */
function MapRow({ slug, starter }: { slug: string; starter: ReturnType<typeof useStart> }) {
  const [canKeep] = useState(canDownload); // also false when the browser's small storage is full
  const held = useHeld(slug);
  const online = useOnline();
  const begun = held || starter.asked || starter.lost;
  return (
    <li>
      <div className="row">
        <span className="lead"><Icon id="i-map" /></span>
        <div className="grow">
          <span className="meta">{rt("record.follow.map")}</span>
          {canKeep || held ? (
            <DownloadStateBox slug={slug} starter={starter} onRecord>
              {!worksOffline(held) && !(online && begun) && <p className="meta">{rt("record.follow.needsSignal")}</p>}
            </DownloadStateBox>
          ) : (
            <p className="meta">{ot("map.offlineShort")}</p>
          )}
        </div>
      </div>
    </li>
  );
}

/** Before starting: pick the activity, check the switches, start (docs/mockups/record.html, "Before"). */
export function ReadyPanel({ trail, download, loading, failed, onRetry, starting, keepOpenSeen, onStart }: { trail?: FollowTrail; /** The trail's download. */ download: ReturnType<typeof useStart>; /** The trail to follow is still loading, or couldn't be loaded. */ loading: boolean; failed: boolean; onRetry: () => void; starting: boolean; keepOpenSeen: boolean; onStart: (o: StartOptions) => void }) {
  const [activity, setActivity] = useState<Activity>(DEFAULT_ACTIVITY);
  const [flags, setFlags] = useState(() => ({ batterySaver: false, ...defaultsFor(DEFAULT_ACTIVITY) }));
  const preset = presetFor(activity);
  const wake = wakeLockSupported();
  const pick = (a: Activity) => {
    setActivity(a);
    setFlags((f) => ({ ...f, ...defaultsFor(a) }));
  };

  /** The button goes away as it loads, so focus moves to the heading rather than being lost. */
  const retry = () => {
    onRetry();
    document.querySelector<HTMLElement>("main h1")?.focus({ preventScroll: true });
  };

  return (
    <div className="ready">
      <h1 tabIndex={-1}>{rt("record.title")}</h1>
      <section aria-labelledby="act-h">
        <h2 id="act-h">{rt("record.activity.heading")}</h2>
        {/* One choice across all families: native radios with one name, so one tab stop and the browser's own arrow keys. */}
        <div className="picker" role="radiogroup" aria-labelledby="act-h">
          {FAMILIES.map((family) => (
            <div key={family}>
              <p className="fam-name">{rt(`record.family.${family}`)}</p>
              <div className="chips wrap">
                {ACTIVITIES.filter((a) => presetFor(a).family === family).map((a) => (
                  <label key={a} className="chip">
                    <input type="radio" name="activity" className="visually-hidden" value={a} checked={a === activity} onChange={() => pick(a)} />
                    <span className="family" data-family={family}>
                      <svg aria-hidden="true"><use href={`/icons.svg#f-${family}`} /></svg>
                    </span>
                    {rt(`record.activity.${a}`)}
                  </label>
                ))}
              </div>
            </div>
          ))}
        </div>
      </section>

      {loading && <p className="meta" role="status">{rt("record.follow.loading")}</p>}
      {failed && (
        <div className="notice" data-severity="warning" role="alert">
          <Icon id="i-alert" />
          <div><strong>{rt("record.follow.failed.title")}</strong> {rt("record.follow.failed.body")}</div>
          <div className="actions"><button type="button" className="btn" onClick={retry}>{rt("record.tryAgain")}</button></div>
        </div>
      )}
      <ul className="rows">
        <li>
          <Link className="row" href="/explore" prefetch={false}>
            <span className="lead"><Icon id="i-route" /></span>
            <span className="grow">
              <span className="meta">{rt("record.follow.label")}</span>
              <strong>{trail ? trail.name : rt("record.follow.none")}</strong>
              <span className="meta">
                {trail ? rt("record.follow.meta", { distance: formatDistance(trail.lengthM), kind: rt(trail.routeType === "loop" ? "record.follow.loop" : "record.follow.oneWay") }) : rt("record.follow.noneHelp")}
              </span>
            </span>
            <span className="end">{trail ? rt("record.follow.change") : rt("record.follow.find")}</span>
          </Link>
        </li>
        {trail && <MapRow key={trail.slug} slug={trail.slug} starter={download} />}
      </ul>

      {!keepOpenSeen && (
        <div className="notice" role="note">
          <Icon id="i-info" />
          <div>
            <strong>{rt("record.keepOpen.title")}</strong> {rt("record.keepOpen.body")} {rt(wake ? "record.keepOpen.wake" : "record.keepOpen.noWake")}
          </div>
        </div>
      )}
      {!wake && (
        <div className="notice" data-severity="warning" role="note">
          <Icon id="i-alert" />
          <div>
            <strong>{rt("record.noWake.title")}</strong> {rt("record.noWake.body")}
          </div>
        </div>
      )}

      <ul className="rows settings-rows">
        {preset.autoPauseKmh !== null && (
          <Switch label={rt("record.autoPause.label")} help={rt("record.autoPause.help", { speed: rt("record.speedKmh", { n: preset.autoPauseKmh }) })} checked={flags.autoPauseOn} onChange={(autoPauseOn) => setFlags((f) => ({ ...f, autoPauseOn }))} />
        )}
        <Switch label={rt("record.batterySaver.label")} help={rt("record.batterySaver.help")} checked={flags.batterySaver} onChange={(batterySaver) => setFlags((f) => ({ ...f, batterySaver }))} />
        {trail && <Switch label={rt("record.offRoute.label")} help={rt("record.offRoute.help")} checked={flags.offRouteOn} onChange={(offRouteOn) => setFlags((f) => ({ ...f, offRouteOn }))} />}
      </ul>

      <button type="button" className="btn btn-primary start" disabled={starting || loading} aria-busy={starting} onClick={() => onStart({ activity, ...flags, autoPauseOn: flags.autoPauseOn && preset.autoPauseKmh !== null })}>
        <Icon id="i-play" />
        {rt(starting ? "record.starting" : "record.startRecording")}
      </button>
    </div>
  );
}

/** Another tab of the app is recording: this one can't start a second recording (design > Two tabs). */
export function ElsewherePanel({ onCheck }: { onCheck: () => void }) {
  return (
    <div className="ready">
      <h1 tabIndex={-1}>{rt("record.title")}</h1>
      <div className="notice loud" data-severity="warning" role="alert">
        <Icon id="i-alert" />
        <div>
          <h2>{rt("record.elsewhere.title")}</h2>
          <p>{rt("record.elsewhere.body")}</p>
        </div>
        <div className="actions">
          <button type="button" className="btn" onClick={onCheck}>{rt("record.elsewhere.check")}</button>
        </div>
      </div>
      <button type="button" className="btn btn-primary start" disabled aria-describedby="other-why">
        <Icon id="i-play" />
        {rt("record.startRecording")}
      </button>
      <p className="meta" id="other-why">{rt("record.elsewhere.why")}</p>
    </div>
  );
}
