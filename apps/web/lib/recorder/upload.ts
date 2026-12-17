// Sends recordings to the hiker's account as they go, through the offline outbox. The phone stays the source of
// truth: points are read from trailaroo-rec for each request, `upload.sentSeq` moves only when the outbox says a
// chunk was sent, and a recording only goes to the account it belongs to. Load only from lazy chunks (Dexie).
import { v5 as uuidv5 } from "uuid";
import * as z from "zod/mini";
import { dropRecordingWrites, type Outbox, type OutboxEntry, type OutboxEvent } from "../outbox";
import { isSignedIn, markSignedIn } from "../signed-in";
import type { RecorderDb, Recording } from "./db";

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
 * Whether the recording is gone for good: deleted (410), or its create got a 404 (the id is in another account; a
 * create sent under the wrong session gets 409 instead). A 404 for points or the finish is the wrong session or "not
 * created yet", so it's sent again.
 */
const isGone = (w: Write, error: string) => error === "deleted" || (error === "not_found" && w.kind === "create");
/** The API refused the write as invalid (400). The same request (same key) would get the same answer, so it stops. */
const REFUSED = "invalid_request";
/** Whether nothing more goes up for a recording (a tombstone still sends its DELETE). */
const stopped = (r: Recording) => !r.upload.deleted && (r.upload.saved || !!r.upload.gone || !!r.upload.refused);
/** Refusals that are about the session that sent the write, not the recording: drop it, keep everything, send again. */
const WRONG_SESSION = ["wrong_account", "not_found"];

type Box = Pick<Outbox, "enqueue" | "subscribe" | "discard" | "flush"> & { entries: () => Promise<OutboxEntry[]> };
type UploadPatch = Partial<Pick<Recording, "upload" | "owner">>;
type Write = { id: string; kind: "create" } | { id: string; kind: "points"; to: number } | { id: string; kind: "finish" } | { id: string; kind: "delete" };

const createPath = "/v1/activities";
const activityPath = (id: string) => `/v1/activities/${id}`;
const pointsPath = (id: string) => `${activityPath(id)}/points`;
const finishKey = (r: Recording) => keyFor(`${r.id}:finish:${r.endedAt}:${r.upload.edits ?? 0}`);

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
  /** Writes the upload fields. The app passes the recorder's `update`, so the recorder's next save keeps them. */
  save?: (id: string, patch: UploadPatch) => Promise<unknown>;
  now?: () => number;
}) {
  const { db, outbox, account, now = Date.now } = d;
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

  async function enqueue(key: string, w: Write, req: Parameters<Box["enqueue"]>[0]) {
    writes.set(key, w);
    try {
      await outbox.enqueue({ ...req, key });
    } catch (e) {
      // Already queued (a step ran again before its `sent`): the same key is the same write.
      if ((e as { name?: string } | null)?.name !== "ConstraintError") throw e;
    }
  }

  /** Whether the points since the last chunk are due: 120 of them, or 2 minutes. */
  const due = (r: Recording, covered: number) =>
    r.nextSeq - covered >= CHUNK_POINTS || (r.nextSeq > covered && now() - (lastChunkAt.get(r.id) ?? r.startedAt) >= CHUNK_MS);

  /** Queues whatever this recording needs next. `force` sends the points there are now, due or not. */
  async function step(id: string, force = false) {
    const r = await db.recordings.get(id);
    if (!r || stopped(r)) return;
    const me = await account();
    if (!me) return; // signed out: everything stays on the phone until sign-in
    if (r.owner === undefined) {
      r.owner = me;
      await save(id, { owner: me });
    }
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
      else await enqueue(keyFor(`${id}:delete:${me}`), { id, kind: "delete" }, { method: "DELETE", path: activityPath(id) });
      return;
    }
    if (mine.some(({ e, w }) => e.state === "failed" && isGone(w, e.error ?? ""))) return gone(r);
    if (mine.some(({ e }) => e.state === "failed" && e.error === REFUSED)) return refused(r);
    // Expired or refused writes are replaced by sending again from the phone.
    const stale = mine.filter(({ e }) => e.state !== "queued");
    for (const { e } of stale) await drop(e.key);
    const queued = mine.filter(({ e }) => e.state === "queued");
    for (const { e, w } of queued) writes.set(e.key, w);
    // Only what was dropped is asked for again: a chunk that expired doesn't undo a create the server confirmed.
    if (stale.some(({ w }) => w.kind === "create")) await setUpload(r, { created: false });
    if (stale.some(({ w }) => w.kind === "finish")) await setUpload(r, { finishQueued: false });

    if (!r.upload.created && !queued.some(({ w }) => w.kind === "create")) {
      await enqueue(keyFor(`${id}:create`), { id, kind: "create" }, { method: "POST", path: createPath, body: { id, owner: me, activity: r.activity, trail: r.trail?.slug ?? null, startedAt: r.startedAt } });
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
      const key = keyFor(`${id}:points:${from}-${to}`);
      await enqueue(key, { id, kind: "points", to }, { method: "POST", path: pointsPath(id), body: { points: pts.map((p) => [p.seq, p.t, p.lon, p.lat, p.ele, p.accuracy, p.speed]) } });
      waiting.set(id, { key, to });
      lastChunkAt.set(id, now());
      return;
    }

    // The finish goes once every point has been sent, so the server works out the stats from the whole track.
    if (r.state !== "finished" || pending || r.upload.sentSeq < r.nextSeq || queued.some(({ w }) => w.kind === "finish")) return;
    const waypoints = (await db.waypoints.where("recordingId").equals(id).toArray()).map(({ recordingId: _, ...w }) => w);
    await enqueue(finishKey(r), { id, kind: "finish" }, {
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
  const removePoints = (id: string) =>
    db.transaction("rw", db.points, db.waypoints, async () => {
      await db.points.where("recordingId").equals(id).delete();
      await db.waypoints.where("recordingId").equals(id).delete();
    });

  /** Deleted on the server (from another device, say), or its id is another account's: stop, and the phone's copy goes too. */
  async function gone(r: Recording) {
    await setUpload(r, { gone: true });
    await dropAll(r.id);
    await removePoints(r.id);
  }

  /** The API refused one of its writes as invalid: stop for good. The phone keeps it, and the summary says so. */
  async function refused(r: Recording) {
    await setUpload(r, { refused: true });
    await dropAll(r.id);
  }

  /** The account's copy is gone: so is the tombstone. */
  const buried = (id: string) => db.recordings.delete(id);

  async function onSent(key: string, w: Write) {
    const r = await db.recordings.get(w.id);
    if (!r) return;
    if (w.kind === "delete") return buried(w.id);
    if (w.kind === "create") await setUpload(r, { created: true });
    else if (w.kind === "points") {
      if (w.to > r.upload.sentSeq) await setUpload(r, { sentSeq: w.to });
      if (waiting.get(w.id)?.key === key) waiting.delete(w.id);
    } else if (key === finishKey(r)) await setUpload(r, { saved: true });
    await step(w.id);
  }

  async function onFailed(key: string, w: Write, error: string) {
    const r = await db.recordings.get(w.id);
    if (!r) return;
    if (w.kind === "delete") {
      // Not there (404) or already deleted (410) for its owner: done. For any other session, or any other answer, the
      // tombstone stays and the DELETE is queued again when the owner is signed in.
      if (["not_found", "deleted"].includes(error) && (await account()) === r.owner) return buried(r.id);
      return drop(key);
    }
    if (isGone(w, error)) return gone(r);
    if (error === REFUSED) return refused(r);
    // Sent while another account's session was in the browser (or before the create landed): the phone still has it all.
    if (WRONG_SESSION.includes(error)) await drop(key);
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
      if (e.type === "sent") await onSent(e.key, w);
      else if (e.type === "failed") await onFailed(e.key, w, e.error);
      else await step(w.id, true); // expired: dropped and sent again from the phone, with the points there are now
    });
  });

  return {
    started: (r: Recording) => serial(() => step(r.id)),
    /** Cheap on every point: only looks further when a chunk could be due. */
    point(r: Recording): Promise<void> {
      if (stopped(r)) return Promise.resolve();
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
        await dropAll(id);
        await removePoints(id);
        if (r && r.owner === undefined) return db.recordings.delete(id);
        if (r) await setUpload(r, { gone: true, deleted: true });
        else {
          const owner = await account();
          if (!owner || !activity) throw new Error("can't tell whose hike this is");
          await db.recordings.put(tombstone(id, owner, activity));
        }
        await step(id);
      }),
    /** A saved hike the account's complete list doesn't have: it was deleted elsewhere, so it goes from the phone too. */
    missing: (id: string) =>
      serial(async () => {
        const r = await db.recordings.get(id);
        if (r?.upload.saved && !r.upload.gone && !r.upload.deleted) await gone(r);
      }),
    /** Queued outbox writes for this recording (its create, a chunk, its finish). */
    pending: async (id: string): Promise<number> => {
      await settled();
      return (await outbox.entries()).filter((e) => e.state === "queued" && writeOf(e, id)).length;
    },
    /** Sends a recording again from the phone: its create, every point not yet sent, then the finish. */
    replay: (r: Recording) => serial(() => step(r.id, true)),
    /** After sign-in, coming back online or opening the app: carries on with every recording not yet saved. */
    async resume(): Promise<void> {
      const open = await db.recordings.filter((r) => !stopped(r)).primaryKeys();
      for (const id of open) await serial(() => step(id, true));
      await outbox.flush(); // writes held back by a 401 go now
    },
  };
}
export type Uploader = ReturnType<typeof createUploader>;

/** The row kept for a hike deleted here that's only in the account, until its DELETE has gone. */
const tombstone = (id: string, owner: string, a: { activity: Recording["activity"]; startedAt: number }): Recording => ({
  id, owner, activity: a.activity, state: "finished", startedAt: a.startedAt, endedAt: a.startedAt, pauses: [], autoPauses: [], gaps: [], nextSeq: 0,
  batterySaver: false, autoPauseOn: false, offRouteOn: false, upload: { created: true, sentSeq: 0, finishQueued: true, saved: true, gone: true, deleted: true },
});

/**
 * How many requests are still to go up before a finished recording is saved: its create, the points not yet sent (in
 * requests of up to 600), and the finish. What the summary's "Uploading N pieces" counts.
 */
export const piecesLeft = (r: Recording): number =>
  r.upload.saved ? 0 : (r.upload.created ? 0 : 1) + Math.ceil(Math.max(0, r.nextSeq - r.upload.sentSeq) / MAX_CHUNK_POINTS) + 1;

const meSchema = z.object({ id: z.string().check(z.minLength(1)) });
/** After an answer that wasn't an account (offline, a server error), wait this long before asking again. */
const ASK_AGAIN_MS = 60_000;
let known: Promise<string | undefined> | undefined;
let askAgainAt = 0;
/**
 * The signed-in account's id, asked of the API once per sign-in (the session cookie is HttpOnly). Undefined when
 * signed out, or when it can't be told now (offline): then nothing is queued until it can. A 401 means the session
 * ended, so the hint is cleared and nothing is asked again until the next sign-in.
 */
export function signedInAccount(): Promise<string | undefined> {
  if (!isSignedIn()) {
    known = undefined;
    return Promise.resolve(undefined);
  }
  if (!known || (askAgainAt && Date.now() >= askAgainAt)) {
    askAgainAt = 0;
    const asked = fetch("/v1/me", { cache: "no-store" })
      .then(async (res) => {
        if (res.status === 401) markSignedIn(false);
        const me = meSchema.safeParse(res.ok ? await res.json() : undefined);
        return me.success ? me.data.id : undefined;
      })
      .catch(() => undefined);
    known = asked;
    void asked.then((id) => {
      if (id === undefined && known === asked) askAgainAt = Date.now() + ASK_AGAIN_MS;
    });
  }
  return known;
}
/** Forget the account (signed in or out, or the API said the session ended). */
export const forgetAccount = () => {
  known = undefined;
  askAgainAt = 0;
};
