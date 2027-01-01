"use client";
import { formatDistance } from "@trailaroo/core/client";
import { rt } from "@trailaroo/core/record-i18n";
import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/icon";
import { compassText, degreesText, whereText } from "./direction";
import type { Way } from "./route-back";

/**
 * "You're 40 m off the trail" (docs/mockups/record.html). Always mounted while following: its one live region says once
 * that they've left the trail, and once that they're back, not every time the distance changes. It never takes focus. While paused nobody checks the trail, so
 * it gives no distance, here or read out; resuming while still off says how far again.
 */
export function OffRouteBanner({ way, quiet, onMap, paused, heading, onRouteBack, onPurpose }: { /** The way back to the trail; undefined while on it. */ way?: Way; /** Off it on purpose. */ quiet: boolean; /** There's a map to draw the way back on. */ onMap: boolean; paused: boolean; heading?: number; onRouteBack: () => void; onPurpose: () => void }) {
  const [said, setSaid] = useState("");
  const off = way !== undefined;
  const was = useRef(false);
  const words = way && { distance: formatDistance(way.distM), compass: compassText(way.bearing), bearing: degreesText(way.bearing) };
  // biome-ignore lint/correctness/useExhaustiveDependencies: on purpose, said once each time they leave, come back, pause or resume, not as the distance changes
  useEffect(() => {
    if (off && quiet) setSaid(rt("record.offRoute.quiet"));
    else if (off && paused) setSaid(rt("record.offRoute.paused"));
    else if (off && words) setSaid(rt("record.offRoute.announce", words));
    else if (was.current) setSaid(rt("record.backOnRoute"));
    was.current = off;
  }, [off, quiet, paused]);
  return (
    <>
      <p className="visually-hidden" role="status" aria-live="polite">{said}</p>
      {off && quiet && <p className="meta">{rt("record.offRoute.quiet")}</p>}
      {way && words && !quiet && (
        <div className="notice loud" data-severity="danger">
          <Icon id="i-alert" />
          <div>
            <h2>{paused ? rt("record.offRoute.paused") : rt("record.offRoute", words)}</h2>
            <p>{paused ? rt("record.offRoute.pausedBody") : heading === undefined ? rt("record.offRoute.bodyCompass", words) : rt("record.offRoute.body", { ...words, where: whereText(way.bearing, heading) })}{onMap && !paused && ` ${rt("record.offRoute.onMap")}`}</p>
          </div>
          <div className="actions">
            <button type="button" className="btn btn-primary" onClick={onRouteBack}>{rt("record.offRoute.routeBack")}</button>
            {!paused && <button type="button" className="btn" onClick={onPurpose}>{rt("record.offRoute.onPurpose")}</button>}
          </div>
        </div>
      )}
    </>
  );
}
