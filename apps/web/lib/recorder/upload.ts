// Sends recordings to the hiker's account as they go, through the offline outbox. The phone stays the source of
// truth: points are read from trailaroo-rec for each request, `upload.sentSeq` moves only when the outbox says a
// chunk was sent, and a recording only goes to the account it belongs to. Load only from lazy chunks (Dexie).
import { v5 as uuidv5 } from "uuid";
import { dropRecordingWrites, type Outbox, type OutboxEntry, type OutboxEvent } from "../outbox";
import type { RecorderDb, Recording } from "./db";
import { hikeAnswer, withLengths } from "./gap-answers";

/** While recording, a chunk goes up every 2 minutes or 120 points, whichever comes first. */
export const CHUNK_MS = 120_000;
export const CHUNK_POINTS = 120;
/**
 * The most points in one request (activityPointsSchema). Only one points request per recording waits in the outbox
 * at a time; a backlog (after a hike offline) goes up in requests this big, so 12 hours is 72 requests, not 360,
 * and stays inside the API's 120 activity writes an hour.
 */
export const MAX_CHUNK_POINTS = 600;
/** Idempotency keys are UUIDs made from what the request is, so the same request queued again is the same write. */
const KEY_SPACE = "6f1d3c5e-2b7a-4c1e-9f0d-8a4b2c6e1d3f";
const keyFor = (name: string) => uuidv5(name, KEY_SPACE);
/**
 * Whether the recording is gone for good: the account says it was deleted (410). Nothing else removes the phone's
 * copy: a 404 can come from an API without the route (an older one, mid-deploy), so it's never taken as an answer
 * about the recording; the write is sent again.
 */
const isGone = (error: string) => error === "deleted";
/**
 * The API refused the write as invalid (400), or its id is already another account's (409 "taken"). The same request
 * would get the same answer, so it stops; the phone keeps the hike and the summary says it couldn't be saved.
 */
const REFUSED = ["invalid_request", "taken"];
/** Whether nothing more goes up for a recording (a tombstone still sends its DELETE). */
const stopped = (r: Recording) => !r.upload.deleted && (r.upload.saved || !!r.upload.gone || !!r.upload.refused);
/**
 * Deleted in the account while this phone was still recording it, and finished since: everything recorded is still here
 * and has to go. A tombstone has nothing left on it (it ends when it starts, with no points).
 */
const toWipe = (r: Recording) => r.state === "finished" && !!r.upload.gone && (r.nextSeq > 0 || r.endedAt !== r.startedAt);
/** Refusals that are about the session that sent the write, not the recording: drop it, keep everything, send again. */
const WRONG_SESSION = ["wrong_account", "not_found"];

type Box = Pick<Outbox, "enqueue" | "subscribe" | "discard" | "flush"> & { entries: () => Promise<OutboxEntry[]> };
type Req = { method: OutboxEntry["method"]; path: string; body?: unknown };
type UploadPatch = Partial<Pick<Recording, "upload" | "owner" | "ownerPending">>;
type Write = { id: string; kind: "create" } | { id: string; kind: "points"; to: number } | { id: string; kind: "finish" } | { id: string; kind: "delete" };

const createPath = "/v1/activities";
const activityPath = (id: string) => `/v1/activities/${id}`;
const pointsPath = (id: string) => `${activityPath(id)}/points`;
/**
 * `upload.retry` goes up after a 404 for points or the finish once the create has landed: the API keeps that answer
 * for the key (it may be from before the create), so the same write goes again under a new key. Other failures keep it.
 */
const again = (r: Recording) => (r.upload.retry ? `:${r.upload.retry}` : "");
const finishKey = (r: Recording) => keyFor(`${r.id}:finish:${r.endedAt}:${r.upload.edits ?? 0}${again(r)}`);

/** Which of this recording's requests an outbox entry is, if any. */
function writeOf(e: OutboxEntry, id: string): Write | undefined {
  if (e.method === "POST" && e.path === createPath && (e.body as { id?: unknown } | undefined)?.id === id) return { id, kind: "create" };
  if (e.path === pointsPath(id)) {
    const last = (e.body as { points: number[][] }).points.at(-1)?.[0] ?? -1;
    return { id, kind: "points", to: last + 1 };
  }
  if (e.method === "PATCH" && e.path === activityPath(id)) return { id, kind: "finish" };
  if (e.method === "DELETE" && e.path === activityPath(id)) return { id, kind: "delete" };
  return undefined;
}

export function createUploader(d: {
  db: RecorderDb;
  outbox: Box;
  /** The signed-in account's id, or undefined when signed out (or it can't be told now). */
  account: () => Promise<string | undefined>;
  /** The account the API last named for this same session, when it can't be asked now (offline). */
  lastAccount?: () => string | undefined;
  /**
   * The browser's session hint: whether it says someone is signed in, the session marker (signed-in.ts), and whether
   * that marker is shared by every tab. Tells a hike started signed in, account not known yet, from one started signed out.
   */
  session?: () => { signedIn: boolean; epoch: string; shared: boolean };
  /** Writes the upload fields. The app passes the recorder's `update`, so the recorder's next save keeps them. */
  save?: (id: string, patch: UploadPatch) => Promise<unknown>;
  now?: () => number;
}) {
  const { db, outbox, account, lastAccount = () => undefined, session = () => ({ signedIn: false, epoch: "", shared: true }), now = Date.now } = d;
  const save = d.save ?? ((id: string, patch: UploadPatch) => db.recordings.update(id, patch));
  /** What each of our outbox keys is, so its answer can be acted on. */
  const writes = new Map<string, Write>();
  /** Answers received but not handled yet, by key: the recording they're for. Each one steps it again. */
  const answering = new Map<string, string>();
  /** Per recording: the points request waiting in the outbox, and when the last chunk was queued. */
  const waiting = new Map<string, { key: string; to: number }>();
  const lastChunkAt = new Map<string, number>();

  // One step at a time, so two can't queue the same chunk.
  let chain: Promise<unknown> = Promise.resolve();
  function serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = chain.then(fn);
    chain = run.catch((e) => console.error("upload:", e));
    return run;
  }
  async function settled() {
    let c: Promise<unknown>;
    do {
      c = chain;
      await c;
    } while (c !== chain);
  }

  const setUpload = (r: Recording, change: Partial<Recording["upload"]>) => {
    r.upload = { ...r.upload, ...change };
    return save(r.id, { upload: r.upload });
  };

  const drop = async (key: string) => {
    writes.delete(key);
    await outbox.discard(key);
  };

  /** Queues one of the recording's writes, for its owner only: the outbox holds it while anyone else is signed in. */
  async function enqueue(r: Recording, key: string, w: Write, req: Req) {
    writes.set(key, w);
    try {
      await outbox.enqueue({ ...req, key, owner: r.owner });
    } catch (e) {
      // Already queued (a step ran again before its `sent`): the same key is the same write.
      if ((e as { name?: string } | null)?.name !== "ConstraintError") throw e;
    }
  }

  /**
   * Gives a recording with no owner yet its owner, if that can be told; false while it must wait. Started signed in,
   * the recorder wrote that session on it (`ownerPending`) before any lookup: only the account the API names (or last
   * named) for that same session gets it, never whoever signs in next. Recorded signed out, the first to sign in does.
   */
  async function claim(r: Recording, me: string | undefined): Promise<boolean> {
    const s = session();
    let owner: string | undefined;
    // Started signed in: only an answer for that same session (checked now, after the lookup) can claim it.
    if (r.ownerPending !== undefined) owner = s.shared && s.epoch === r.ownerPending ? (me ?? lastAccount()) : undefined;
    else owner = me ?? lastAccount();
    if (owner === undefined) {
      if (r.ownerPending === undefined && s.signedIn) {
        r.ownerPending = s.epoch;
        await save(r.id, { ownerPending: s.epoch });
      }
      return r.ownerPending === undefined; // signed out: nothing to send until someone signs in (checked next)
    }
    r.owner = owner;
    r.ownerPending = undefined;
    await save(r.id, { owner, ownerPending: undefined });
    return true;
  }

  /** Whether the points since the last chunk are due: 120 of them, or 2 minutes. */
  const due = (r: Recording, covered: number) =>
    r.nextSeq - covered >= CHUNK_POINTS || (r.nextSeq > covered && now() - (lastChunkAt.get(r.id) ?? r.startedAt) >= CHUNK_MS);

  /** Queues whatever this recording needs next. `force` sends the points there are now, due or not. */
  async function step(id: string, force = false) {
    const r = await db.recordings.get(id);
    if (!r) return;
    if (toWipe(r)) await gone(r);
    if (stopped(r)) return;
    const me = await account();
    if (r.owner === undefined && !(await claim(r, me))) return;
    if (!me) return; // signed out (or offline): everything stays on the phone until it can go
    if ([...answering.values()].includes(id)) return; // an answer still to handle steps again
    const all = await outbox.entries();
    const mine = all.flatMap((e) => {
      const w = writeOf(e, id);
      return w ? [{ e, w }] : [];
    });
    if (r.owner !== me) {
      // Another account is signed in: never sent under it. Its waiting writes go; the phone still has everything.
      for (const { e } of mine) await drop(e.key);
      return;
    }
    // Left the outbox with no answer here (another tab's outbox sent it): forget it, and send again if need be.
    const inOutbox = new Set(all.map((e) => e.key));
    for (const [key, w] of writes) if (w.id === id && !inOutbox.has(key)) writes.delete(key);
    if (r.upload.deleted) {
      // A tombstone: only the account's DELETE is still to go, and only under its owner's session (checked above).
      const queued = mine.find(({ e, w }) => w.kind === "delete" && e.state === "queued");
      for (const { e } of mine) if (e !== queued?.e) await drop(e.key);
      if (queued) writes.set(queued.e.key, queued.w);
      // The key names the account, so an answer another session got for the same hike is never replayed for this one.
      else await enqueue(r, keyFor(`${id}:delete:${me}`), { id, kind: "delete" }, { method: "DELETE", path: activityPath(id) });
      return;
    }
    if (mine.some(({ e }) => e.state === "failed" && isGone(e.error ?? ""))) return gone(r);
    if (mine.some(({ e }) => e.state === "failed" && REFUSED.includes(e.error ?? ""))) return refused(r);
    // Expired or refused writes are replaced by sending again from the phone.
    const stale = mine.filter(({ e }) => e.state !== "queued");
    // A 404 for points or the finish that no uploader heard (the page closed first) is handled as onFailed would:
    // the API keeps that answer for its key, so they go again under a new one.
    const missed = stale.some(({ e, w }) => w.kind !== "create" && e.state === "failed" && e.error === "not_found");
    if (missed && r.upload.created) await setUpload(r, { retry: (r.upload.retry ?? 0) + 1 });
    for (const { e } of stale) await drop(e.key);
    const queued = mine.filter(({ e }) => e.state === "queued");
    for (const { e, w } of queued) writes.set(e.key, w);
    // Only what was dropped is asked for again: a chunk that expired doesn't undo a create the server confirmed.
    if (stale.some(({ w }) => w.kind === "create")) await setUpload(r, { created: false });
    if (stale.some(({ w }) => w.kind === "finish")) await setUpload(r, { finishQueued: false });

    if (!r.upload.created) {
      if (!queued.some(({ w }) => w.kind === "create")) {
        await enqueue(r, keyFor(`${id}:create`), { id, kind: "create" }, { method: "POST", path: createPath, body: { id, owner: me, activity: r.activity, trail: r.trail?.slug ?? null, startedAt: r.startedAt } });
      }
      // Points and the finish wait for the create's `sent` (which steps again). Sent behind a create that gave up,
      // they'd find no hike, and the API keeps that 404 for their keys.
      return;
    }

    const pending = queued.find(({ w }) => w.kind === "points");
    const covered = pending?.w.kind === "points" ? pending.w.to : r.upload.sentSeq;
    if (pending) waiting.set(id, { key: pending.e.key, to: covered });
    else waiting.delete(id);
    const full = covered - r.upload.sentSeq >= MAX_CHUNK_POINTS;
    if (r.nextSeq > covered && !full && (force || r.state === "finished" || due(r, covered))) {
      // A request still waiting (offline, signed out, rate-limited) is swapped for one that also carries the new points.
      if (pending) await drop(pending.e.key);
      const from = r.upload.sentSeq;
      const to = Math.min(r.nextSeq, from + MAX_CHUNK_POINTS);
      const pts = await db.points.where("[recordingId+seq]").between([id, from], [id, to], true, false).toArray();
      const key = keyFor(`${id}:points:${from}-${to}${again(r)}`);
      await enqueue(r, key, { id, kind: "points", to }, { method: "POST", path: pointsPath(id), body: { points: pts.map((p) => [p.seq, p.t, p.lon, p.lat, p.ele, p.accuracy, p.speed]) } });
      waiting.set(id, { key, to });
      lastChunkAt.set(id, now());
      return;
    }

    // The finish goes once every point has been sent, so the server works out the stats from the whole track.
    if (r.state !== "finished" || pending || r.upload.sentSeq < r.nextSeq || queued.some(({ w }) => w.kind === "finish")) return;
    const waypoints = (await db.waypoints.where("recordingId").equals(id).toArray()).map(({ recordingId: _, ...w }) => w);
    await enqueue(r, finishKey(r), { id, kind: "finish" }, {
      method: "PATCH",
      path: activityPath(id),
      body: { endedAt: r.endedAt, activity: r.activity, name: r.name ?? "", note: r.note ?? "", pauses: r.pauses, autoPauses: r.autoPauses, gaps: r.gaps, waypoints },
    });
    if (!r.upload.finishQueued) await setUpload(r, { finishQueued: true });
  }

  const dropAll = async (id: string) => {
    for (const e of await outbox.entries()) if (writeOf(e, id)) await drop(e.key);
    waiting.delete(id);
  };
  /**
   * Removes a recording's points and marks, and in the same transaction turns the row into a tombstone marked with
   * `change`, with nothing on it about where they went or what they wrote, or deletes it (undefined): a page closed part way leaves the whole hike, or the row that says what's still to do (a tombstone
   * still sends the account's DELETE), never a normal-looking hike with no points.
   */
  const wipe = (r: Recording, change?: Partial<Recording["upload"]>, still: (row: Recording | undefined) => boolean = () => true) =>
    db.transaction("rw", db.recordings, db.points, db.waypoints, async () => {
      // `still` is checked on the row as it is now, inside the transaction: nothing changes between check and removal.
      if (!still(await db.recordings.get(r.id))) return false;
      await db.points.where("recordingId").equals(r.id).delete();
      await db.waypoints.where("recordingId").equals(r.id).delete();
      if (!change) return db.recordings.delete(r.id);
      r.upload = { ...r.upload, ...change };
      // One still recording keeps its row: the recorder is writing to it, and a reload has to find it.
      if (r.state === "finished") await db.recordings.put({ ...tombstone(r), upload: r.upload });
      else await db.recordings.update(r.id, { upload: r.upload });
    });

  /** Deleted in the account (from another device, say): stop, and the phone's copy goes too. */
  async function gone(r: Recording, still?: (row: Recording | undefined) => boolean) {
    if ((await wipe(r, { gone: true }, still)) === false) return;
    // Still being recorded: the recorder has to hear of it now, not with the next point (while paused there are none).
    // After the removal's transaction, which the recorder's own write would otherwise wait for, and it for the recorder.
    if (r.state !== "finished") await save(r.id, { upload: r.upload });
    await dropAll(r.id);
  }

  /** The API refused one of its writes as invalid: stop for good. The phone keeps it, and the summary says so. */
  async function refused(r: Recording) {
    await setUpload(r, { refused: true });
    await dropAll(r.id);
  }

  /** The account's copy is gone: so is the tombstone. */
  const buried = (id: string) => db.recordings.delete(id);

  /** The account measured the filled gaps itself: its lengths go on the phone's copy, never over a choice made since. */
  const measured = (id: string, body: unknown) => {
    const answer = hikeAnswer(body, id);
    if (!answer) return;
    return db.transaction("rw", db.recordings, async () => {
      const cur = await db.recordings.get(id);
      if (cur) await db.recordings.update(id, { gaps: withLengths(cur.gaps, answer.gaps) });
    });
  };

  async function onSent(key: string, w: Write, body: unknown) {
    const r = await db.recordings.get(w.id);
    if (!r) return;
    if (w.kind === "delete") return buried(w.id);
    if (w.kind === "create") await setUpload(r, { created: true });
    else if (w.kind === "points") {
      if (w.to > r.upload.sentSeq) await setUpload(r, { sentSeq: w.to });
      if (waiting.get(w.id)?.key === key) waiting.delete(w.id);
    } else if (key === finishKey(r)) {
      await measured(w.id, body);
      await setUpload(r, { saved: true });
    }
    await step(w.id);
  }

  async function onFailed(key: string, w: Write, error: string) {
    const r = await db.recordings.get(w.id);
    if (!r) return;
    if (w.kind === "delete") {
      // Only the DELETE's success retires the tombstone (the API answers 200 for its owner's hike deleted already). A 404
      // is what any other session gets, and the account the phone last heard of may be stale, so it says nothing about
      // the owner's copy: the tombstone stays and the DELETE goes again under the owner's session.
      return drop(key);
    }
    if (isGone(error)) return gone(r);
    if (REFUSED.includes(error)) return refused(r);
    // Sent while another account's session was in the browser (or before the create landed): the phone still has it all.
    if (WRONG_SESSION.includes(error)) await drop(key);
    // Not stepped again now (another session's 404 would come straight back): the next step sends it, under a new key.
    if (error === "not_found" && r.upload.created && w.kind !== "create") await setUpload(r, { retry: (r.upload.retry ?? 0) + 1 });
    // Either way the next chunk starts from the last sent point again, so nothing is skipped.
    if (waiting.get(w.id)?.key === key) waiting.delete(w.id);
  }

  outbox.subscribe((e: OutboxEvent) => {
    if (e.type === "sign-in-needed") {
      // The session ended: nothing waits to go out under whoever signs in next. `resume` queues it again from the phone.
      void serial(async () => {
        await dropRecordingWrites(outbox);
        writes.clear();
        waiting.clear();
      });
      return;
    }
    if (e.type !== "sent" && e.type !== "failed" && e.type !== "expired") return;
    const w = writes.get(e.key);
    if (!w) return;
    writes.delete(e.key);
    answering.set(e.key, w.id);
    void serial(async () => {
      answering.delete(e.key);
      if (e.type === "sent") await onSent(e.key, w, e.body);
      else if (e.type === "failed") await onFailed(e.key, w, e.error);
      else await step(w.id, true); // expired: dropped and sent again from the phone, with the points there are now
    });
  });

  return {
    started: (r: Recording) => serial(() => step(r.id)),
    /** Cheap on every point: only looks further when a chunk could be due (and the create has landed: its `sent` steps). */
    point(r: Recording): Promise<void> {
      if (stopped(r) || !r.upload.created) return Promise.resolve();
      const w = waiting.get(r.id);
      const covered = w?.to ?? r.upload.sentSeq;
      if (covered - r.upload.sentSeq >= MAX_CHUNK_POINTS || !due(r, covered)) return Promise.resolve();
      return serial(() => step(r.id));
    },
    finished: (r: Recording) => serial(() => step(r.id, true)),
    /** After a name, type, note or gap-repair change: the finish is sent again with the new values. */
    edited: (r: Recording) =>
      serial(async () => {
        const fresh = await db.recordings.get(r.id);
        if (fresh?.state !== "finished" || fresh.upload.gone || fresh.upload.refused) return;
        await setUpload(fresh, { saved: false, finishQueued: false, edits: (fresh.upload.edits ?? 0) + 1 });
        await step(r.id);
      }),
    /**
     * Deletes a hike: its points go from the phone at once, and nothing more goes up for it. A hike that never reached
     * an account goes completely. Otherwise a tombstone stays (never shown) until the owner's session has sent the
     * account's DELETE. `activity` is for a hike only in the account (not on this phone): it's theirs who is signed in.
     */
    removed: (id: string, activity?: { activity: Recording["activity"]; startedAt: number }) =>
      serial(async () => {
        const r = await db.recordings.get(id);
        if (r) {
          // The tombstone is written with the points' removal, before the outbox is touched.
          await wipe(r, r.owner === undefined ? undefined : { gone: true, deleted: true });
          await dropAll(id);
          if (r.owner === undefined) return;
        } else {
          const owner = await account();
          if (!owner || !activity) throw new Error("can't tell whose hike this is");
          await db.recordings.put(tombstone({ id, owner, ...activity }));
        }
        await step(id);
      }),
    /**
     * A saved hike that `account`'s complete list doesn't have: it was deleted elsewhere, so it goes from the phone too.
     * Only a hike of that account's goes, and only while `still` says the list is about the session signed in now:
     * both are checked in the transaction that removes it.
     */
    missing: (id: string, account: string, still: () => boolean = () => true) =>
      serial(async () => {
        const ok = (r: Recording | undefined): r is Recording => still() && r?.owner === account && !!r.upload.saved && !r.upload.gone && !r.upload.deleted;
        const r = await db.recordings.get(id);
        if (ok(r)) await gone(r, ok);
      }),
    /** Queued outbox writes for this recording (its create, a chunk, its finish). */
    pending: async (id: string): Promise<number> => {
      await settled();
      return (await outbox.entries()).filter((e) => e.state === "queued" && writeOf(e, id)).length;
    },
    /** Sends a recording again from the phone: its create, every point not yet sent, then the finish. */
    replay: (r: Recording) => serial(() => step(r.id, true)),
    /** After sign-in, coming back online or opening the app: carries on with every recording not yet saved (or still to be removed). */
    async resume(): Promise<void> {
      const open = await db.recordings.filter((r) => !stopped(r) || toWipe(r)).primaryKeys();
      for (const id of open) await serial(() => step(id, true));
      await outbox.flush(); // writes held back by a 401 go now
    },
  };
}
export type Uploader = ReturnType<typeof createUploader>;

/** What's kept of a deleted hike until its DELETE has gone: whose it is, and nothing about where they went. */
const tombstone = ({ id, owner, ownerPending, activity, startedAt }: Pick<Recording, "id" | "owner" | "ownerPending" | "activity" | "startedAt">): Recording => ({
  id, owner, ownerPending, activity, state: "finished", startedAt, endedAt: startedAt, pauses: [], autoPauses: [], gaps: [], nextSeq: 0,
  batterySaver: false, autoPauseOn: false, offRouteOn: false, upload: { created: true, sentSeq: 0, finishQueued: true, saved: true, gone: true, deleted: true },
});

/**
 * How many requests are still to go up before a finished recording is saved: its create, the points not yet sent (in
 * requests of up to 600), and the finish. What the summary's "Uploading N pieces" counts.
 */
export const piecesLeft = (r: Recording): number =>
  r.upload.saved ? 0 : (r.upload.created ? 0 : 1) + Math.ceil(Math.max(0, r.nextSeq - r.upload.sentSeq) / MAX_CHUNK_POINTS) + 1;
