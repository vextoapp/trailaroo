"use client";
import { APP_NAME, DEFAULT_LOCALE } from "@trailaroo/core/client";
import { rt } from "@trailaroo/core/record-i18n";
import { Icon } from "@/components/icon";
import type { LiveSnapshot } from "@/lib/recorder/recorder";

const time = new Intl.DateTimeFormat(DEFAULT_LOCALE, { hour: "numeric", minute: "2-digit" });

type AlertProps = { severity: "danger" | "warning"; role?: "alert" | "status"; icon: string; title: string; body: string; onTryAgain?: () => void };

function Alert({ severity, role = "alert", icon, title, body, onTryAgain }: AlertProps) {
  return (
    <div className="notice loud" data-severity={severity} role={role}>
      <Icon id={icon} />
      <div>
        <h3>{title}</h3>
        <p>{body}</p>
      </div>
      {onTryAgain && (
        <div className="actions"><button type="button" className="btn btn-primary" onClick={onTryAgain}>{rt("record.tryAgain")}</button></div>
      )}
    </div>
  );
}

/**
 * Everything that means the track isn't being kept, or isn't being kept right now. Never hidden: each one is an
 * alert (read out at once) until it's fixed, and says what to do.
 */
export function RecordAlerts({ snap, onTryAgain }: { snap: LiveSnapshot; onTryAgain: () => void }) {
  const lastAt = snap.recording?.lastFixAt;
  const when = lastAt === undefined ? undefined : time.format(lastAt);
  return (
    <>
      {snap.gpsError === "denied" && <Alert severity="danger" icon="i-alert" title={rt("record.gps.denied.title")} body={rt("record.gps.denied.body", { app: APP_NAME })} />}
      {(snap.gpsError === "unavailable" || snap.gpsError === "timeout") && (
        <Alert
          severity="warning"
          icon="i-cloud-off"
          title={rt("record.gps.unavailable.title")}
          body={when ? rt("record.gps.unavailable.body", { time: when }) : rt("record.gps.unavailable.none")}
        />
      )}
      {snap.storageFull && <Alert severity="danger" icon="i-alert" title={rt("record.storageFull.title")} body={rt("record.storageFull.body")} onTryAgain={onTryAgain} />}
      {snap.writeFailed && !snap.storageFull && (
        <Alert severity="danger" icon="i-alert" title={rt("record.writeFailed.title")} body={rt("record.writeFailed.body")} onTryAgain={onTryAgain} />
      )}
      {snap.autoPaused && snap.recording?.state === "recording" && (
        <Alert severity="warning" role="status" icon="i-pause" title={rt("record.autoPaused.title")} body={rt("record.autoPaused.body")} />
      )}
    </>
  );
}
