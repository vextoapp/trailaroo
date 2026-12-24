// The recorder's database on the phone. Its own IndexedDB database ("trailaroo-rec"), not a new version of the
// outbox's "trailaroo": two Dexie instances declaring different versions of one database block each other.
// Load only from lazy chunks: Dexie stays out of first-load JS.
import type { Position } from "@trailaroo/core/client";
import type { Following } from "@trailaroo/core/following";
import type { FollowTrail, OffRoute } from "@trailaroo/core/navigation";
import type { Activity, Gap, Point, Span } from "@trailaroo/core/recording";
import Dexie, { type DexieOptions, type EntityTable, type Table } from "dexie";

export type RecordingState = "recording" | "paused" | "finished";
export type Recording = {
  id: string;
  activity: Activity;
  trail?: FollowTrail;
  state: RecordingState;
  startedAt: number;
  endedAt?: number;
  /** Manual pauses. While paused, the last one is open (its `to` is when it began). */
  pauses: Span[];
  autoPauses: Span[];
  gaps: Gap[];
  /** Time of the last stored point. */
  lastFixAt?: number;
  /** The seq the next stored point gets. */
  nextSeq: number;
  hiddenSince?: number;
  batterySaver: boolean;
  autoPauseOn: boolean;
  offRouteOn: boolean;
  /** They've been on `trail`, by one good fix or 100 m of weak ones: from then on, leaving it raises the alert. */
  armed?: boolean;
  /** Until then: where the weak fixes on `trail` began. Starts again after a fix away from it, a pause or a gap. */
  armFrom?: Position;
  /** Following `trail`: the place on it and the way being walked, and whether they're off it. Kept so a reload carries on. */
  following?: Following;
  offRoute?: OffRoute;
  /** They've been back where the recording started, after going all the way or turning back (following.ts, beenBack). */
  beenBack?: boolean;
  /** Once armed: the last place they were within 25 m of `trail`, weak fixes included. */
  lastOn?: Position;
  /** They may be walking a part of `trail` that isn't mapped, so the alert is held (navigation.ts, inBreak). */
  inBreak?: boolean;
  /** Off the trail on purpose: no banner or sound until back on it. */
  onPurpose?: boolean;
  name?: string;
  note?: string;
  /** The account this recording belongs to: the one signed in when it started, else the first to sign in. Only it gets the upload. */
  owner?: string;
  /**
   * Started signed in, but the account couldn't be told then (offline, nothing kept): the session it started in. It
   * stays on the phone until the API names the account for that same session, and never goes to anyone else.
   */
  ownerPending?: string;
  /**
   * Sending it to the account (upload.ts). `sentSeq`: every point below it has reached the server. `saved`: the
   * finish has. `gone`: the server says it was deleted, so nothing more is sent. `edits` counts changes after the finish.
   * `deleted`: the hiker deleted it here. The row stays as a tombstone (no points) until its owner's session has sent
   * the account's DELETE, so the delete can't go out under, or be lost to, another account. `refused`: the API said
   * one of its writes is invalid (400), so nothing more is sent; it stays on the phone.
   */
  upload: { created: boolean; sentSeq: number; finishQueued: boolean; saved: boolean; gone?: boolean; deleted?: boolean; edits?: number; refused?: boolean; retry?: number };
};
export type StoredPoint = Point & { recordingId: string };
export type Waypoint = { id: string; recordingId: string; t: number; lon: number; lat: number; name?: string };

export type RecorderDb = Dexie & {
  recordings: EntityTable<Recording, "id">;
  points: Table<StoredPoint, [string, number]>;
  waypoints: EntityTable<Waypoint, "id">;
};

export function openRecorderDb(o: { dexie?: DexieOptions; name?: string } = {}): RecorderDb {
  const db = new Dexie(o.name ?? "trailaroo-rec", o.dexie) as RecorderDb;
  db.version(1).stores({ recordings: "id, state", points: "[recordingId+seq], recordingId", waypoints: "id, recordingId" });
  return db;
}
