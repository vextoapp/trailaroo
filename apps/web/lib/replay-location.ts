import { distanceM, type Position } from "@trailaroo/core/client";
import type { LocationSource } from "./location";

type Options = {
  speedMps?: number;
  everyMs?: number;
  accuracy?: number;
  now?: () => number;
  timers?: Pick<typeof globalThis, "setInterval" | "clearInterval">;
};

/** The point `d` metres along `track` (clamped to its end). */
function along(track: Position[], d: number): Position {
  let left = d;
  for (let i = 1; i < track.length; i++) {
    const a = track[i - 1] as Position;
    const b = track[i] as Position;
    const len = distanceM(a, b);
    if (left <= len) {
      const f = len === 0 ? 0 : left / len;
      return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
    }
    left -= len;
  }
  return track.at(-1) as Position;
}

/** Dev only (`?gps=replay`): walks a track as if it were GPS, one fix every `everyMs`. */
export function replaySource(track: Position[], o: Options = {}): LocationSource {
  const { speedMps = 1.4, everyMs = 1000, accuracy = 5, now = Date.now, timers = globalThis } = o;
  const total = track.reduce((sum, p, i) => (i ? sum + distanceM(track[i - 1] as Position, p) : 0), 0);
  return {
    current: async () => track[0] as Position,
    watch(onFix) {
      let step = 0;
      const emit = () => {
        const raw = step++ * speedMps * (everyMs / 1000);
        const d = total - raw < 0.01 ? total : raw; // within a centimetre of the end counts as the end
        const [lon, lat] = along(track, d);
        onFix({ t: now(), lon, lat, ele: null, accuracy, speed: speedMps, heading: null });
        if (d >= total) timers.clearInterval(id);
      };
      const id = timers.setInterval(emit, everyMs);
      emit();
      return () => timers.clearInterval(id);
    },
  };
}
