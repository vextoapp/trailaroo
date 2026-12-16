"use client";
import { APP_NAME, DEFAULT_LOCALE } from "@trailaroo/core/client";
import { rt } from "@trailaroo/core/record-i18n";
import { Icon } from "@/components/icon";
import type { LiveSnapshot } from "@/lib/recorder/recorder";

const time = new Intl.DateTimeFormat(DEFAULT_LOCALE, { hour: "numeric", minute: "2-digit" });

/**
 * Everything that means the track isn't being kept, or isn't being kept right now. Never hidden: each one is an
 * alert (read out at once) until it's fixed, and says what to do.
 */
export function RecordAlerts({ snap, onTryAgain }: { snap: LiveSnapshot; onTryAgain: () => void }) {
  const lastAt = snap.recording?.lastFixAt;
  const when = lastAt === undefined ? undefined : time.format(lastAt);
  return (
    <>
      {snap.gpsError === "denied" && (
        <div className="notice loud" data-severity="danger" role="alert">
          <Icon id="i-alert" />
          <div>
            <h3>{rt("record.gps.denied.title")}</h3>
            <p>{rt("record.gps.denied.body", { app: APP_NAME })}</p>
          </div>
        </div>
      )}
      {(snap.gpsError === "unavailable" || snap.gpsError === "timeout") && (
        <div className="notice loud" data-severity="warning" role="alert">
          <Icon id="i-cloud-off" />
          <div>
            <h3>{rt("record.gps.unavailable.title")}</h3>
            <p>{when ? rt("record.gps.unavailable.body", { time: when }) : rt("record.gps.unavailable.none")}</p>
          </div>
        </div>
      )}
      {snap.storageFull && (
        <div className="notice loud" data-severity="danger" role="alert">
          <Icon id="i-alert" />
          <div>
            <h3>{rt("record.storageFull.title")}</h3>
            <p>{rt("record.storageFull.body")}</p>
          </div>
          <div className="actions"><button type="button" className="btn btn-primary" onClick={onTryAgain}>{rt("record.tryAgain")}</button></div>
        </div>
      )}
      {snap.writeFailed && !snap.storageFull && (
        <div className="notice loud" data-severity="danger" role="alert">
          <Icon id="i-alert" />
          <div>
            <h3>{rt("record.writeFailed.title")}</h3>
            <p>{rt("record.writeFailed.body")}</p>
          </div>
          <div className="actions"><button type="button" className="btn btn-primary" onClick={onTryAgain}>{rt("record.tryAgain")}</button></div>
        </div>
      )}
      {snap.autoPaused && snap.recording?.state === "recording" && (
        <div className="notice loud" data-severity="warning" role="status">
          <Icon id="i-pause" />
          <div>
            <h3>{rt("record.autoPaused.title")}</h3>
            <p>{rt("record.autoPaused.body")}</p>
          </div>
        </div>
      )}
    </>
  );
}
