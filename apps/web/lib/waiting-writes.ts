// What the You page says about writes still on the phone that need explaining or a decision (components/you/waiting-writes.tsx).
import { inSession, isAccountDelete, isRecordingWrite, MAX_AGE_MS, type OutboxEntry } from "./outbox";

export type WriteKind = "review" | "photo" | "list" | "report" | "deleteAccount" | "other";

/** What kind of write it is, for its row. */
export function writeKind(e: OutboxEntry): WriteKind {
  const { path } = e;
  if (isAccountDelete(e)) return "deleteAccount";
  if (path.startsWith("/v1/photos/")) return "photo";
  if (/^\/v1\/(lists|me\/favourites)(\/|$)/.test(path)) return "list";
  if (path.includes("/reviews")) return "review";
  if (/\/(conditions|suggestions)(\/|$)|^\/v1\/(reports|appeals)$/.test(path)) return "report";
  return "other";
}

/**
 * `others`: how many wait for another account (only the count: what they are is theirs). Not counted after 6 days, so
 * someone who never comes back doesn't leave the note up for good; the write is still kept for them.
 * `unclaimed`: written before anyone was known, in an earlier session, so `me` is asked. `expired`: `me`'s own, waited
 * too long to send by itself. `epoch` is undefined when this browser can't follow the session (storage blocked or full):
 * then nothing is sent, and everything that waits is counted. Recordings are the logbook's.
 */
export function waitingWrites(entries: OutboxEntry[], me: string | undefined, epoch: string | undefined, now = Date.now()): { others: number; unclaimed: OutboxEntry[]; expired: OutboxEntry[] } {
  const waiting = entries.filter((e) => e.state !== "failed" && !isRecordingWrite(e));
  const unclaimed = waiting.filter((e) => e.owner === undefined && (e.state === "expired" || epoch === undefined || !inSession(e, epoch)));
  const others = waiting.filter((e) => e.owner !== undefined && e.owner !== me);
  const fresh = (e: OutboxEntry) => e.state === "queued" && now - e.createdAt <= MAX_AGE_MS;
  if (me === undefined) return { others: [...others, ...unclaimed].filter(fresh).length, unclaimed: [], expired: [] };
  return { others: others.filter(fresh).length, unclaimed, expired: waiting.filter((e) => e.owner === me && e.state === "expired") };
}
