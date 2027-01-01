// The offline outbox (CLAUDE.md > Conventions: "Every client write goes through the offline outbox with an
// idempotency key"). A write is saved on the device first, then sent in order; each carries its own UUIDv7
// Idempotency-Key, so a retry after lost signal never creates a second review or report.
// Load only from lazy chunks: Dexie stays out of first-load JS.
import Dexie, { type DexieOptions, type EntityTable } from "dexie";
import { v7 as uuidv7 } from "uuid";
import { lastAccount, signedInAccount, type Writer, writer } from "./account";
import { setClearMark } from "./downloads/clear-mark";
import { isSignedIn, markSignedIn, onSessionChange, sessionEpoch } from "./signed-in";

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
  /** The session it was written in (signed-in.ts > sessionEpoch), when the account wasn't known then. */
  session?: string;
};
export type OutboxEvent =
  | { type: "sent"; key: string; status: number; body: unknown }
  | { type: "failed"; key: string; status: number; error: string }
  | { type: "expired"; key: string }
  | { type: "sign-in-needed" }
  /** The API says the session is no longer the account a write named. */
  | { type: "wrong-account" }
  | { type: "changed" };

/** The API keeps idempotency keys 7 days; an entry is never replayed after 6, so a replay can't outlive its key. */
export const MAX_AGE_MS = 6 * 24 * 60 * 60 * 1000;
/** After this many server errors in a row an entry is marked failed, so one bad write can't block the queue. */
export const MAX_SERVER_ERRORS = 8;
/** Wait before trying again after a server error or a rate limit: 5 s, doubling, up to 5 minutes. */
export const backoffMs = (attempts: number) => Math.min(5000 * 2 ** Math.max(0, attempts - 1), 5 * 60_000);

/** backoffMs step (80 s) before asking again who is signed in: just over how long lib/account.ts keeps a failed answer. */
const UNKNOWN_WAIT = 5;

/**
 * Whether a write with no owner was made in this session, so it's by whoever that is. Writes from before each had an
 * owner or a session (Dec 2026) go by time: made since this sign-in, whose marker starts with when it was. Not for
 * deleting an account: that's never guessed.
 */
export const inSession = (e: OutboxEntry, epoch: string): boolean =>
  e.session !== undefined ? e.session === epoch : !isAccountDelete(e) && e.createdAt >= Number.parseFloat(epoch);
export const isAccountDelete = (e: OutboxEntry): boolean => e.method === "DELETE" && e.path === "/v1/me";

/** The API's code when the session isn't the account a write named. */
const WRONG_ACCOUNT = "wrong_account";
/** A request to delete an account other than `me`, who is signed in. */
const isOthersDeletion = (e: OutboxEntry, me: string | undefined) => isAccountDelete(e) && e.owner !== undefined && me !== undefined && e.owner !== me;
/** `owner`'s requests to delete their account that were cancelled, as another account had signed in. */
export const cancelledDeletions = (entries: OutboxEntry[], owner: string): OutboxEntry[] =>
  entries.filter((e) => isAccountDelete(e) && e.owner === owner && e.error === WRONG_ACCOUNT);

/**
 * `autoFlush: false` lets tests decide when sending happens. `account` is who is signed in now: only their writes are
 * sent. `onAccountDeleted` runs as soon as the API says so, however late. `by` says who a new write is by; `epoch` changes whenever the session does (signed-in.ts), so an answer that crossed a change isn't trusted.
 */
type Deps = { dexie?: DexieOptions; fetch?: typeof fetch; now?: () => number; name?: string; autoFlush?: boolean; account?: () => Promise<string | undefined>; by?: () => Writer; epoch?: () => string; onAccountDeleted?: () => void };

export function createOutbox({ dexie, fetch: doFetch = (...a) => fetch(...a), now = Date.now, name = "trailaroo", autoFlush = true, account, by = () => ({}), epoch = () => "", onAccountDeleted }: Deps = {}) {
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
   * Another account is signed in, so a request to delete this one is over: it's never done later, by surprise. Its
   * entry stays, to tell its owner (cancelledDeletions).
   */
  async function cancelDeletion(key: string): Promise<void> {
    const cancelled = await db.outbox.where("key").equals(key).and((e) => e.state === "queued").modify({ state: "failed", error: WRONG_ACCOUNT });
    if (cancelled) emit({ type: "failed", key, status: 409, error: WRONG_ACCOUNT });
  }

  async function cancelOthersDeletions(queued: OutboxEntry[]): Promise<void> {
    if (!queued.some(isAccountDelete)) return;
    const me = await account?.();
    for (const e of queued) if (isOthersDeletion(e, me)) await cancelDeletion(e.key);
  }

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
        headers: { "Content-Type": "application/json", "Idempotency-Key": entry.key, ...(entry.owner === undefined ? {} : { "X-Account-Id": entry.owner }) },
        body: entry.body === undefined ? undefined : JSON.stringify(entry.body),
        credentials: "same-origin",
      });
    } catch {
      return "offline"; // offline or the server can't be reached: keep the order; the "online" event or the next start resends
    }
    if (res.ok && isAccountDelete(entry)) onAccountDeleted?.(); // before the body, which may never come
    const body: unknown = await res.json().catch(() => null);
    if (res.ok) {
      await db.outbox.delete(entry.key);
      emit({ type: "sent", key: entry.key, status: res.status, body });
      // Asked for twice, it's done once: the other would only be refused, and then look as if it hadn't been done.
      if (isAccountDelete(entry))
        for (const e of await db.outbox.toArray())
          if (isAccountDelete(e) && e.owner === entry.owner) {
            await db.outbox.delete(e.key);
            emit({ type: "sent", key: e.key, status: res.status, body });
          }
      return "next";
    }
    const wrongAccount = res.status === 409 && (body as { error?: string } | null)?.error === WRONG_ACCOUNT;
    if (wrongAccount && isAccountDelete(entry)) await cancelDeletion(entry.key);
    // The session changed while it was on its way: a refusal may be about someone else's session. It stays queued,
    // and is sent again (answered for the session it then goes under, since keys are per account).
    if (entry.owner !== undefined && epoch() !== asOf) return "next";
    if (wrongAccount) {
      emit({ type: "wrong-account" });
      return "next"; // nothing was saved: it waits for its owner, unless it was cancelled
    }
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

  /** The write, if it's `me`'s to send. One with no owner yet gets it now if it was made in this session; else it's never guessed. */
  async function ownedBy(entry: OutboxEntry, me: string | undefined): Promise<OutboxEntry | undefined> {
    if (entry.owner !== undefined) return entry.owner === me ? entry : undefined;
    if (!inSession(entry, epoch())) return undefined;
    if (me === undefined) {
      if (globalThis.navigator?.onLine) later(UNKNOWN_WAIT); // online, but the API couldn't say who this is: ask again
      return undefined;
    }
    const named = await db.outbox.where("key").equals(entry.key).and((w) => w.owner === undefined).modify({ owner: me });
    return named ? { ...entry, owner: me } : undefined; // else another tab named or sent it meanwhile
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
          // First, as a write that can't be sent ends the loop below before it reaches them.
          await cancelOthersDeletions(queued);
          let result: Awaited<ReturnType<typeof sendOne>> = "next";
          for (const entry of queued) {
            // A write waits while anyone but its owner is signed in; the writes behind it still go.
            const me = await account?.();
            const still = await db.outbox.get(entry.key); // discarded or sent (here or in another tab) since the queue was read?
            if (still?.state !== "queued") continue;
            if (isOthersDeletion(still, me)) {
              await cancelDeletion(still.key);
              continue;
            }
            const owned = account ? await ownedBy(still, me) : still;
            if (!owned) continue;
            result = await sendOne(owned);
            if (result !== "next") break;
          }
          if (result !== "next") await cancelOthersDeletions(queued); // someone may have signed in since the start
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
    async enqueue(req: { method: WriteMethod; path: string; body?: unknown; key?: string } & Writer): Promise<string> {
      const { key = uuidv7(), ...write } = req;
      // Worked out before anything is waited for: who is signed in can change meanwhile.
      const who = req.owner === undefined && req.session === undefined ? by() : {};
      await db.outbox.add({ key, ...write, ...who, createdAt: now(), attempts: 0, state: "queued" });
      emit({ type: "changed" });
      if (autoFlush) void flush();
      return key;
    },
    flush,
    entries: () => db.outbox.orderBy("createdAt").toArray(),
    /** Sends a failed or expired write again as a new write (new key), or drops it. */
    async retry(key: string): Promise<string | undefined> {
      // In one step: if the new write can't be saved, the old one stays.
      const fresh = await db.transaction("rw", db.outbox, async () => {
        const old = await db.outbox.get(key);
        if (!old) return undefined;
        const { method, path, body, owner } = old;
        await db.outbox.delete(key);
        return db.outbox.add({ key: uuidv7(), method, path, body, ...(owner === undefined ? by() : { owner }), createdAt: now(), attempts: 0, state: "queued" });
      });
      emit({ type: "changed" });
      if (fresh === undefined) return undefined;
      if (autoFlush) void flush();
      return fresh;
    },
    /** Gives a write nobody was known for to the person who says it's theirs, and sends it. */
    async claim(key: string, owner: string): Promise<void> {
      // Only while it still has no owner: another tab may have claimed it since this page was drawn.
      const claimed = await db.outbox.where("key").equals(key).and((w) => w.owner === undefined).modify({ owner });
      const e = await db.outbox.get(key);
      if (!claimed) emit({ type: "changed" });
      else if (e && (e.state === "expired" || now() - e.createdAt > MAX_AGE_MS)) await this.retry(key);
      else if (autoFlush) void flush();
    },
    /** `shown`: the write as the person saw it. It's kept if it's someone else's by now (claimed in another tab). */
    discard: async (key: string, shown?: Pick<OutboxEntry, "owner">) => {
      await db.outbox.where("key").equals(key).and((w) => !shown || w.owner === shown.owner).delete();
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

/** Once its owner has been told. */
export async function forgetCancelledDeletions(owner: string): Promise<void> {
  const box = outbox();
  for (const e of cancelledDeletions(await box.entries(), owner)) await box.discard(e.key);
}

/** Drops everything a deleted account still had waiting: there's no one left to send it as. */
export async function dropWritesOf(owner: string): Promise<void> {
  const box = outbox();
  for (const e of await box.entries()) if (e.owner === owner) await box.discard(e.key);
}

/** The account is gone, so its downloads leave this phone: marked first, then tried at once. Nothing waits for it, and upkeep.ts does it later if this fails. */
function clearDownloads(): void {
  setClearMark(Date.now());
  import("./downloads/downloader").then(({ downloads }) => downloads.clearMarked()).catch((error) => console.error("downloads", error));
}

let shared: Outbox | undefined;
/** The app's one outbox. Sends again when the browser comes back online, when the session changes and when the app starts. */
export function outbox(): Outbox {
  if (!shared) {
    const box = createOutbox({ account: async () => (await signedInAccount()) ?? lastAccount(), by: writer, epoch: sessionEpoch, onAccountDeleted: clearDownloads });
    shared = box;
    // The cookie changed before any page could say so (an emailed link in another tab): a new session, asked about afresh.
    // Not after a sign-out the marker couldn't follow: a late refusal doesn't sign anyone back in.
    box.subscribe((e) => e.type === "wrong-account" && isSignedIn() && markSignedIn(true));
    onSessionChange(() => void box.flush());
    window.addEventListener("online", () => void box.flush());
    void box.flush();
  }
  return shared;
}
