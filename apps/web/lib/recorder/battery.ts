// Battery level and a rough "how long left" while recording (the Battery Status API: Chromium only; elsewhere nothing is shown).

type BatteryManager = EventTarget & { level: number; charging: boolean };
type Reading = { t: number; level: number };

/** Readings over at least this long are needed before guessing how long the battery will last. */
const MIN_SPAN_MS = 10 * 60_000;

/** Hours until empty at the rate the battery has been falling, or null when there isn't enough to say. */
export function hoursLeft(readings: Reading[]): number | null {
  const first = readings[0];
  const last = readings.at(-1);
  if (!first || !last || last.t - first.t < MIN_SPAN_MS) return null;
  const fell = first.level - last.level;
  if (fell <= 0) return null;
  return last.level / (fell / ((last.t - first.t) / 3_600_000));
}

/** Calls `on` with the battery level (0 to 1) now and when it changes. Returns the function that stops it. */
export function watchBattery(on: (b: { level: number; hoursLeft: number | null }) => void, now: () => number = Date.now): () => void {
  const getBattery = (navigator as Navigator & { getBattery?: () => Promise<BatteryManager> }).getBattery;
  if (!getBattery) return () => {};
  let stopped = false;
  let off = () => {};
  getBattery
    .call(navigator)
    .then((b) => {
      if (stopped) return;
      let readings: Reading[] = [];
      const read = () => {
        // Charging, the rate says nothing about the time left.
        if (b.charging) readings = [];
        else readings.push({ t: now(), level: b.level });
        on({ level: b.level, hoursLeft: b.charging ? null : hoursLeft(readings) });
      };
      read();
      b.addEventListener("levelchange", read);
      b.addEventListener("chargingchange", read);
      off = () => {
        b.removeEventListener("levelchange", read);
        b.removeEventListener("chargingchange", read);
      };
    })
    .catch(() => {});
  return () => {
    stopped = true;
    off();
  };
}
