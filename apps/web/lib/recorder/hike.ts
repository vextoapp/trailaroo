// A finished hike as the summary and the logbook show it, from either the phone's copy or the account's.
// Load only from lazy chunks.
import { type ApiActivity, type ApiActivityDetail, MY_ACTIVITIES_MAX, type MyActivities } from "@trailaroo/core/api";
import { type Activity, type Gap, type Point, type Span, trackStats } from "@trailaroo/core/recording";
import { lastAccount, signedInAccount } from "../account";
import { isSignedIn, sessionEpoch, sessionShared } from "../signed-in";
import type { Recording } from "./db";

export type HikeStats = { durationS: number; movingS: number; distanceM: number; estimatedM: number; gainM: number; lossM: number };
export type Hike = {
  id: string;
  activity: Activity;
  name: string;
  note: string;
  trailName: string | null;
  startedAt: number;
  endedAt: number;
  stats: HikeStats;
  /** Where climb and descent came from: the phone only has GPS height; the account measures on the terrain map when it can. */
  climbSource: "terrain" | "gps";
  pauses: Span[];
  autoPauses: Span[];
  gaps: Gap[];
  points: Point[];
};

/** The phone's copy: stats worked out from its points, the same way as while recording. */
export function localHike(r: Recording, points: Point[]): Hike {
  const endedAt = r.endedAt ?? r.lastFixAt ?? r.startedAt;
  const stats = trackStats(points, { startedAt: r.startedAt, endedAt, pauses: r.pauses, autoPauses: r.autoPauses, gaps: r.gaps });
  return {
    id: r.id,
    activity: r.activity,
    name: r.name ?? "",
    note: r.note ?? "",
    trailName: r.trail?.name ?? null,
    startedAt: r.startedAt,
    endedAt,
    stats,
    climbSource: "gps",
    pauses: r.pauses,
    autoPauses: r.autoPauses,
    gaps: r.gaps,
    points,
  };
}

/** The account's copy: stats as the server worked them out (climb from the terrain map when it could read it). */
export function serverHike(a: ApiActivityDetail): Hike {
  const endedAt = a.endedAt ?? a.points.at(-1)?.[0] ?? a.startedAt;
  return {
    id: a.id,
    activity: a.activity,
    name: a.name ?? "",
    note: a.note ?? "",
    trailName: a.trail?.name ?? null,
    startedAt: a.startedAt,
    endedAt,
    stats: {
      durationS: a.durationS ?? Math.max(0, (endedAt - a.startedAt) / 1000),
      movingS: a.movingS ?? 0,
      distanceM: a.distanceM ?? 0,
      estimatedM: a.estimatedM ?? 0,
      gainM: a.gainM ?? 0,
      lossM: a.lossM ?? 0,
    },
    climbSource: a.climbSource ?? "gps",
    pauses: a.pauses,
    autoPauses: a.autoPauses,
    gaps: a.gaps,
    points: a.points.map(([t, lon, lat, ele, accuracy], seq) => ({ seq, t, lon, lat, ele, accuracy, speed: null })),
  };
}

export type LogEntry = { id: string; activity: Activity; name: string | null; trailName: string | null; startedAt: number; distanceM: number; movingS: number; onPhone: boolean };
/** A recording on the phone with the two numbers its row shows. */
export type LocalEntry = { recording: Recording; distanceM: number; movingS: number };

/**
 * Whether this account's logbook shows a recording on the phone: finished, not deleted, and either this account's or
 * nobody's yet (recorded signed out: it goes to whoever signs in first). Another account's hikes never show, nor one
 * started signed in whose account isn't known yet (`ownerPending`), outside the session it was recorded in.
 */
export const inLogbook = (r: Recording, me: string | undefined, epoch = sessionEpoch(), shared = sessionShared()): boolean =>
  r.state === "finished" &&
  !r.upload.gone &&
  // A pending hike shows only in its own session, and only while the marker follows sign-ins (else it can't be told).
  (r.owner === undefined ? r.ownerPending === undefined || (shared && r.ownerPending === epoch) : r.owner === me);

/** Whether a recording needs its own row from the phone: not saved yet (its latest changes are only here), or missing from the account's list. */
export const needsLocalRow = (r: Recording, serverIds: ReadonlySet<string>): boolean => !r.upload.saved || !serverIds.has(r.id);

/**
 * This account's hikes on the phone that were deleted from the account elsewhere: saved before the account's list was
 * asked for (`savedBefore`), yet not in it. Only when the list is complete (shorter than the most it lists) and the
 * account is known and is the one the list is for; a hike saved after the list was asked for isn't in it yet, so it never counts.
 */
export function goneFromAccount(local: Recording[], savedBefore: ReadonlySet<string>, list: MyActivities, me: string | undefined): string[] {
  // The list names its account: one for whoever signed in before the phone heard of it says nothing about `me`'s hikes.
  if (!me || list.account !== me || list.activities.length >= MY_ACTIVITIES_MAX) return [];
  const ids = new Set(list.activities.map((a) => a.id));
  return local.filter((r) => r.owner === me && r.upload.saved && !r.upload.gone && !r.upload.deleted && savedBefore.has(r.id) && !ids.has(r.id)).map((r) => r.id);
}

/**
 * The account's hikes and the phone's, one row each (the phone's copy wins while it has changes not saved yet), newest
 * first. `deleted` are hikes deleted here whose DELETE hasn't reached the account yet: the account's list still has them.
 */
export function mergeLogbook(server: ApiActivity[], local: LocalEntry[], deleted: ReadonlySet<string> = new Set()): LogEntry[] {
  const rows = new Map<string, LogEntry>();
  for (const a of server) {
    if (deleted.has(a.id)) continue;
    rows.set(a.id, { id: a.id, activity: a.activity, name: a.name, trailName: a.trail?.name ?? null, startedAt: a.startedAt, distanceM: (a.distanceM ?? 0) + (a.estimatedM ?? 0), movingS: a.movingS ?? 0, onPhone: false });
  }
  for (const { recording: r, distanceM, movingS } of local) {
    if (rows.has(r.id) && r.upload.saved) continue;
    rows.set(r.id, { id: r.id, activity: r.activity, name: r.name || null, trailName: r.trail?.name ?? null, startedAt: r.startedAt, distanceM, movingS, onPhone: !r.upload.saved });
  }
  return [...rows.values()].sort((a, b) => b.startedAt - a.startedAt || (a.id < b.id ? 1 : -1));
}

/** How long the logbook waits for the API to name the account before it goes by the one last seen. */
const ASK_WAIT_MS = 5000;
/**
 * The signed-in account, for choosing which of the phone's hikes to show. Offline (or with no answer in time) the
 * account the API last named for this same session stands in; signed out, there's none. An answer that arrives after
 * the session changed (another tab signed in as someone else) is dropped and the new session is asked about.
 */
export async function logbookAccount(
  d: { signedIn?: () => boolean; ask?: () => Promise<string | undefined>; stored?: () => string | undefined; epoch?: () => string; waitMs?: number } = {},
): Promise<string | undefined> {
  const { signedIn = isSignedIn, ask = signedInAccount, stored = lastAccount, epoch = sessionEpoch, waitMs = ASK_WAIT_MS } = d;
  for (let tries = 0; tries < 3; tries++) {
    if (!signedIn()) return undefined;
    const before = epoch();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const id = await Promise.race([ask(), new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), waitMs);
    })]).finally(() => clearTimeout(timer));
    if (epoch() === before) return id ?? (signedIn() ? stored() : undefined);
  }
  return undefined;
}
