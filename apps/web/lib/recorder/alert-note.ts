import { OFF_ROUTE } from "@trailaroo/core/navigation";
import type { Recording } from "./db";

/**
 * Why leaving the trail might not raise the wrong-turn alert right now, as a string key; undefined when it would, or
 * already has. Every state without a working alert has one, so nobody counts on an alert that isn't coming.
 */
export function alertNote(r: Recording, now: { /** Of the last fix. */ accuracy?: number; autoPaused: boolean }) {
  if (!r.trail) return undefined;
  if (!r.offRouteOn) return "record.alerts.off";
  if (r.state === "paused") return "record.offRoute.pausedBody";
  if (!r.armed) return "record.alerts.notYet";
  if (r.offRoute?.off) return r.onPurpose ? "record.offRoute.quiet" : undefined;
  if (r.inBreak) return "record.alerts.held";
  if (now.autoPaused) return "record.alerts.resting";
  return now.accuracy !== undefined && now.accuracy > OFF_ROUTE.maxAccuracyM ? "record.alerts.weak" : undefined;
}
