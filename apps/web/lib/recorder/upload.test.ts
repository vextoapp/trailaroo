import type { Fix, Point } from "@trailaroo/core/recording";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { describe, expect, it, vi } from "vitest";
import type { LocationSource } from "../location";
import type { OutboxEntry, OutboxEvent, WriteMethod } from "../outbox";
import { openRecorderDb, type Recording } from "./db";
import { createRecorder } from "./recorder";
import { CHUNK_MS, CHUNK_POINTS, createUploader, piecesLeft } from "./upload";

vi.mock("../lighthouse", () => ({ identifyMember: async () => {} }));

/**
 * An outbox the test drives. Online, it sends each write as soon as it's queued (oldest first) and reports it `sent`.
 * Offline (no signal, or the API answering 401), writes wait in order. `refusals` make the next sends get a refusal.
 * Like the API, points or a finish for a hike not created yet get a 404, which is kept for that key and given again.
 */
function fakeOutbox() {
  let list: OutboxEntry[] = [];
  const listeners = new Set<(e: OutboxEvent) => void>();
  const emit = (e: OutboxEvent) => {
    for (const l of listeners) l(e);
  };
  let t = 0;
  const box = {
    online: true,
    /** What the "API" answers a write it takes. */
    answer: (_: OutboxEntry): unknown => null,
    refuse: undefined as { status: number; error: string } | undefined,
    /** Refusals for the next sends, one each. */
    refusals: [] as { status: number; error: string }[],
    enqueued: [] as OutboxEntry[],
    sent: [] as OutboxEntry[],
    /** Hikes the "API" has. */
    created: new Set<string>(),
    /** Answers the "API" keeps for a key and gives again (a 404 for a hike that wasn't there yet). */
    kept: new Map<string, { status: number; error: string }>(),
    /** The first points request queued finds a 404 already kept for its key (sent before the create landed, say). */
    keptForFirstPoints: false,
    /** The page closes as the first points request goes: its answer stays in the outbox, and no uploader hears it. */
    closeBeforeFirstPoints: false,
    async enqueue(req: { method: WriteMethod; path: string; body?: unknown; key?: string; owner?: string }): Promise<string> {
      const key = req.key ?? `k${t}`;
      if (list.some((e) => e.key === key)) throw Object.assign(new Error("Key already exists"), { name: "ConstraintError" });
      const e: OutboxEntry = { key, method: req.method, path: req.path, body: req.body, owner: req.owner, createdAt: t++, attempts: 0, state: "queued" };
      if (box.keptForFirstPoints && isPoints(e)) {
        box.keptForFirstPoints = false;
        box.kept.set(key, { status: 404, error: "not_found" });
      }
      list.push(e);
      box.enqueued.push(e);
      if (box.online) void box.flush();
      return key;
    },
    entries: async () => list.map((e) => ({ ...e })),
    discard: async (key: string) => {
      list = list.filter((e) => e.key !== key);
    },
    async flush(): Promise<void> {
      for (;;) {
        const e = list.find((x) => x.state === "queued");
        if (!box.online || !e) return;
        if (box.closeBeforeFirstPoints && isPoints(e)) {
          box.closeBeforeFirstPoints = false;
          listeners.clear();
        }
        const hike = e.path.split("/")[3];
        const notThere = hike !== undefined && (isPoints(e) || e.method === "PATCH") && !box.created.has(hike) ? { status: 404, error: "not_found" } : undefined;
        const no = box.refusals.shift() ?? box.refuse ?? box.kept.get(e.key) ?? notThere;
        if (no === notThere && notThere) box.kept.set(e.key, notThere);
        if (no) {
          e.state = "failed";
          e.error = no.error;
          emit({ type: "failed", key: e.key, status: no.status, error: no.error });
        } else {
          list = list.filter((x) => x !== e);
          box.sent.push(e);
          if (e.path === "/v1/activities") box.created.add((e.body as { id: string }).id);
          emit({ type: "sent", key: e.key, status: 200, body: box.answer(e) });
        }
        await Promise.resolve();
      }
    },
    /** The API answered 401: the outbox keeps its writes and says so. */
    signInNeeded() {
      box.online = false;
      emit({ type: "sign-in-needed" });
    },
    /** Every queued write is now older than the outbox keeps them. */
    expireAll() {
      for (const e of list.filter((x) => x.state === "queued")) {
        e.state = "expired";
        emit({ type: "expired", key: e.key });
      }
    },
    subscribe(l: (e: OutboxEvent) => void) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
  return box;
}
type Box = ReturnType<typeof fakeOutbox>;

const isPoints = (e: OutboxEntry) => e.path.endsWith("/points");
const seqsOf = (e: OutboxEntry) => (e.body as { points: number[][] }).points.map((p) => p[0]);
/** The [first, last] seq of each points request. */
const chunks = (list: OutboxEntry[]) => list.filter(isPoints).map((e) => [seqsOf(e)[0], seqsOf(e).at(-1)]);
const kinds = (list: OutboxEntry[]) => list.map((e) => (e.method === "POST" && e.path === "/v1/activities" ? "create" : isPoints(e) ? "points" : `${e.method}`));
/** Every seq the server got, in order (a seq sent twice shows twice). */
const sentSeqs = (box: Box) => box.sent.filter(isPoints).flatMap(seqsOf);
const range = (n: number) => Array.from({ length: n }, (_, i) => i);

/** Fix `i` at time `t`, about 0.9 m east of the one before. */
const fix = (t: number, i: number): Fix => ({ t, lon: 149.1 + i * 1e-5, lat: -35.3, ele: 600, accuracy: 5, speed: 1, heading: null });
const START = { activity: "hiking", batterySaver: false, autoPauseOn: false, offRouteOn: true } as const;

let n = 0;
/** The real recorder on fake-indexeddb, wired to the uploader the way `recorder()` wires them. */
function setup(account: string | null = "account-a", ask?: () => Promise<string | undefined>) {
  const db = openRecorderDb({ dexie: { indexedDB: new IDBFactory(), IDBKeyRange }, name: `up${n++}` });
  const clock = { now: 0 };
  let onFix: ((f: Fix) => void) | undefined;
  const source: LocationSource = {
    current: async () => [149.1, -35.3],
    watch(cb) {
      onFix = cb;
      return () => {
        onFix = undefined;
      };
    },
  };
  const rec = createRecorder({ db, source, now: () => clock.now, lock: (_, fn) => fn().then(() => true), flag: () => true });
  const box = fakeOutbox();
  const who: { id: string | undefined } = { id: account ?? undefined };
  const up = createUploader({ db, outbox: box, account: ask ?? (async () => who.id), now: () => clock.now, save: (id, patch) => rec.update(id, patch) });
  rec.on((e) => void up[e.type](e.recording));
  let i = 0;
  /** `count` more fixes, `everyMs` apart, each handled by the recorder and the uploader before the next comes. */
  const walk = async (id: string, count: number, everyMs = 1000) => {
    for (let k = 0; k < count; k++, i++) {
      clock.now += everyMs;
      onFix?.(fix(clock.now, i));
      await rec.points(id);
      await up.pending(id);
    }
  };
  const stored = async (id: string) => (await db.recordings.get(id)) as Recording;
  return { db, clock, rec, box, who, up, walk, stored };
}

describe("uploader", () => {
  it("creates the activity first, then sends a chunk every 120 points", async () => {
    const { rec, box, walk, stored } = setup();
    const r = await rec.start(START);
    await walk(r.id, 250);
    expect(kinds(box.enqueued)).toEqual(["create", "points", "points"]);
    expect(box.enqueued[0]?.body).toEqual({ id: r.id, owner: "account-a", activity: "hiking", trail: null, startedAt: 0 });
    expect(chunks(box.enqueued)).toEqual([
      [0, 119],
      [120, 239],
    ]);
    expect(CHUNK_POINTS).toBe(120);
    expect((await stored(r.id)).upload).toMatchObject({ created: true, sentSeq: 240, saved: false });
  });

  it("sends a chunk after 2 minutes even with fewer points", async () => {
    const { rec, box, walk } = setup();
    const r = await rec.start(START);
    await walk(r.id, 30, 5000); // 150 s, a fix every 5 s
    expect(CHUNK_MS).toBe(120_000);
    expect(chunks(box.enqueued)).toEqual([[0, 23]]); // the fix at 120 s
  });

  it("sends what's left, then the finish, when the hike ends", async () => {
    const { db, rec, box, walk, stored, up } = setup();
    const r = await rec.start(START);
    await walk(r.id, 250);
    await rec.update(r.id, { name: "Mt Ainslie", note: "Windy" });
    await rec.finish();
    await up.pending(r.id);
    expect(kinds(box.enqueued)).toEqual(["create", "points", "points", "points", "PATCH"]);
    expect(chunks(box.enqueued).at(-1)).toEqual([240, 249]);
    const patch = box.enqueued.at(-1) as OutboxEntry;
    expect(patch.path).toBe(`/v1/activities/${r.id}`);
    const done = await stored(r.id);
    expect(patch.body).toEqual({ endedAt: done.endedAt, activity: "hiking", name: "Mt Ainslie", note: "Windy", pauses: [], autoPauses: [], gaps: [], waypoints: [] });
    expect(done.upload).toMatchObject({ sentSeq: 250, finishQueued: true, saved: true });
    expect(await db.points.where("recordingId").equals(r.id).count()).toBe(250); // points stay on the phone
    expect(sentSeqs(box)).toEqual(range(250));
  });

  it("keeps everything on the phone when signed out, and sends it all once after sign-in", async () => {
    const { db, rec, box, walk, who, up, stored } = setup(null);
    const r = await rec.start(START);
    await walk(r.id, 250);
    await rec.finish();
    await up.pending(r.id);
    expect(box.enqueued).toEqual([]);
    expect(await db.points.where("recordingId").equals(r.id).count()).toBe(250);

    who.id = "account-a";
    await up.resume(); // signed in
    await up.pending(r.id);
    expect(kinds(box.enqueued)).toEqual(["create", "points", "PATCH"]);
    expect(sentSeqs(box)).toEqual(range(250));
    expect(await stored(r.id)).toMatchObject({ owner: "account-a", upload: { saved: true } });
    await up.resume();
    expect(box.enqueued).toHaveLength(3); // nothing sent twice
  });

  it("sends a recording again from the phone after its outbox entries expired", async () => {
    const { rec, box, walk, up, stored } = setup();
    box.online = false;
    const r = await rec.start(START);
    await walk(r.id, 130);
    expect(kinds(box.enqueued)).toEqual(["create"]); // the points wait for the create to land
    box.expireAll();
    await up.pending(r.id);
    box.online = true;
    await box.flush();
    await up.pending(r.id);
    expect(kinds(box.sent)).toEqual(["create", "points"]);
    expect(sentSeqs(box)).toEqual(range(130));
    expect((await stored(r.id)).upload).toMatchObject({ created: true, sentSeq: 130 });
  });

  it("after a 401 mid-hike, nothing is lost and each point is sent once after signing in", async () => {
    const { rec, box, walk, who, up, stored } = setup();
    const r = await rec.start(START);
    await walk(r.id, 100);
    box.online = false; // the API answers 401: the outbox keeps the write and stops
    await walk(r.id, 30);
    expect(chunks(box.enqueued)).toEqual([[0, 119]]);
    expect((await stored(r.id)).upload.sentSeq).toBe(0); // queued isn't sent
    who.id = undefined; // the session is gone
    await walk(r.id, 270);
    await rec.finish();
    await up.pending(r.id);

    who.id = "account-a";
    box.online = true;
    await up.resume();
    await up.pending(r.id);
    expect(sentSeqs(box)).toEqual(range(400));
    expect(kinds(box.sent).at(-1)).toBe("PATCH");
    expect((await stored(r.id)).upload).toMatchObject({ sentSeq: 400, saved: true });
  });

  it("counts what's still to upload", async () => {
    const { rec, box, walk, up } = setup();
    box.online = false;
    const r = await rec.start(START);
    await walk(r.id, 130);
    expect(await up.pending(r.id)).toBe(1); // the create; the points go once it has landed
    box.online = true;
    await box.flush();
    expect(await up.pending(r.id)).toBe(0);
  });

  it("keeps a single points request waiting at a time, so 12 hours offline goes up in at most 72", async () => {
    const db = openRecorderDb({ dexie: { indexedDB: new IDBFactory(), IDBKeyRange }, name: `up${n++}` });
    const clock = { now: 0 };
    const box = fakeOutbox();
    box.online = false;
    const up = createUploader({ db, outbox: box, account: async () => "account-a", now: () => clock.now });
    const id = "0193b8c0-0000-7000-8000-000000000001";
    let r: Recording = {
      id, activity: "hiking", state: "recording", startedAt: 0, pauses: [], autoPauses: [], gaps: [], nextSeq: 0,
      batterySaver: false, autoPauseOn: false, offRouteOn: false, upload: { created: false, sentSeq: 0, finishQueued: false, saved: false },
    };
    await db.recordings.add(r);
    await up.started(r);
    const total = 12 * 60 * 60; // a fix a second
    // The points are read from an array, not fake-indexeddb: storing 43,200 there takes seconds, which timed this test
    // out on a busy machine. This test counts requests; the others read real stored points. The recording's nextSeq
    // moves on 60 points at a time, so the uploader sees the hike as it was walked.
    const points: (Point & { recordingId: string })[] = range(total).map((seq) => ({ recordingId: id, seq, t: (seq + 1) * 1000, lon: 149.1, lat: -35.3, ele: 600, accuracy: 5, speed: 1 }));
    const between = (from: [string, number], to: [string, number]) => ({ toArray: async () => points.slice(from[1], to[1]) });
    vi.spyOn(db.points, "where").mockReturnValue({ between } as unknown as ReturnType<typeof db.points.where>);
    for (let seq = 60; seq <= total; seq += 60) {
      clock.now = seq * 1000;
      r = { ...r, nextSeq: seq, lastFixAt: clock.now };
      await db.recordings.update(id, { nextSeq: r.nextSeq, lastFixAt: r.lastFixAt });
      await up.point(r);
    }
    await up.pending(id);
    expect(kinds(await box.entries())).toEqual(["create"]);

    box.online = true;
    await box.flush();
    await up.pending(id);
    expect(box.sent.filter(isPoints).length).toBeLessThanOrEqual(72);
    expect(sentSeqs(box)).toEqual(range(total));
  });

  it("never sends one account's recording under another account", async () => {
    const { rec, box, walk, who, up, stored } = setup("account-a");
    const r = await rec.start(START);
    await walk(r.id, 10);
    expect((await stored(r.id)).owner).toBe("account-a");
    who.id = "account-b"; // someone else signs in on this phone
    const before = box.enqueued.length;
    await walk(r.id, 300);
    await rec.finish();
    await up.resume();
    await up.pending(r.id);
    expect(box.enqueued).toHaveLength(before);
    expect((await stored(r.id)).owner).toBe("account-a");
  });

  it("drops a recording's waiting writes when another account signs in, and sends them again for the owner", async () => {
    const { rec, box, walk, who, up } = setup("account-a");
    box.online = false;
    const r = await rec.start(START);
    await walk(r.id, 130);
    expect(await up.pending(r.id)).toBe(1);
    who.id = "account-b";
    await up.resume();
    expect(await up.pending(r.id)).toBe(0); // nothing of A's is left to go out under B
    who.id = "account-a";
    box.online = true;
    await up.resume();
    await up.pending(r.id);
    expect(kinds(box.sent)).toEqual(["create", "points"]);
    expect(sentSeqs(box)).toEqual(range(130));
  });

  it("stops uploading a recording the server says was deleted", async () => {
    const { rec, box, walk, up, stored } = setup();
    const r = await rec.start(START);
    await walk(r.id, 10);
    box.refuse = { status: 410, error: "deleted" };
    await walk(r.id, 120);
    const before = box.enqueued.length;
    box.refuse = undefined;
    await walk(r.id, 300);
    await rec.finish();
    await up.resume();
    await up.pending(r.id);
    expect(box.enqueued).toHaveLength(before);
    expect((await stored(r.id)).upload.gone).toBe(true);
    expect(await up.pending(r.id)).toBe(0);
  });

  it("removes the phone's points and marks of a hike deleted in the account from another device", async () => {
    const { db, rec, box, walk, up, stored } = setup();
    const r = await rec.start(START);
    await walk(r.id, 10);
    expect(await rec.addWaypoint("Lookout")).toBeDefined();
    await rec.finish();
    await up.pending(r.id);
    const edited = await rec.update(r.id, { name: "Gone elsewhere" });
    box.refuse = { status: 410, error: "deleted" };
    await up.edited(edited);
    await up.pending(r.id);
    expect((await stored(r.id)).upload.gone).toBe(true);
    expect(await db.points.where("recordingId").equals(r.id).count()).toBe(0);
    expect(await db.waypoints.where("recordingId").equals(r.id).count()).toBe(0);
  });

  describe("a hike deleted in the account while this phone records it", () => {
    /** Recording, with some points sent, then a chunk that the account answers with "deleted". */
    const deletedMidHike = async () => {
      const s = setup();
      const r = await s.rec.start(START);
      await s.walk(r.id, CHUNK_POINTS);
      await s.rec.addWaypoint("Lookout");
      s.box.refuse = { status: 410, error: "deleted" };
      await s.walk(r.id, CHUNK_POINTS);
      expect((await s.stored(r.id)).upload.gone).toBe(true);
      // Recording carries on, and what's recorded is kept until Finish.
      await s.walk(r.id, 5);
      await s.rec.addWaypoint("Creek");
      expect((await s.stored(r.id)).state).toBe("recording");
      expect((await s.rec.points(r.id)).length).toBeGreaterThanOrEqual(5);
      return { ...s, id: r.id };
    };
    const left = async (s: Awaited<ReturnType<typeof deletedMidHike>>) => ({ points: await s.db.points.count(), marks: await s.db.waypoints.count(), row: await s.stored(s.id) });
    const nothing = { points: 0, marks: 0, row: expect.objectContaining({ state: "finished", gaps: [], pauses: [], nextSeq: 0, upload: expect.objectContaining({ gone: true }) }) };

    it("goes from the phone when it finishes, leaving only the tombstone", async () => {
      const s = await deletedMidHike();
      const writes = s.box.enqueued.length;
      await s.rec.update(s.id, { name: "Secret spot", note: "by the creek" });
      await s.rec.finish();
      await s.up.pending(s.id);
      const after = await left(s);
      expect(after).toEqual(nothing);
      expect(after.row).not.toHaveProperty("name");
      expect(after.row).not.toHaveProperty("note");
      expect(s.box.enqueued.length).toBe(writes);
    });

    it("tells the recorder at once, though no more points come while paused", async () => {
      const s = setup();
      const r = await s.rec.start(START);
      await s.walk(r.id, CHUNK_POINTS + 5);
      await s.rec.pause();
      const shown: (boolean | undefined)[] = [];
      s.rec.subscribe((snap) => shown.push(snap.recording?.upload.gone));
      s.box.refuse = { status: 410, error: "deleted" };
      await s.up.resume(); // back online: the points left over go up
      await s.up.pending(r.id);
      expect(shown.at(-1)).toBe(true);
      expect((await s.stored(r.id)).state).toBe("paused");
      expect(await s.db.points.count()).toBe(0);
      await s.rec.unpause(); // still working
      expect(await s.stored(r.id)).toMatchObject({ state: "recording", upload: { gone: true } });
    });

    it("goes at the next start when the page closed between Finish and then", async () => {
      const s = await deletedMidHike();
      // The recorder's own save, with no uploader there to hear of it.
      await s.db.recordings.update(s.id, { state: "finished", endedAt: s.clock.now });
      const later = createUploader({ db: s.db, outbox: s.box, account: async () => undefined });
      await later.resume();
      expect(await left(s)).toEqual(nothing);
    });

    it("goes in one step: if the tombstone can't be written, the points stay for the next try", async () => {
      const s = await deletedMidHike();
      await s.db.recordings.update(s.id, { state: "finished", endedAt: s.clock.now });
      const before = await s.db.points.count();
      const put = vi.spyOn(s.db.recordings, "put").mockRejectedValueOnce(new Error("disk"));
      await expect(s.up.resume()).rejects.toThrow("disk");
      put.mockRestore();
      expect(await s.db.points.count()).toBe(before);
      await s.up.resume();
      expect(await left(s)).toEqual(nothing);
    });
  });

  describe("the account's answer to a finish", () => {
    const G = { to: 2, fromAt: [149, -35] as [number, number], toAt: [149.01, -35] as [number, number] };
    const answer = (e: OutboxEntry, gaps: unknown) =>
      e.method === "PATCH" ? { id: e.path.split("/")[3], gaps, durationS: 1, movingS: 1, distanceM: 1, estimatedM: 1, gainM: null, lossM: null, climbSource: null } : null;
    const finished = async (answers: (e: OutboxEntry) => unknown, during?: (s: ReturnType<typeof setup>, id: string) => void) => {
      const s = setup();
      const r = await s.rec.start(START);
      await s.walk(r.id, 5);
      await s.rec.update(r.id, { gaps: [{ ...G, from: 1, repair: "trail", addedM: 80 }, { ...G, from: 5, repair: "straight", addedM: 60 }] });
      s.box.answer = (e) => {
        if (e.method === "PATCH") during?.(s, r.id);
        return answers(e);
      };
      await s.rec.finish();
      await s.up.pending(r.id);
      return { ...s, id: r.id };
    };

    it("gives the phone's gaps the lengths the account worked out", async () => {
      const s = await finished((e) => answer(e, [{ ...G, from: 1, repair: "trail" }, { ...G, from: 5, repair: "straight", addedM: 61 }]));
      const r = await s.stored(s.id);
      expect(r.upload.saved).toBe(true);
      expect(r.gaps).toEqual([{ ...G, from: 1, repair: "trail" }, { ...G, from: 5, repair: "straight", addedM: 61 }]);
    });

    it("never writes over a newer choice", async () => {
      let once = true;
      const s = await finished((e) => answer(e, [{ ...G, from: 1, repair: "trail", addedM: 99 }, { ...G, from: 5, repair: "straight", addedM: 61 }]), (t, id) => {
        if (!once) return;
        once = false;
        void t.rec.repairGap(id, 1, { repair: "none" }).then((r) => t.up.edited(r));
      });
      await s.rec.points(s.id);
      await s.up.pending(s.id);
      const r = await s.stored(s.id);
      expect(r.gaps[0]).toEqual({ ...G, from: 1, repair: "none" });
      expect(s.box.sent.at(-1)?.body).toMatchObject({ gaps: [{ repair: "none" }, { repair: "straight" }] });
      expect(r.upload.saved).toBe(true);
    });

    it("is ignored in any other shape: the hike is saved and keeps the phone's lengths", async () => {
      const s = await finished((e) => answer(e, [{ from: 1 }]));
      const r = await s.stored(s.id);
      expect(r.upload.saved).toBe(true);
      expect(r.gaps.map((g) => g.addedM)).toEqual([80, 60]);
    });
  });

  it("takes a saved hike missing from the account's complete list as deleted elsewhere", async () => {
    const { db, rec, walk, up, stored } = setup();
    const r = await rec.start(START);
    await walk(r.id, 10);
    await rec.finish();
    await up.pending(r.id);
    await up.missing(r.id, "account-a");
    expect((await stored(r.id)).upload.gone).toBe(true);
    expect(await db.points.where("recordingId").equals(r.id).count()).toBe(0);
  });

  it("stops for good when the API refuses a write as invalid, instead of sending it again forever", async () => {
    const { rec, box, walk, up, stored } = setup();
    const r = await rec.start(START);
    await walk(r.id, 5);
    box.refuse = { status: 400, error: "invalid_request" };
    await rec.finish();
    await up.pending(r.id);
    const before = box.enqueued.length;
    box.refuse = undefined;
    await up.resume();
    await up.replay(await stored(r.id));
    await up.pending(r.id);
    expect(box.enqueued).toHaveLength(before);
    expect((await stored(r.id)).upload).toMatchObject({ refused: true, saved: false });
    expect(await up.pending(r.id)).toBe(0);
  });

  it("keeps a hike whose create got a 404 (an API without the route, mid-deploy), and sends it again later", async () => {
    const { db, rec, box, walk, up, stored } = setup();
    box.refusals = [{ status: 404, error: "not_found" }];
    const r = await rec.start(START);
    await walk(r.id, 130);
    expect((await stored(r.id)).upload.gone).toBeUndefined();
    expect(await db.points.where("recordingId").equals(r.id).count()).toBe(130);
    expect(box.enqueued.filter(isPoints)).toEqual([]); // nothing more is tried on every fix meanwhile
    await up.resume();
    await up.pending(r.id);
    expect(kinds(box.sent)).toEqual(["create", "points"]);
    expect(sentSeqs(box)).toEqual(range(130));
  });

  it("stops, keeping the hike on the phone, when its id is already another account's", async () => {
    const { db, rec, box, walk, up, stored } = setup();
    box.refusals = [{ status: 409, error: "taken" }];
    const r = await rec.start(START);
    await walk(r.id, 130);
    await up.resume();
    await up.pending(r.id);
    expect((await stored(r.id)).upload).toMatchObject({ refused: true });
    expect((await stored(r.id)).upload.gone).toBeUndefined();
    expect(await db.points.where("recordingId").equals(r.id).count()).toBe(130);
    expect(kinds(box.enqueued)).toEqual(["create"]);
  });

  it("takes a 404 after the create was confirmed as the wrong account, not a deleted hike", async () => {
    const { rec, box, walk, up, stored } = setup();
    const r = await rec.start(START);
    await walk(r.id, 10); // the create is confirmed for A
    box.online = false;
    await walk(r.id, 120);
    box.refusals = [{ status: 404, error: "not_found" }]; // B's cookie was in the browser when the chunk went
    box.online = true;
    await box.flush();
    await up.pending(r.id);
    expect((await stored(r.id)).upload.gone).toBeUndefined();
    expect((await box.entries()).filter((e) => e.state === "failed")).toEqual([]);
    await up.resume(); // A is signed in
    await up.pending(r.id);
    expect(kinds(box.sent)).toEqual(["create", "points"]);
    expect(sentSeqs(box)).toEqual(range(130));
  });

  it("sends no points or finish before the create has landed, so a create that gave up leaves no 404 kept for their keys", async () => {
    const { rec, box, walk, up, stored } = setup();
    box.online = false;
    const r = await rec.start(START);
    await walk(r.id, 130);
    await rec.finish();
    await up.pending(r.id);
    box.refusals = [{ status: 500, error: "server_error" }]; // the create gives up after its retries
    box.online = true;
    await box.flush();
    await up.pending(r.id);
    expect(box.enqueued.filter((e) => !(e.method === "POST" && e.path === "/v1/activities"))).toEqual([]);
    await up.resume();
    await up.pending(r.id);
    expect(kinds(box.sent)).toEqual(["create", "points", "PATCH"]);
    expect(sentSeqs(box)).toEqual(range(130));
    expect((await stored(r.id)).upload.saved).toBe(true);
  });

  it("sends points again under a new key after a 404 the API kept for the old one, once the create has landed", async () => {
    const { rec, box, walk, up, stored } = setup();
    box.online = false;
    const r = await rec.start(START);
    await walk(r.id, 130);
    await rec.finish();
    await up.pending(r.id);
    box.keptForFirstPoints = true; // the API already has a 404 for the key of points 0-130
    box.online = true;
    await box.flush();
    await up.pending(r.id);
    expect((await stored(r.id)).upload.sentSeq).toBe(0);
    await up.resume(); // the same points go again, under a key the 404 isn't kept for
    await up.pending(r.id);
    expect(sentSeqs(box)).toEqual(range(130));
    expect(new Set(box.enqueued.filter(isPoints).map((e) => e.key)).size).toBe(2);
    expect((await stored(r.id)).upload.saved).toBe(true);
  });

  it("after a restart, takes a 404 the outbox kept for points as the failure it was, and sends them under a new key", async () => {
    const { db, rec, box, walk, who, stored } = setup();
    box.online = false;
    const r = await rec.start(START);
    await walk(r.id, 130);
    await rec.finish();
    box.keptForFirstPoints = true; // the API already has a 404 for the key of points 0-130
    box.closeBeforeFirstPoints = true; // and the page closes before the uploader hears that answer
    box.online = true;
    await box.flush();
    await vi.waitFor(async () => expect((await box.entries()).some((e) => isPoints(e) && e.state === "failed")).toBe(true));
    // The app opens again: a new uploader finds the failed request in the outbox.
    const up = createUploader({ db, outbox: box, account: async () => who.id, save: (id, patch) => rec.update(id, patch) });
    await up.resume(); // one start: the points go under a new key at once, not the kept 404's again
    await up.pending(r.id);
    expect(sentSeqs(box)).toEqual(range(130));
    expect(box.enqueued.filter(isPoints).map((e) => e.key)).toHaveLength(2);
    expect((await stored(r.id)).upload.saved).toBe(true);
  });

  it("queues every write for the hike's owner, so the outbox never sends it under anyone else", async () => {
    const { rec, box, walk, up } = setup();
    const r = await rec.start(START);
    await walk(r.id, 130);
    await rec.finish();
    await up.pending(r.id);
    await up.removed(r.id);
    await up.pending(r.id);
    expect(kinds(box.enqueued)).toEqual(["create", "points", "points", "PATCH", "DELETE"]);
    expect(box.enqueued.map((e) => e.owner)).toEqual(Array(5).fill("account-a"));
  });

  it("gives a hike started offline to the account last seen in that session, not whoever signs in next", async () => {
    const db = openRecorderDb({ dexie: { indexedDB: new IDBFactory(), IDBKeyRange }, name: `up${n++}` });
    const box = fakeOutbox();
    const who: { id: string | undefined; last: string | undefined } = { id: undefined, last: "account-a" }; // offline, A still signed in
    const up = createUploader({ db, outbox: box, account: async () => who.id, lastAccount: () => who.last });
    const r: Recording = {
      id: "0193b8c0-0000-7000-8000-0000000000aa", activity: "hiking", state: "finished", startedAt: 0, endedAt: 1000, pauses: [], autoPauses: [], gaps: [], nextSeq: 0,
      batterySaver: false, autoPauseOn: false, offRouteOn: false, upload: { created: false, sentSeq: 0, finishQueued: false, saved: false },
    };
    await db.recordings.add(r);
    await up.started(r);
    expect((await db.recordings.get(r.id))?.owner).toBe("account-a");
    who.id = "account-b"; // B signs in (the session changed, so A is no longer "last seen")
    who.last = undefined;
    await up.resume();
    await up.pending(r.id);
    expect(box.enqueued).toEqual([]);
    expect((await db.recordings.get(r.id))?.owner).toBe("account-a");
  });

  describe("a hike whose owner can't be told as it starts", () => {
    const hike = (): Recording => ({
      id: "0193b8c0-0000-7000-8000-0000000000ab", activity: "hiking", state: "finished", startedAt: 0, endedAt: 1000, pauses: [], autoPauses: [], gaps: [], nextSeq: 0,
      batterySaver: false, autoPauseOn: false, offRouteOn: false, upload: { created: false, sentSeq: 0, finishQueued: false, saved: false },
    });
    const make = (session: { signedIn: boolean; epoch: string; shared?: boolean }) => {
      const db = openRecorderDb({ dexie: { indexedDB: new IDBFactory(), IDBKeyRange }, name: `up${n++}` });
      const box = fakeOutbox();
      const who: { id: string | undefined } = { id: undefined }; // offline: the API can't be asked
      const up = createUploader({ db, outbox: box, account: async () => who.id, session: () => ({ shared: true, ...session }) });
      return { db, box, who, up, session };
    };

    it("started signed in (account not known yet): kept on the phone, and never given to whoever signs in next", async () => {
      const { db, box, who, up, session } = make({ signedIn: true, epoch: "session-a" });
      const r = hike();
      await db.recordings.add(r);
      await up.started(r);
      const pending = await db.recordings.get(r.id);
      expect([pending?.owner, pending?.ownerPending]).toEqual([undefined, "session-a"]);
      session.epoch = "session-b"; // B signs in
      who.id = "account-b";
      await up.resume();
      await up.pending(r.id);
      expect(box.enqueued).toEqual([]);
      expect((await db.recordings.get(r.id))?.owner).toBeUndefined();
    });

    it("started signed in: the account confirmed for that same session gets it", async () => {
      const { db, box, who, up } = make({ signedIn: true, epoch: "session-a" });
      const r = hike();
      await db.recordings.add(r);
      await up.started(r);
      who.id = "account-a"; // back online, same session
      await up.resume();
      await up.pending(r.id);
      const claimed = await db.recordings.get(r.id);
      expect([claimed?.owner, claimed?.ownerPending]).toEqual(["account-a", undefined]);
      expect(box.enqueued[0]?.body).toMatchObject({ owner: "account-a" });
    });

    it("with storage blocked, it waits even for the same session, since another tab's sign-in can't be seen", async () => {
      const { db, box, who, up } = make({ signedIn: true, epoch: "session-a", shared: false });
      const r = hike();
      await db.recordings.add(r);
      await up.started(r);
      who.id = "account-b";
      await up.resume();
      await up.pending(r.id);
      expect(box.enqueued).toEqual([]);
    });

    it("records the session as the hike is created, so a lookup answered after a switch to B never gives it to B", async () => {
      const db = openRecorderDb({ dexie: { indexedDB: new IDBFactory(), IDBKeyRange }, name: `up${n++}` });
      const source: LocationSource = { current: async () => [149.1, -35.3], watch: () => () => {} };
      const session = { signedIn: true, epoch: "session-a", shared: true };
      const rec = createRecorder({ db, source, now: () => 0, lock: (_, fn) => fn().then(() => true), flag: () => true, session: () => session });
      const box = fakeOutbox();
      let answer: (id: string | undefined) => void = () => {};
      const lookup = new Promise<string | undefined>((resolve) => {
        answer = resolve;
      });
      const up = createUploader({ db, outbox: box, account: () => lookup, session: () => session, save: (id, patch) => rec.update(id, patch) });
      rec.on((e) => void up[e.type](e.recording));
      const r = await rec.start(START); // A's lookup is still on its way
      expect((await db.recordings.get(r.id))?.ownerPending).toBe("session-a");
      session.epoch = "session-b"; // B signs in before it answers, and the lookup answers for B
      answer("account-b");
      await up.pending(r.id);
      expect((await db.recordings.get(r.id))?.owner).toBeUndefined();
      expect(box.enqueued).toEqual([]);
    });

    it("started signed out: the first account to sign in gets it", async () => {
      const { db, box, who, up, session } = make({ signedIn: false, epoch: "out" });
      const r = hike();
      await db.recordings.add(r);
      await up.started(r);
      expect((await db.recordings.get(r.id))?.ownerPending).toBeUndefined();
      session.signedIn = true;
      session.epoch = "session-b";
      who.id = "account-b";
      await up.resume();
      await up.pending(r.id);
      expect((await db.recordings.get(r.id))?.owner).toBe("account-b");
      expect(box.enqueued[0]?.body).toMatchObject({ owner: "account-b" });
    });
  });

  it("keeps a recording whose create reached another account's session, and sends it again for its owner", async () => {
    const { rec, box, walk, up, stored } = setup();
    box.online = false;
    const r = await rec.start(START);
    await walk(r.id, 130);
    expect(box.enqueued[0]?.body).toMatchObject({ owner: "account-a" });
    box.refusals = [{ status: 409, error: "wrong_account" }]; // B's cookie was in the browser when the outbox sent it
    box.online = true;
    await box.flush();
    await up.pending(r.id);
    expect((await stored(r.id)).upload).toMatchObject({ created: false, sentSeq: 0 });
    expect((await stored(r.id)).upload.gone).toBeUndefined();
    expect((await box.entries()).filter((e) => e.error === "wrong_account")).toEqual([]);
    await up.resume(); // A is signed in again
    await up.pending(r.id);
    expect(kinds(box.sent)).toEqual(["create", "points"]);
    expect(sentSeqs(box)).toEqual(range(130));
  });

  it("drops a recording's waiting writes when the session ends, and sends from the phone after sign-in", async () => {
    const { rec, box, walk, up, who } = setup();
    box.online = false;
    const r = await rec.start(START);
    await walk(r.id, 130);
    expect(await up.pending(r.id)).toBe(1);
    who.id = undefined;
    box.signInNeeded();
    expect(await up.pending(r.id)).toBe(0);
    await walk(r.id, 70);
    who.id = "account-a";
    box.online = true;
    await up.resume();
    await up.pending(r.id);
    expect(kinds(box.sent)).toEqual(["create", "points"]);
    expect(sentSeqs(box)).toEqual(range(200));
  });

  it("doesn't ask for the create again when only a chunk expired", async () => {
    const { rec, box, walk, up, stored } = setup();
    const r = await rec.start(START);
    await walk(r.id, 10);
    box.online = false;
    await walk(r.id, 120);
    box.expireAll();
    await up.pending(r.id);
    box.online = true;
    await box.flush();
    await up.pending(r.id);
    expect(kinds(box.sent)).toEqual(["create", "points"]);
    expect((await stored(r.id)).upload).toMatchObject({ created: true, sentSeq: 130 });
  });

  it("sends a name or note changed after the finish", async () => {
    const { rec, box, walk, up, stored } = setup();
    const r = await rec.start(START);
    await walk(r.id, 5);
    await rec.finish();
    await up.pending(r.id);
    const edited = await rec.update(r.id, { name: "Booroomba Rocks" });
    await up.edited(edited);
    await up.pending(r.id);
    expect(kinds(box.sent)).toEqual(["create", "points", "PATCH", "PATCH"]);
    expect(box.sent.at(-1)?.body).toMatchObject({ name: "Booroomba Rocks" });
    expect(box.sent.at(-1)?.key).not.toBe(box.sent.at(-2)?.key);
    expect((await stored(r.id)).upload.saved).toBe(true);
  });

  it("counts the pieces still to go up: the create, the points in requests of up to 600, and the finish", async () => {
    const { rec, box, walk, up, stored } = setup();
    box.online = false;
    const r = await rec.start(START);
    await walk(r.id, 700);
    await rec.finish();
    await up.pending(r.id);
    expect(piecesLeft(await stored(r.id))).toBe(4); // create, 600 + 100 points, finish
    box.online = true;
    await box.flush();
    await up.pending(r.id);
    expect(piecesLeft(await stored(r.id))).toBe(0);
  });

  it("deleting a hike stops its uploads, removes its points, and keeps a tombstone until the account's delete is sent", async () => {
    const { db, rec, box, walk, up, stored } = setup();
    const r = await rec.start(START);
    await walk(r.id, 30);
    box.online = false;
    await walk(r.id, 30);
    await rec.finish();
    await up.pending(r.id);
    await up.removed(r.id);
    expect((await stored(r.id)).upload).toMatchObject({ gone: true, deleted: true });
    expect(await db.points.where("recordingId").equals(r.id).count()).toBe(0);
    const left = await box.entries();
    expect(kinds(left)).toEqual(["DELETE"]); // the waiting chunk and finish are gone
    expect(left[0]?.path).toBe(`/v1/activities/${r.id}`);
    await up.resume();
    expect(kinds(await box.entries())).toEqual(["DELETE"]); // nothing else is queued again
    box.online = true;
    await box.flush();
    await up.pending(r.id);
    expect(kinds(box.sent).at(-1)).toBe("DELETE");
    expect(await db.recordings.get(r.id)).toBeUndefined(); // the tombstone goes once the delete is sent
  });

  it("a hike deleted offline is deleted only under its owner's session, never another account's", async () => {
    const { db, rec, box, walk, who, up } = setup();
    const r = await rec.start(START);
    await walk(r.id, 10);
    await rec.finish();
    await up.pending(r.id);
    box.online = false;
    await up.removed(r.id); // A deletes it offline
    box.signInNeeded(); // A signs out: the waiting DELETE goes with the session
    await up.pending(r.id);
    expect(kinds(await box.entries())).toEqual([]);

    who.id = "account-b"; // B signs in on this phone
    box.online = true;
    await up.resume();
    await up.pending(r.id);
    expect(box.sent.filter((e) => e.method === "DELETE")).toEqual([]);
    expect((await db.recordings.get(r.id))?.upload.deleted).toBe(true);

    who.id = "account-a"; // A signs in again
    await up.resume();
    await up.pending(r.id);
    expect(box.sent.filter((e) => e.method === "DELETE").map((e) => e.path)).toEqual([`/v1/activities/${r.id}`]);
    expect(await db.recordings.get(r.id)).toBeUndefined();
  });

  it("a delete answered 404 under another session is sent again for the owner", async () => {
    const { db, rec, box, walk, who, up } = setup();
    const r = await rec.start(START);
    await walk(r.id, 10);
    await rec.finish();
    await up.pending(r.id);
    box.online = false;
    await up.removed(r.id);
    who.id = "account-b"; // the session switched before the outbox got to it
    box.online = true;
    box.refusals.push({ status: 404, error: "not_found" });
    await box.flush();
    await up.pending(r.id);
    expect((await db.recordings.get(r.id))?.upload.deleted).toBe(true);
    who.id = "account-a";
    await up.resume();
    await up.pending(r.id);
    expect(box.sent.map((e) => e.method).at(-1)).toBe("DELETE");
    expect(await db.recordings.get(r.id)).toBeUndefined();
  });

  it("keeps the tombstone when the delete gets a 404 though the phone still thinks its owner is signed in", async () => {
    const { db, rec, box, walk, up } = setup();
    const r = await rec.start(START);
    await walk(r.id, 10);
    await rec.finish();
    await up.pending(r.id);
    box.online = false;
    await up.removed(r.id);
    // Another tab signed in as B and the phone's account answer is stale (A): the DELETE goes with B's cookie.
    box.online = true;
    box.refusals.push({ status: 404, error: "not_found" });
    await box.flush();
    await up.pending(r.id);
    expect((await db.recordings.get(r.id))?.upload.deleted).toBe(true); // A's hike is still in A's account
    await up.resume(); // under A's session the DELETE goes again, and only its success retires the tombstone
    await up.pending(r.id);
    expect(await db.recordings.get(r.id)).toBeUndefined();
  });

  it("deleting a hike that never reached an account removes it and queues nothing", async () => {
    const { db, rec, box, walk, up } = setup(null);
    const r = await rec.start(START);
    await walk(r.id, 10);
    await rec.finish();
    await up.removed(r.id);
    expect(box.enqueued).toEqual([]);
    expect(await db.recordings.get(r.id)).toBeUndefined();
  });

  it.each(["here", "elsewhere"])("keeps nothing of a hike deleted %s about where they went or what they wrote", async (where) => {
    const { db, rec, walk, up, stored } = setup();
    const at: [number, number] = [149.1234, -35.4321];
    const trail = { slug: "secret-spot", name: "Secret spot", lines: [[at, [149.2, -35.4] as [number, number]]], lengthM: 900, routeType: "one-way" as const, start: at };
    const r = await rec.start({ ...START, trail });
    await walk(r.id, 10);
    await rec.finish();
    await up.pending(r.id);
    await rec.update(r.id, { name: "My name", note: "My note", gaps: [{ from: 1, to: 2, fromAt: at, toAt: at }] });
    await db.recordings.update(r.id, { armFrom: at, lastOn: at, following: { p: at, atM: 0, netM: 0, peakM: 0, reversed: false, clear: false, finished: false } as unknown as NonNullable<typeof r.following> });
    // Hold the DELETE back, so the row is still there to look at.
    const step = vi.spyOn(db.recordings, "delete").mockResolvedValue(undefined);
    if (where === "here") await up.removed(r.id);
    else await up.missing(r.id, "account-a");
    const row = await stored(r.id);
    step.mockRestore();
    expect(row).toMatchObject({ owner: "account-a", upload: { gone: true } });
    expect(row.upload.deleted).toBe(where === "here" ? true : undefined);
    expect(JSON.stringify({ ...row, id: "" })).not.toMatch(/ecret|My n|149|35\.4/); // its random id can have 149 in it
  });

  it("writes the tombstone with the points' removal: if it can't be written, the hike is left whole", async () => {
    const { db, rec, walk, up, stored } = setup();
    const r = await rec.start(START);
    await walk(r.id, 10);
    await rec.finish();
    await up.pending(r.id);
    const put = vi.spyOn(db.recordings, "put").mockRejectedValueOnce(new Error("page closed"));
    await expect(up.removed(r.id)).rejects.toThrow();
    put.mockRestore();
    expect(await db.points.where("recordingId").equals(r.id).count()).toBe(10);
    expect((await stored(r.id)).upload.deleted).toBeUndefined();
  });

  it("keeps a hike missing from a list that's no longer about the session signed in now", async () => {
    const { db, rec, walk, up, stored } = setup();
    const r = await rec.start(START);
    await walk(r.id, 10);
    await rec.finish();
    await up.pending(r.id);
    await up.missing(r.id, "account-a", () => false); // another tab signed in as someone else meanwhile
    expect((await stored(r.id)).upload.gone).toBeUndefined();
    expect(await db.points.where("recordingId").equals(r.id).count()).toBe(10);
  });

  it("keeps a hike missing from another account's list, checked again as it's removed", async () => {
    const { db, rec, walk, up, stored } = setup();
    const r = await rec.start(START);
    await walk(r.id, 10);
    await rec.finish();
    await up.pending(r.id);
    await up.missing(r.id, "account-b"); // B's list, though the phone still thought A was signed in
    expect((await stored(r.id)).upload.gone).toBeUndefined();
    expect(await db.points.where("recordingId").equals(r.id).count()).toBe(10);
    // The session changes while the removal waits its turn: the check inside the transaction keeps the hike.
    let ok = true;
    const waiting = up.missing(r.id, "account-a", () => ok);
    ok = false;
    await waiting;
    expect(await db.points.where("recordingId").equals(r.id).count()).toBe(10);
  });

  it("a GPS fix keeps the upload fields another tab's uploader wrote", async () => {
    const { db, rec, walk, stored } = setup(null); // nothing uploads here
    const r = await rec.start(START);
    await walk(r.id, 5);
    // Another tab (with the logbook open) claims it for its account and records what was sent.
    await db.recordings.update(r.id, { owner: "account-a", upload: { created: true, sentSeq: 5, finishQueued: false, saved: false } });
    await walk(r.id, 1);
    expect(await stored(r.id)).toMatchObject({ owner: "account-a", nextSeq: 6, upload: { created: true, sentSeq: 5 } });
  });

  it("deletes a hike that's only in the account", async () => {
    const { db, box, up } = setup();
    const id = "0190a1b2-0000-7000-8000-000000000001";
    await up.removed(id, { activity: "walking", startedAt: 5 });
    await up.pending(id);
    expect(box.sent.map((e) => `${e.method} ${e.path}`)).toEqual([`DELETE /v1/activities/${id}`]);
    expect(await db.recordings.get(id)).toBeUndefined();
  });
});
