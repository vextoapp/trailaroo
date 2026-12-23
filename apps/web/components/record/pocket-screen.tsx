"use client";
import { rt } from "@trailaroo/core/record-i18n";
import { useEffect, useRef } from "react";
import type { Recording } from "@/lib/recorder/db";
import type { LiveSnapshot } from "@/lib/recorder/recorder";

/** Off the followed trail, with alerts on and not on purpose: say so. Not while paused, when nothing checks if that's still true. */
const showOffRoute = (r: Recording | undefined): boolean => !!r?.offRoute?.off && r.offRouteOn && !r.onPurpose && r.state !== "paused";

/** The one line to show on the black screen when the track isn't being kept, or they're off the trail (the alerts behind the modal can't be seen). */
export function pocketAlert(s: Pick<LiveSnapshot, "recording" | "gpsError" | "storageFull" | "writeFailed">): string | undefined {
  if (s.storageFull) return rt("record.pocket.alert.storageFull");
  if (s.writeFailed) return rt("record.pocket.alert.writeFailed");
  if (s.gpsError === "denied") return rt("record.pocket.alert.denied");
  if (s.gpsError) return rt("record.pocket.alert.gps");
  if (showOffRoute(s.recording)) return rt("record.pocket.alert.offRoute");
  return undefined;
}

/**
 * A black screen with big numbers, to save an OLED phone's battery while it records in a pocket or on a pack strap
 * (docs/mockups/record.html, "Pocket"). A modal <dialog>: the page behind can't be reached, Escape and the button close it.
 */
export function PocketScreen({ time, distance, toGo, alert, note, onClose }: { time: string; distance: string; /** What's left of the followed trail. */ toGo?: string; alert?: string; /** Why a wrong turn might not raise the alert. */ note?: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    // No close() on the way out: removing the dialog takes it out of the top layer, and a late "close" event would shut it again.
  }, []);
  return (
    <dialog ref={ref} className="pocket" aria-label={rt("record.pocket.label")} onClose={onClose}>
      {alert && <p className="alert" role="alert">{alert}</p>}
      <div>
        <p className="value">{time}</p>
        <p className="label">{rt("record.stat.time")}</p>
      </div>
      <div>
        <p className="value">{distance}</p>
        <p className="label">{rt("record.stat.distance")}</p>
        {toGo && <p className="label">{toGo}</p>}
      </div>
      {note && !alert && <p className="note">{note}</p>}
      <button type="button" className="unlock" onClick={onClose}>{rt("record.pocket.unlock")}</button>
    </dialog>
  );
}
