// A finished hike as the summary and the logbook show it, from either the phone's copy or the account's.
// Load only from lazy chunks (it reaches Dexie through upload.ts).
import { type ApiActivity, type ApiActivityDetail, MY_ACTIVITIES_MAX } from "@trailaroo/core/api";
import { type Activity, type Gap, type Point, type Span, trackStats } from "@trailaroo/core/recording";
import * as z from "zod/mini";
import { readStored, writeStored } from "../device-store";
import { isSignedIn, LOGBOOK_ACCOUNT_KEY } from "../signed-in";
import type { Recording } from "./db";
import { signedInAccount } from "./upload";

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
 * nobody's yet (recorded signed out: it goes to whoever signs in first). Another account's hikes never show.
 */
export const inLogbook = (r: Recording, me: string | undefined): boolean => r.state === "finished" && !r.upload.gone && (r.owner === undefined || r.owner === me);

/** Whether a recording needs its own row from the phone: not saved yet (its latest changes are only here), or missing from the account's list. */
export const needsLocalRow = (r: Recording, serverIds: ReadonlySet<string>): boolean => !r.upload.saved || !serverIds.has(r.id);

/**
 * This account's hikes on the phone that were deleted from the account elsewhere: saved before the account's list was
 * asked for (`savedBefore`), yet not in it. Only when the list is complete (shorter than the most it lists) and the
 * account is known; a hike saved after the list was asked for isn't in it yet, so it never counts.
 */
export function goneFromAccount(local: Recording[], savedBefore: ReadonlySet<string>, server: ApiActivity[], me: string | undefined): string[] {
  if (!me || server.length >= MY_ACTIVITIES_MAX) return [];
  const ids = new Set(server.map((a) => a.id));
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

const accountSchema = z.string().check(z.minLength(1));
/**
 * The signed-in account, for choosing which of the phone's hikes to show. Offline it can't be asked, so the last
 * account seen while signed in stands in (markSignedIn clears it whenever the session changes or ends, including a
 * 401); signed out, there's none.
 */
export async function logbookAccount(d: { signedIn?: () => boolean; ask?: () => Promise<string | undefined> } = {}): Promise<string | undefined> {
  const { signedIn = isSignedIn, ask = signedInAccount } = d;
  if (!signedIn()) return undefined;
  const id = await ask();
  if (id) writeStored(LOGBOOK_ACCOUNT_KEY, id);
  return id ?? (signedIn() ? readStored(LOGBOOK_ACCOUNT_KEY, accountSchema) : undefined);
}
