"use client";
import { formatDistance } from "@trailaroo/core/client";
import type { FollowTrail } from "@trailaroo/core/navigation";
import { rt } from "@trailaroo/core/record-i18n";
import { ACTIVITIES, type Activity, presetFor, type RecordFamily } from "@trailaroo/core/recording";
import Link from "next/link";
import { type KeyboardEvent, useId, useState } from "react";
import { Icon } from "@/components/icon";
import { wakeLockSupported } from "@/lib/recorder/wake-lock";

export type StartOptions = { activity: Activity; batterySaver: boolean; autoPauseOn: boolean; offRouteOn: boolean };

const FAMILIES: RecordFamily[] = ["foot", "technical", "bike", "vehicle", "snow", "water"];
const DEFAULT_ACTIVITY: Activity = "hiking";
/** Activities in the order they're shown, family by family: the order the arrow keys walk. */
const ORDER: Activity[] = FAMILIES.flatMap((family) => ACTIVITIES.filter((a) => presetFor(a).family === family));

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

/** Before starting: pick the activity, check the switches, start (docs/mockups/record.html, "Before"). */
export function ReadyPanel({ trail, starting, keepOpenSeen, onStart }: { trail?: FollowTrail; starting: boolean; keepOpenSeen: boolean; onStart: (o: StartOptions) => void }) {
  const [activity, setActivity] = useState<Activity>(DEFAULT_ACTIVITY);
  const [flags, setFlags] = useState(() => ({ batterySaver: false, ...defaultsFor(DEFAULT_ACTIVITY) }));
  const preset = presetFor(activity);
  const wake = wakeLockSupported();
  const pick = (a: Activity) => {
    setActivity(a);
    setFlags((f) => ({ ...f, ...defaultsFor(a) }));
  };

  const onKeys = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (step === undefined) return;
    e.preventDefault();
    const next = ORDER[(ORDER.indexOf(activity) + step + ORDER.length) % ORDER.length] as Activity;
    pick(next);
    e.currentTarget.querySelector<HTMLElement>(`[data-activity="${next}"]`)?.focus();
  };

  return (
    <div className="ready">
      <h1 tabIndex={-1}>{rt("record.title")}</h1>
      <section aria-labelledby="act-h">
        <h2 id="act-h">{rt("record.activity.heading")}</h2>
        {/* One choice across all families: a radio group with roving focus and arrow keys. */}
        <div className="picker" role="radiogroup" aria-labelledby="act-h" onKeyDown={onKeys}>
          {FAMILIES.map((family) => (
            <div key={family}>
              <p className="fam-name">{rt(`record.family.${family}`)}</p>
              <div className="chips wrap">
                {ORDER.filter((a) => presetFor(a).family === family).map((a) => (
                  // biome-ignore lint/a11y/useSemanticElements: a pill button in a radio group; a native radio would lose the chip look and layout
                  <button key={a} type="button" role="radio" aria-checked={a === activity} tabIndex={a === activity ? 0 : -1} data-activity={a} className="chip" onClick={() => pick(a)}>
                    <span className="family" data-family={family}>
                      <svg aria-hidden="true"><use href={`/icons.svg#f-${family}`} /></svg>
                    </span>
                    {rt(`record.activity.${a}`)}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      </section>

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

      <button type="button" className="btn btn-primary start" disabled={starting} aria-busy={starting} onClick={() => onStart({ activity, ...flags, autoPauseOn: flags.autoPauseOn && preset.autoPauseKmh !== null })}>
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
