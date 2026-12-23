"use client";
import { distanceM, formatDistance, type Position } from "@trailaroo/core/client";
import { onTrailAt, progressOf } from "@trailaroo/core/following";
import { bearingDeg, toDms } from "@trailaroo/core/navigation";
import { rt } from "@trailaroo/core/record-i18n";
import { Sheet } from "@/components/explore/sheet";
import { Icon } from "@/components/icon";
import type { Recording } from "@/lib/recorder/db";
import { durationText, timeText } from "@/lib/recorder/format";
import { compassText, degreesText } from "./direction";

/** A position older than this is called old: the person may have moved since. */
const OLD_MS = 60_000;

export type LastPosition = { t: number; lon: number; lat: number; accuracy: number };

/**
 * How far back the trail's start is (it may not be at a road): along the trail while they're on it and that's known, else in a
 * straight line. The place on the trail can be old (poor GPS, a pause), so it only counts close to where they are now.
 */
function startText(rec: Recording, here: LastPosition | undefined): string | undefined {
  if (!rec.trail) return undefined;
  if (!here) return rt("record.emergency.start.unknown");
  const from: Position = [here.lon, here.lat];
  const alongM = onTrailAt(rec.following, from) && !rec.offRoute?.off ? progressOf(rec.following, rec.trail)?.startM : undefined;
  if (alongM !== undefined) return rt("record.emergency.start.along", { distance: formatDistance(alongM) });
  const bearing = bearingDeg(from, rec.trail.start);
  return rt("record.emergency.start.straight", { distance: formatDistance(distanceM(from, rec.trail.start)), bearing: degreesText(bearing), compass: compassText(bearing) });
}

/**
 * What to do and say in an emergency (docs/mockups/record.html). It needs no network: the position is the phone's own,
 * always with its accuracy and age. The app never calls or texts by itself: both are links to the phone's own apps.
 */
export function EmergencySheet({ open, onClose, rec, here, now }: { open: boolean; onClose: () => void; rec: Recording; here?: LastPosition; now: number }) {
  const ageMs = here ? Math.max(0, now - here.t) : 0;
  const old = ageMs > OLD_MS;
  const metres = here ? Math.max(1, Math.round(here.accuracy)) : 0;
  const position = here && `${here.lat.toFixed(5)}, ${here.lon.toFixed(5)}`;
  const taken = here && { age: durationText(ageMs / 1000), time: timeText(here.t) };
  const start = startText(rec, here);
  return (
    <Sheet open={open} onClose={onClose} title={rt("record.emergency")}>
      <a className="btn btn-danger btn-block call" href="tel:000"><Icon id="i-phone" />{rt("record.emergency.call")}</a>
      <p className="meta">{rt("record.emergency.noSignal")}</p>
      <section className="position" aria-labelledby="pos-h">
        <h3 id="pos-h">{here ? rt(old ? "record.emergency.positionOld" : "record.emergency.positionNow", { metres }) : rt("record.emergency.position")}</h3>
        {here && position && taken ? (
          <>
            {old ? (
              <div className="notice" data-severity="warning">
                <Icon id="i-alert" />
                <div><strong>{rt("record.emergency.old.title", taken)}</strong> {rt("record.emergency.old.body")}</div>
              </div>
            ) : (
              <p className="meta">{rt("record.emergency.age", taken)}</p>
            )}
            <div><p className="meta">{rt("record.emergency.decimal")}</p><p className="coords">{position}</p></div>
            <div><p className="meta">{rt("record.emergency.dms")}</p><p className="num"><strong>{toDms(here.lat, here.lon)}</strong></p></div>
            <p className="meta">{rt("record.emergency.readOut")}</p>
          </>
        ) : (
          <div className="notice" data-severity="danger">
            <Icon id="i-alert" />
            <div><strong>{rt("record.emergency.none.title")}</strong> {rt("record.emergency.none.body")}</div>
          </div>
        )}
      </section>
      {(start || taken) && (
        <ul className="rows">
          {start && (
            <li><div className="row"><Icon id="i-flag" /><span className="grow"><strong>{rt("record.emergency.start")}</strong><span className="meta">{start}</span></span></div></li>
          )}
          {position && taken && (
            <li>
              <a className="row" href={`sms:?&body=${encodeURIComponent(rt(old ? "record.emergency.smsOld" : "record.emergency.sms", { position, metres, ...taken }))}`}>
                <Icon id="i-share" />
                <span className="grow"><strong>{rt("record.emergency.text")}</strong><span className="meta">{rt("record.emergency.text.meta")}</span></span>
              </a>
            </li>
          )}
        </ul>
      )}
    </Sheet>
  );
}
