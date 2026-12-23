// Which way the phone points, for "to your left" and the arrow on the map. Needs no network.

import { ACTIVE_REGION } from "@trailaroo/core/client";

type IosEvent = DeviceOrientationEvent & { webkitCompassHeading?: number };
type AskStatic = { requestPermission?: (absolute?: boolean) => Promise<"granted" | "denied"> };

/** Readings come many times a second and shake by a degree or two: only a change this big is passed on. */
const STEP_DEG = 5;
/** And at most this often: each one redraws the screen. */
const EVERY_MS = 500;

/** Whether the browser asks before giving the compass away (iOS, and newer Chrome). There, ask only when someone uses it. */
export const headingNeedsPermission = (): boolean => typeof DeviceOrientationEvent !== "undefined" && typeof (DeviceOrientationEvent as AskStatic).requestPermission === "function";

/** Asks for the compass where the browser needs that (in a tap handler). True when it may be read. */
export async function askHeadingPermission(): Promise<boolean> {
  if (typeof DeviceOrientationEvent === "undefined") return false;
  const ask = (DeviceOrientationEvent as AskStatic).requestPermission;
  if (!ask) return true;
  try {
    // `true` asks for the compass too, not just tilt (Chrome); iOS takes no notice of it.
    return (await ask.call(DeviceOrientationEvent, true)) === "granted";
  } catch (e) {
    console.error("compass", e);
    return false;
  }
}

/** Calls `on` with the heading in degrees (0 is true north, clockwise) as it changes, until the returned function is called. */
export function watchHeading(on: (deg: number) => void): () => void {
  let last: number | undefined;
  let next = 0;
  let passedAt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pass = () => {
    timer = undefined;
    if (last !== undefined && Math.abs(((next - last + 540) % 360) - 180) < STEP_DEG) return;
    last = next;
    passedAt = Date.now();
    on(next);
  };
  const read = (e: DeviceOrientationEvent) => {
    const ios = (e as IosEvent).webkitCompassHeading;
    // iOS gives the compass heading itself. Elsewhere `alpha` turns the other way, and only an absolute one is from north.
    const top = ios ?? (e.absolute && e.alpha !== null ? 360 - e.alpha : undefined);
    if (top === undefined || top < 0) return; // iOS gives -1 while the compass isn't calibrated
    // The heading is of the top of the phone; held sideways, the top of the screen is another edge. Both kinds are from
    // magnetic north, and every bearing in the app is from true north.
    next = (top + (screen.orientation?.angle ?? 0) + ACTIVE_REGION.declinationDeg) % 360;
    if (timer !== undefined) return;
    const wait = last === undefined ? 0 : passedAt + EVERY_MS - Date.now();
    if (wait <= 0) pass();
    else timer = setTimeout(pass, wait);
  };
  const events = ["deviceorientationabsolute", "deviceorientation"] as const;
  for (const type of events) window.addEventListener(type, read);
  return () => {
    clearTimeout(timer);
    for (const type of events) window.removeEventListener(type, read);
  };
}
