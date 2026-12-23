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

const rad = (d: number) => (d * Math.PI) / 180;
/**
 * Which way (degrees clockwise from north, over the ground) two edges of the phone point when `alpha` is 0: its own top,
 * and the edge that's the top of the screen when that's turned `angle` degrees counter-clockwise (Screen Orientation).
 * Tilt matters: held up sideways and leaning back, that edge isn't a quarter turn from the phone's top over the ground.
 * From the rotation in W3C Device Orientation, A.2; its x axis is the phone's right side and its y axis the top.
 */
function edges(angle: number, beta: number, gamma: number): { own: number; screen: number } {
  const x = [Math.cos(rad(gamma)), Math.sin(rad(beta)) * Math.sin(rad(gamma))] as const;
  const y = [0, Math.cos(rad(beta))] as const;
  const [east, north] = angle === 90 || angle === 270 ? x : y;
  const turn = angle === 180 || angle === 270 ? 180 : 0; // the opposite edge
  const azimuth = (e: number, n: number) => (Math.atan2(e, n) * 180) / Math.PI;
  return { own: azimuth(...y), screen: azimuth(east, north) + turn };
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
    // That's the top of the phone; held sideways, the top of the screen is another edge. Both kinds are from magnetic
    // north, and every bearing in the app is from true north.
    const angle = screen.orientation?.angle ?? 0;
    const { own, screen: edge } = edges(angle, e.beta ?? 0, e.gamma ?? 0);
    // Turning by `alpha` turns every edge alike; an iPhone's heading is where its own top points.
    const turned = angle === 0 ? 0 : ios === undefined ? edge : edge - own;
    next = (top + turned + ACTIVE_REGION.declinationDeg + 720) % 360;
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
