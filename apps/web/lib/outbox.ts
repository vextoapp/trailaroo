// The offline outbox (CLAUDE.md > Conventions: "Every client write goes through the offline outbox with an
// idempotency key"). A write is saved on the device first, then sent in order; each carries its own UUIDv7
// Idempotency-Key, so a retry after lost signal never creates a second review or report.
// Load only from lazy chunks: Dexie stays out of first-load JS.
import Dexie, { type DexieOptions, type EntityTable } from "dexie";
import { v7 as uuidv7 } from "uuid";
import { signedInAccount } from "./account";
import { sessionEpoch } from "./signed-in";

export type WriteMethod = "POST" | "PUT" | "PATCH" | "DELETE";
export type EntryState = "queued" | "failed" | "expired";
export type OutboxEntry = {
  key: string;
  method: WriteMethod;
  path: string;
  body?: unknown;
  createdAt: number;
  attempts: number;
  state: EntryState;
  /** The API's error code for a refused write (state "failed"). */
  error?: string;
  /** The account the write is for: it waits while anyone else (or no one) is signed in, and is never sent under them. */
  owner?: string;
};
export type OutboxEvent =
  | { type: "sent"; key: string; status: number; body: unknown }
  | { type: "failed"; key: string; status: number; error: string }
  | { type: "expired"; key: string }
  | { type: "sign-in-needed" }
  | { type: "changed" };

/** The API keeps idempotency keys 7 days; an entry is never replayed after 6, so a replay can't outlive its key. */
export const MAX_AGE_MS = 6 * 24 * 60 * 60 * 1000;
/** After this many server errors in a row an entry is marked failed, so one bad write can't block the queue. */
export const MAX_SERVER_ERRORS = 8;
/** Wait before trying again after a server error or a rate limit: 5 s, doubling, up to 5 minutes. */
export const backoffMs = (attempts: number) => Math.min(5000 * 2 ** Math.max(0, attempts - 1), 5 * 60_000);

/**
 * `autoFlush: false` lets tests decide when sending happens. `account` is who is signed in now (for writes with an
 * owner); `epoch` changes whenever the session does (signed-in.ts), so an answer that crossed a change isn't trusted.
 */
type Deps = { dexie?: DexieOptions; fetch?: typeof fetch; now?: () => number; name?: string; autoFlush?: boolean; account?: () => Promise<string | undefined>; epoch?: () => string };

export function createOutbox({ dexie, fetch: doFetch = (...a) => fetch(...a), now = Date.now, name = "trailaroo", autoFlush = true, account, epoch = () => "" }: Deps = {}) {
  const db = new Dexie(name, dexie) as Dexie & { outbox: EntityTable<OutboxEntry, "key"> };
  db.version(1).stores({ outbox: "key, createdAt" });
  const listeners = new Set<(e: OutboxEvent) => void>();
  const emit = (e: OutboxEvent) => {
    for (const l of listeners) l(e);
  };
  let flushing: Promise<void> | undefined;
  let again = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const later = (attempts: number) => {
    if (!autoFlush || timer) return;
    timer = setTimeout(() => {
      timer = undefined;
      void flush();
    }, backoffMs(attempts));
  };

  /**
   * "next": go on to the next entry. The others keep the order and stop. "offline": the request got no answer.
   * "stop": signed out, or the server asks to wait.
   */
  async function sendOne(entry: OutboxEntry): Promise<"next" | "stop" | "offline"> {
    if (now() - entry.createdAt > MAX_AGE_MS) {
      await db.outbox.update(entry.key, { state: "expired" });
      emit({ type: "expired", key: entry.key });
      return "next";
    }
    const asOf = epoch();
    let res: Response;
    try {
      res = await doFetch(entry.path, {
        method: entry.method,
        headers: { "Content-Type": "application/json", "Idempotency-Key": entry.key },
        body: entry.body === undefined ? undefined : JSON.stringify(entry.body),
        credentials: "same-origin",
      });
    } catch {
      return "offline"; // offline or the server can't be reached: keep the order; the "online" event or the next start resends
    }
    const body: unknown = await res.json().catch(() => null);
    if (res.ok) {
      await db.outbox.delete(entry.key);
      emit({ type: "sent", key: entry.key, status: res.status, body });
      return "next";
    }
    // The session changed while it was on its way: a refusal may be about someone else's session. It stays queued,
    // and is sent again (answered for the session it then goes under, since keys are per account).
    if (entry.owner !== undefined && epoch() !== asOf) return "next";
    if (res.status === 401) {
      emit({ type: "sign-in-needed" });
      return "stop";
    }
    // A 409 is retried only when the same write is still running (in_progress) or its claim needs taking over
    // (try_again). Others ("already reviewed", "already decided") are final answers: retrying would block the queue.
    const busy = res.status === 409 && ["in_progress", "try_again"].includes((body as { error?: string } | null)?.error ?? "");
    if (res.status === 429 || busy || res.status >= 500) {
      const attempts = entry.attempts + 1;
      if (res.status >= 500 && attempts >= MAX_SERVER_ERRORS) {
        await db.outbox.update(entry.key, { attempts, state: "failed", error: "server_error" });
        emit({ type: "failed", key: entry.key, status: res.status, error: "server_error" });
        return "next";
      }
      await db.outbox.update(entry.key, { attempts });
      later(attempts);
      return "stop";
    }
    const error = (body as { error?: string } | null)?.error ?? `http_${res.status}`;
    await db.outbox.update(entry.key, { state: "failed", error });
    emit({ type: "failed", key: entry.key, status: res.status, error });
    return "next";
  }

  /**
   * Sends queued writes oldest first, stopping at the first one that can't be sent yet. One flush runs at a time;
   * a flush asked for while one runs makes it go round again, so a write added mid-flush isn't left waiting, nor is
   * the queue when "online" fires before the last offline send has failed. Not when the server answered "wait".
   */
  function flush(): Promise<void> {
    if (flushing) {
      again = true;
      return flushing;
    }
    flushing = (async () => {
      try {
        do {
          again = false;
          const queued = (await db.outbox.orderBy("createdAt").toArray()).filter((e) => e.state === "queued");
          let result: Awaited<ReturnType<typeof sendOne>> = "next";
          for (const entry of queued) {
            // A write for one account waits while anyone else is signed in; the writes behind it still go.
            if (entry.owner !== undefined && account && (await account()) !== entry.owner) continue;
            result = await sendOne(entry);
            if (result !== "next") break;
          }
          if (result === "stop") break;
        } while (again);
      } finally {
        flushing = undefined;
        emit({ type: "changed" });
      }
    })();
    return flushing;
  }

  return {
    /** Saves a write on this device and starts sending. Returns its key; watch `subscribe` for the result. */
    /** `key` lets a caller watch for this write's answer before it can arrive. */
    async enqueue(req: { method: WriteMethod; path: string; body?: unknown; key?: string; owner?: string }): Promise<string> {
      const { key = uuidv7(), ...write } = req;
      await db.outbox.add({ key, ...write, createdAt: now(), attempts: 0, state: "queued" });
      emit({ type: "changed" });
      if (autoFlush) void flush();
      return key;
    },
    flush,
    entries: () => db.outbox.orderBy("createdAt").toArray(),
    /** Sends a failed or expired write again as a new write (new key), or drops it. */
    async retry(key: string): Promise<string | undefined> {
      const old = await db.outbox.get(key);
      if (!old) return undefined;
      await db.outbox.delete(key);
      return this.enqueue({ method: old.method, path: old.path, body: old.body, owner: old.owner });
    },
    discard: async (key: string) => {
      await db.outbox.delete(key);
      emit({ type: "changed" });
    },
    subscribe(listener: (e: OutboxEvent) => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    close: () => {
      if (timer) clearTimeout(timer);
      db.close();
    },
  };
}
export type Outbox = ReturnType<typeof createOutbox>;

/**
 * An edit of a hike that's only in the account (its name, type or note, or how a gap is filled; never an end time: summary.tsx, gap-repair.tsx). There's no
 * copy on the phone to queue it again, so it stays, waiting for its owner (`owner`) to be signed in again.
 */
const isAccountHikeEdit = (e: OutboxEntry) => e.method === "PATCH" && !(typeof e.body === "object" && e.body !== null && "endedAt" in e.body);
/** A recording's write (its create, a chunk, its finish, its delete): never sent under a session other than the one it was queued for. */
export const isRecordingWrite = (e: OutboxEntry) => e.path.startsWith("/v1/activities") && !isAccountHikeEdit(e);
/**
 * Drops waiting recording writes, on sign-out or when the session ends. The phone keeps every point (and a deleted
 * hike's tombstone); the uploader queues them again once the recording's own account is signed in.
 */
export async function dropRecordingWrites(box: { entries: () => Promise<OutboxEntry[]>; discard: (key: string) => Promise<void> }): Promise<void> {
  for (const e of await box.entries()) if (isRecordingWrite(e)) await box.discard(e.key);
}

let shared: Outbox | undefined;
/** The app's one outbox. Sends again when the browser comes back online and when the app starts. */
export function outbox(): Outbox {
  if (!shared) {
    const box = createOutbox({ account: signedInAccount, epoch: sessionEpoch });
    shared = box;
    window.addEventListener("online", () => void box.flush());
    void box.flush();
  }
  return shared;
}
