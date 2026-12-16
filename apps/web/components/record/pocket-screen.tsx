"use client";
import { rt } from "@trailaroo/core/record-i18n";
import { useEffect, useRef } from "react";

/**
 * A black screen with big numbers, to save an OLED phone's battery while it records in a pocket or on a pack strap
 * (docs/mockups/record.html, "Pocket"). A modal <dialog>: the page behind can't be reached, Escape and the button close it.
 */
export function PocketScreen({ time, distance, onClose }: { time: string; distance: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    // No close() on the way out: removing the dialog takes it out of the top layer, and a late "close" event would shut it again.
  }, []);
  return (
    <dialog ref={ref} className="pocket" aria-label={rt("record.pocket.label")} onClose={onClose}>
      <div>
        <p className="value">{time}</p>
        <p className="label">{rt("record.stat.time")}</p>
      </div>
      <div>
        <p className="value">{distance}</p>
        <p className="label">{rt("record.stat.distance")}</p>
      </div>
      <button type="button" className="unlock" onClick={onClose}>{rt("record.pocket.unlock")}</button>
    </dialog>
  );
}
