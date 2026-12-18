import { FitWriter } from "@markw65/fit-file-writer";
import { distanceM } from "@trailaroo/core/geo";
import { type Activity, countsForDistance, type Point, pieces, presetFor, type Span } from "@trailaroo/core/recording";

const SPORTS: Partial<Record<Activity, string>> = {
  walking: "walking",
  running: "running",
  "trail-running": "running",
  "mountain-biking": "cycling",
  "road-biking": "cycling",
  "bike-touring": "cycling",
  "horse-riding": "horseback_riding",
  "rock-climbing": "rock_climbing",
  "via-ferrata": "mountaineering",
  "off-road-driving": "driving",
  "scenic-driving": "driving",
  skiing: "alpine_skiing",
  "cross-country-skiing": "cross_country_skiing",
  snowshoeing: "snowshoeing",
  "paddle-sports": "paddling",
  fishing: "fishing",
  camping: "generic",
};
/** The FIT sport for an activity: its own where FIT has one, otherwise hiking for anything on foot. */
// Cast: the writer types `sport` as a literal union; every value in SPORTS is one of its members.
const sportOf = (activity: Activity) => (SPORTS[activity] ?? (presetFor(activity).family === "foot" ? "hiking" : "generic")) as "hiking";
const radians = (deg: number) => (deg * Math.PI) / 180;

/** A recording as a FIT activity file: one lap, one session, and a record per track point with its cumulative distance. */
// FIT's plain altitude holds -500 to 12,607 m and speed 0 to 65.5 m/s; outside that a value wraps round to a wrong one.
// The enhanced fields hold far more, so they're always written and the plain ones only when the value fits. Below
// -500 m or past what even the enhanced field holds (only a bad reading), it's left out.
const heightOf = (ele: number | null) =>
  ele === null || ele < -500 || ele > 858_000_000 ? {} : { enhanced_altitude: ele, ...(ele <= 12_607 && { altitude: ele }) };
const speedOf = (speed: number | null) =>
  speed === null || speed < 0 || speed > 4_294_000 ? {} : { enhanced_speed: speed, ...(speed <= 65.535 && { speed }) };

export function activityToFit(a: { activity: Activity; startedAt: number; endedAt: number; movingS: number; distanceM: number; points: Point[]; /** Pauses and gaps, as for the stats. */ breaks: Span[] }): Uint8Array {
  const w = new FitWriter();
  const at = (ms: number) => w.time(new Date(ms));
  const start = at(a.startedAt);
  const end = at(a.endedAt);
  const elapsedS = Math.max(0, (a.endedAt - a.startedAt) / 1000);
  const first = a.points[0];
  const position = first && { start_position_lat: w.latlng(radians(first.lat)), start_position_long: w.latlng(radians(first.lon)) };
  const sport = sportOf(a.activity);

  w.writeMessage("file_id", { type: "activity", manufacturer: "development", product: 0, serial_number: 1, time_created: start }, null, true);
  w.writeMessage("event", { timestamp: start, event: "timer", event_type: "start", event_group: 0 }, null, true);
  // Same rule as trackStats: no distance across a break, none from a point too inaccurate to count.
  let along = 0;
  const flat = pieces(a.points, a.breaks).flatMap((piece) => piece.map((p, i) => ({ p, prev: i === 0 ? undefined : piece[i - 1] })));
  for (const { p, prev } of flat) {
    if (prev && countsForDistance(prev.accuracy) && countsForDistance(p.accuracy)) along += distanceM([prev.lon, prev.lat], [p.lon, p.lat]);
    w.writeMessage("record", {
      timestamp: at(p.t),
      position_lat: w.latlng(radians(p.lat)),
      position_long: w.latlng(radians(p.lon)),
      distance: along,
      ...heightOf(p.ele),
      ...speedOf(p.speed),
    });
  }
  w.writeMessage("event", { timestamp: end, event: "timer", event_type: "stop_all", event_group: 0 }, null, true);
  const totals = { total_elapsed_time: elapsedS, total_timer_time: a.movingS, total_distance: a.distanceM };
  w.writeMessage("lap", { timestamp: end, start_time: start, event: "lap", event_type: "stop", ...position, ...totals }, null, true);
  w.writeMessage("session", { timestamp: end, start_time: start, event: "session", event_type: "stop", sport, first_lap_index: 0, num_laps: 1, ...position, ...totals }, null, true);
  w.writeMessage("activity", { timestamp: end, total_timer_time: a.movingS, num_sessions: 1, type: "manual", event: "activity", event_type: "stop" }, null, true);
  const out = w.finish();
  return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
}
