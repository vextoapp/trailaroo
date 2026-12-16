import type { Fix } from "@trailaroo/core/recording";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { describe, expect, it, vi } from "vitest";
import type { LocationSource } from "../location";
import { openRecorderDb, type RecorderDb } from "./db";
import { createRecorder, type LiveSnapshot, type RecorderEvent } from "./recorder";

/** A GPS source the test drives: `emit(fix)` hands a fix to the current watcher. */
function fakeSource() {
  let onFix: ((f: Fix) => void) | undefined;
  const s = {
    watches: 0,
    stops: 0,
    emit: (f: Fix) => onFix?.(f),
    source: {
      current: async () => [149.1, -35.3] as [number, number],
      watch(cb) {
        s.watches++;
        onFix = cb;
        return () => {
          s.stops++;
          onFix = undefined;
        };
      },
    } satisfies LocationSource,
  };
  return s;
}

/** Fix `i`, `i` seconds in, about 0.9 m east of the one before (a slow walk). */
const fix = (t: number, i = t / 1000, o: Partial<Fix> = {}): Fix => ({ t, lon: 149.1 + i * 1e-5, lat: -35.3, ele: 600, accuracy: 5, speed: 1, heading: null, ...o });

const granted = (_: string, fn: () => Promise<void>) => fn().then(() => true);
const START = { activity: "hiking", batterySaver: false, autoPauseOn: false, offRouteOn: true } as const;

let n = 0;
function setup(db: RecorderDb = openRecorderDb({ dexie: { indexedDB: new IDBFactory(), IDBKeyRange }, name: `rec${n++}` }), o: { lock?: typeof granted } = {}) {
  const clock = { now: 0 };
  const gps = fakeSource();
  const r = createRecorder({ db, source: gps.source, now: () => clock.now, lock: o.lock ?? granted });
  const snaps: LiveSnapshot[] = [];
  r.subscribe((s) => snaps.push(s));
  const last = () => snaps.at(-1) as LiveSnapshot;
  return { db, clock, gps, r, last };
}

describe("recorder", () => {
  it("writes each kept fix with the next sequence number, before telling anyone", async () => {
    const { db, clock, gps, r } = setup();
    const rec = await r.start(START);
    const log: string[] = [];
    const add = db.points.add.bind(db.points);
    vi.spyOn(db.points, "add").mockImplementation((p) =>
      add(p).then((k) => {
        log.push(`stored ${p.seq}`);
        return k;
      }),
    );
    r.on((e: RecorderEvent) => e.type === "point" && log.push(`told ${e.point.seq}`));
    for (let t = 1000; t <= 3000; t += 1000) {
      clock.now = t;
      gps.emit(fix(t));
    }
    const pts = await r.points(rec.id);
    expect(pts.map((p) => p.seq)).toEqual([0, 1, 2]);
    expect(log).toEqual(["stored 0", "told 0", "stored 1", "told 1", "stored 2", "told 2"]);
    expect((await db.recordings.get(rec.id))?.nextSeq).toBe(3);
  });

  it("resumes an unfinished recording after a reload, keeps every point and adds a gap for the time away", async () => {
    const a = setup();
    const rec = await a.r.start(START);
    for (let i = 1; i <= 50; i++) {
      a.clock.now = i * 1000;
      a.gps.emit(fix(i * 1000));
    }
    expect(await a.r.points(rec.id)).toHaveLength(50);
    // The tab dies: no finish. A new page opens on the same database 120 s later.
    const b = setup(a.db);
    b.clock.now = 50_000 + 120_000;
    const resumed = await b.r.resume();
    expect(resumed?.id).toBe(rec.id);
    expect(resumed?.state).toBe("recording");
    expect(await b.r.points(rec.id)).toHaveLength(50);
    expect(resumed?.gaps[0]).toMatchObject({ from: 50_000, to: 170_000 });
    expect(b.gps.watches).toBe(1);
    b.clock.now = 171_000;
    b.gps.emit(fix(171_000, 51));
    const pts = await b.r.points(rec.id);
    expect(pts.at(-1)?.seq).toBe(50);
    // The gap ends where GPS came back, and is not added twice.
    expect(b.last().recording?.gaps).toHaveLength(1);
    expect(b.last().recording?.gaps[0]?.toAt).toEqual([pts.at(-1)?.lon, pts.at(-1)?.lat]);
  });

  it("adds a gap when a fix comes more than 60 s after the last, and when the page was hidden", async () => {
    const { clock, gps, r, last } = setup();
    const rec = await r.start(START);
    clock.now = 1000;
    gps.emit(fix(1000, 1));
    clock.now = 62_000;
    gps.emit(fix(62_000, 2));
    await r.points(rec.id);
    expect(last().recording?.gaps).toMatchObject([{ from: 1000, to: 62_000 }]);
    // 30 s with no fix isn't a gap...
    clock.now = 92_000;
    gps.emit(fix(92_000, 3));
    await r.points(rec.id);
    expect(last().recording?.gaps).toHaveLength(1);
    // ...but any time hidden is.
    clock.now = 93_000;
    r.pageHidden();
    clock.now = 100_000;
    r.pageVisible();
    clock.now = 101_000;
    gps.emit(fix(101_000, 4));
    await r.points(rec.id);
    expect(last().recording?.gaps).toHaveLength(2);
    expect(last().recording?.gaps[1]).toMatchObject({ from: 92_000, to: 101_000 });
    expect(last().recording?.hiddenSince).toBeUndefined();
  });

  it("records manual pauses, and auto-pauses only when auto-pause is on", async () => {
    // Manual pause: no points while paused, and the pause itself is not a gap.
    const m = setup();
    const rec = await m.r.start(START);
    m.clock.now = 1000;
    m.gps.emit(fix(1000, 1));
    m.clock.now = 2000;
    await m.r.pause();
    expect(m.last().recording?.state).toBe("paused");
    m.clock.now = 50_000;
    m.gps.emit(fix(50_000, 2));
    m.clock.now = 200_000;
    await m.r.unpause();
    m.clock.now = 201_000;
    m.gps.emit(fix(201_000, 3));
    expect(await m.r.points(rec.id)).toHaveLength(2);
    expect(m.last().recording).toMatchObject({ state: "recording", pauses: [{ from: 2000, to: 200_000 }], gaps: [] });

    // Standing still for 40 s with auto-pause on: auto-paused, then moving again ends it.
    for (const autoPauseOn of [true, false]) {
      const s = setup();
      const id = (await s.r.start({ ...START, autoPauseOn })).id;
      for (let t = 1000; t <= 41_000; t += 1000) {
        s.clock.now = t;
        s.gps.emit(fix(t, 1, { speed: 0 }));
      }
      await s.r.points(id);
      expect(s.last().autoPaused).toBe(autoPauseOn);
      s.clock.now = 42_000;
      s.gps.emit(fix(42_000, 2, { speed: 1.5 }));
      await s.r.points(id);
      expect(s.last().autoPaused).toBe(false);
      expect(s.last().recording?.autoPauses).toEqual(autoPauseOn ? [{ from: 1000, to: 42_000 }] : []);
    }
  });

  it("starts only one recording at a time", async () => {
    const { db, r } = setup();
    const [a, b] = await Promise.all([r.start(START), r.start({ ...START, activity: "running" })]);
    expect(b.id).toBe(a.id);
    expect(await r.start(START)).toMatchObject({ id: a.id, activity: "hiking" });
    expect(await db.recordings.count()).toBe(1);
  });

  it("lets only one tab record", async () => {
    const a = setup();
    const rec = await a.r.start(START);
    const b = setup(a.db, { lock: async () => false });
    expect((await b.r.resume())?.id).toBe(rec.id);
    expect(b.last().elsewhere).toBe(true);
    expect((await b.r.start(START)).id).toBe(rec.id);
    expect(b.gps.watches).toBe(0);
    expect(await a.db.recordings.count()).toBe(1);
  });

  it("stops and says so when phone storage is full", async () => {
    const { db, clock, gps, r, last } = setup();
    const rec = await r.start(START);
    vi.spyOn(db.points, "add").mockRejectedValue(new DOMException("The quota has been exceeded.", "QuotaExceededError"));
    clock.now = 1000;
    gps.emit(fix(1000));
    await r.points(rec.id);
    expect(last().storageFull).toBe(true);
    expect(gps.stops).toBe(1);
    expect((await db.recordings.get(rec.id))?.nextSeq).toBe(0);
  });

  it("finishes: stops the watch, sets endedAt and state finished, closes an open pause", async () => {
    const { db, clock, gps, r, last } = setup();
    const rec = await r.start(START);
    clock.now = 1000;
    gps.emit(fix(1000));
    clock.now = 5000;
    await r.pause();
    clock.now = 9000;
    const done = await r.finish();
    expect(done).toMatchObject({ id: rec.id, state: "finished", endedAt: 9000, pauses: [{ from: 5000, to: 9000 }] });
    expect(gps.stops).toBe(1);
    expect(await db.recordings.get(rec.id)).toMatchObject({ state: "finished", endedAt: 9000 });
    expect(last().recording?.state).toBe("finished");
    expect(await r.resume()).toBeUndefined();
  });
});
