import { OFF_ROUTE } from "@trailaroo/core/navigation";
import type { Recording } from "./db";
import type { LiveSnapshot } from "./recorder";

type Now = { /** Of the last fix since the page opened; undefined until there is one. */ accuracy?: number; autoPaused: boolean } & Partial<Pick<LiveSnapshot, "gpsError" | "storageFull" | "writeFailed">>;

/**
 * Why leaving the trail might not raise the wrong-turn alert right now, as a string key; undefined when it would, or
 * already has. Every state without a working alert has one, so nobody counts on an alert that isn't coming.
 */
export function alertNote(r: Recording, now: Now) {
  if (!r.trail) return undefined;
  if (!r.offRouteOn) return "record.alerts.off";
  if (r.state === "paused") return "record.offRoute.pausedBody";
  if (r.offRoute?.off) return r.onPurpose ? "record.offRoute.quiet" : undefined;
  // Only a stored fix is checked against the trail.
  if (now.storageFull || now.writeFailed || now.gpsError === "denied") return "record.alerts.stopped";
  if (now.gpsError) return "record.alerts.waiting";
  if (!r.armed) return "record.alerts.notYet";
  if (now.accuracy === undefined) return "record.alerts.waiting";
  if (r.inBreak) return "record.alerts.held";
  if (now.autoPaused) return "record.alerts.resting";
  return now.accuracy > OFF_ROUTE.maxAccuracyM ? "record.alerts.weak" : undefined;
}
