import type { BrowserContext, Page } from "@playwright/test";

type Position = [lon: number, lat: number];

const M_PER_DEG = 111_195.08;
const dist = (a: Position, b: Position) => Math.hypot((b[0] - a[0]) * Math.cos((a[1] * Math.PI) / 180), b[1] - a[1]) * M_PER_DEG;

/** Allow location, put the device at `at`, and take over the page clock. Call before `page.goto`. */
export async function startGps(context: BrowserContext, page: Page, at: Position): Promise<void> {
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ longitude: at[0], latitude: at[1], accuracy: 5 });
  await page.clock.install();
  // The browser says when each position was taken by the real clock, not the page's.
  await page.addInitScript(() => {
    const watch = Geolocation.prototype.watchPosition;
    Geolocation.prototype.watchPosition = function (given, ...rest) {
      return watch.call(this, (p) => given({ coords: p.coords, timestamp: Date.now(), toJSON: () => p.toJSON() }), ...rest);
    };
  });
}

/**
 * Walk `path` at `speedMps`: one fix a second of page-clock time, from the start to the end of the path.
 * `offsetM(i)` moves fix i that many metres east of the path (to simulate leaving the trail).
 * `skipFrames` jumps each second instead of playing it, which leaves out the map's animation frames: the same fixes at the
 * same times, several times faster. `arrived` waits until the page has been given a position: on a busy machine one can come
 * late, in the same moment as the next, which the recorder then takes for a glitch. Returns the last position.
 */
export async function walk(
  context: BrowserContext,
  page: Page,
  path: Position[],
  o: { speedMps?: number; accuracy?: number; offsetM?: (i: number) => number; skipFrames?: boolean; arrived?: (at: Position) => Promise<void> } = {},
): Promise<Position> {
  const { speedMps = 1.4, accuracy = 5, offsetM = () => 0, skipFrames = false, arrived } = o;
  const segs = path.slice(1).map((b, i) => dist(path[i] as Position, b));
  const total = segs.reduce((a, b) => a + b, 0);
  const at = (d: number): Position => {
    let left = d;
    for (let i = 0; i < segs.length; i++) {
      const len = segs[i] as number;
      const a = path[i] as Position;
      const b = path[i + 1] as Position;
      if (left <= len) {
        const f = len === 0 ? 0 : left / len;
        return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
      }
      left -= len;
    }
    return path.at(-1) as Position;
  };
  let last = path[0] as Position;
  for (let i = 0; ; i++) {
    const raw = i * speedMps;
    const d = total - raw < 0.01 ? total : raw;
    const [lon, lat] = at(d);
    const east = offsetM(i) / (M_PER_DEG * Math.cos((lat * Math.PI) / 180));
    last = [lon + east, lat];
    await context.setGeolocation({ longitude: last[0], latitude: last[1], accuracy });
    await arrived?.(last);
    await (skipFrames ? page.clock.fastForward(1000) : page.clock.runFor(1000));
    if (d >= total) return last;
  }
}
