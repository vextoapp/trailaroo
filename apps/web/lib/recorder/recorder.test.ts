import { type Fix, trackStats } from "@trailaroo/core/recording";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { describe, expect, it, vi } from "vitest";
import { LocationError, type LocationSource } from "../location";
import { openRecorderDb, type RecorderDb } from "./db";
import { createRecorder, type LiveSnapshot, type RecorderEvent } from "./recorder";

// The real trackStats, counted, so a test can see when the recorder recomputes them.
vi.mock("@trailaroo/core/recording", async (actual) => {
  const m = await actual<typeof import("@trailaroo/core/recording")>();
  return { ...m, trackStats: vi.fn(m.trackStats) };
});

/** A GPS source the test drives: `emit(fix)` hands a fix to the current watcher. */
function fakeSource() {
  let onFix: ((f: Fix) => void) | undefined;
  let onError: ((e: LocationError) => void) | undefined;
  const s = {
    watches: 0,
    stops: 0,
    emit: (f: Fix) => onFix?.(f),
    fail: (e: LocationError) => onError?.(e),
    source: {
      current: async () => [149.1, -35.3] as [number, number],
      watch(cb, err) {
        s.watches++;
        onFix = cb;
        onError = err;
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

  it("lets go of a recording another tab finished, when asked to check again", async () => {
    const a = setup();
    const rec = await a.r.start(START);
    const b = setup(a.db, { lock: async () => false });
    await b.r.resume();
    expect(b.last().elsewhere).toBe(true);
    await a.r.finish();
    expect(await b.r.resume()).toBeUndefined();
    expect(b.last()).toMatchObject({ elsewhere: false, recording: undefined });
    expect((await a.db.recordings.get(rec.id))?.state).toBe("finished");
  });

  it("rejects start() when the recording can't be saved, and leaves nothing open", async () => {
    const { db, gps, r, last } = setup();
    vi.spyOn(db.recordings, "add").mockRejectedValue(new Error("write failed"));
    await expect(r.start(START)).rejects.toThrow("write failed");
    expect(gps.watches).toBe(0);
    expect(last().recording).toBeUndefined();
  });

  it("stops and says so when phone storage is full", async () => {
    const { db, clock, gps, r, last } = setup();
    const rec = await r.start(START);
    clock.now = 1000;
    gps.emit(fix(1000));
    await r.points(rec.id);
    const add = vi.spyOn(db.points, "add").mockRejectedValue(new DOMException("The quota has been exceeded.", "QuotaExceededError"));
    clock.now = 2000;
    gps.emit(fix(2000));
    await r.points(rec.id);
    expect(last().storageFull).toBe(true);
    expect(gps.stops).toBe(1);
    expect((await db.recordings.get(rec.id))?.nextSeq).toBe(1);
    // The time from the last stored point to Finish is a gap, not a straight line.
    add.mockRestore();
    clock.now = 100_000;
    const done = await r.finish();
    expect(done.gaps).toEqual([{ from: 1000, to: 100_000, fromAt: [149.1 + 1e-5, -35.3], toAt: [149.1 + 1e-5, -35.3] }]);
  });

  it("says when GPS is lost, and a stretch with no fix up to Finish is a gap", async () => {
    const { clock, gps, r, last } = setup();
    const rec = await r.start(START);
    clock.now = 1000;
    gps.emit(fix(1000));
    gps.fail(new LocationError("unavailable"));
    await r.points(rec.id);
    expect(last().gpsError).toBe("unavailable");
    clock.now = 2000;
    gps.emit(fix(2000));
    await r.points(rec.id);
    expect(last().gpsError).toBeUndefined();
    clock.now = 90_000;
    const done = await r.finish();
    expect(done.gaps).toMatchObject([{ from: 2000, to: 90_000 }]);
    expect(done.gaps[0]?.toAt).toEqual(done.gaps[0]?.fromAt);
  });

  it("says GPS is lost when no fix is kept for 30 s while recording, not while paused, and clears on the next fix", async () => {
    // Only the interval is faked: fake-indexeddb needs the real timers.
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const { clock, gps, r, last } = setup();
      const rec = await r.start(START);
      const tick = async (to: number) => {
        clock.now = to;
        vi.advanceTimersByTime(5000);
        await r.points(rec.id); // waits for the queued check
      };
      clock.now = 1000;
      gps.emit(fix(1000));
      await tick(20_000);
      expect(last().gpsError).toBeUndefined();
      await tick(40_000);
      expect(last().gpsError).toBe("unavailable");
      clock.now = 41_000;
      gps.emit(fix(41_000));
      await r.points(rec.id);
      expect(last().gpsError).toBeUndefined();
      await r.pause();
      await tick(200_000);
      expect(last().gpsError).toBeUndefined();
      await r.unpause();
      await tick(220_000);
      expect(last().gpsError).toBeUndefined();
      await r.finish();
    } finally {
      vi.useRealTimers();
    }
  });

  it("says when a point can't be saved, and doesn't show a fix it couldn't keep", async () => {
    const { db, clock, gps, r, last } = setup();
    const rec = await r.start(START);
    const add = vi.spyOn(db.points, "add").mockRejectedValue(new DOMException("x", "UnknownError"));
    clock.now = 1000;
    gps.emit(fix(1000));
    await r.points(rec.id);
    expect(last()).toMatchObject({ writeFailed: true, storageFull: false, lastFix: undefined });
    expect((await db.recordings.get(rec.id))?.nextSeq).toBe(0);
    add.mockRestore();
    clock.now = 2000;
    gps.emit(fix(2000));
    expect((await r.points(rec.id)).map((p) => p.seq)).toEqual([0]);
    expect(last()).toMatchObject({ writeFailed: false, lastFix: { t: 2000 } });
    // Failing again and again: stop, rather than look live while nothing is kept.
    vi.spyOn(db.points, "add").mockRejectedValue(new DOMException("x", "UnknownError"));
    for (let t = 3000; t <= 6000; t += 1000) {
      clock.now = t;
      gps.emit(fix(t));
    }
    await r.points(rec.id);
    expect(gps.stops).toBe(1);
    expect(last().writeFailed).toBe(true);
  });

  it("retries a resume that failed to save, without keeping the lock", async () => {
    const a = setup();
    const rec = await a.r.start(START);
    a.clock.now = 1000;
    a.gps.emit(fix(1000));
    await a.r.points(rec.id);
    let held = 0;
    const counted = (_: string, fn: () => Promise<void>) => {
      held++;
      return fn().then(() => {
        held--;
        return true;
      });
    };
    const b = setup(a.db, { lock: counted });
    b.clock.now = 200_000;
    vi.spyOn(a.db.recordings, "put").mockRejectedValueOnce(new DOMException("x", "UnknownError"));
    await expect(b.r.resume()).rejects.toThrow();
    expect(b.gps.watches).toBe(0);
    expect(held).toBe(0);
    expect(b.last().recording).toBeUndefined();
    const resumed = await b.r.resume();
    expect(resumed).toMatchObject({ id: rec.id, state: "recording", gaps: [{ from: 1000, to: 200_000 }] });
    expect(b.gps.watches).toBe(1);
    expect(held).toBe(1);
  });

  it("won't discard a recording another tab is writing", async () => {
    const a = setup();
    const rec = await a.r.start(START);
    a.clock.now = 1000;
    a.gps.emit(fix(1000));
    await a.r.points(rec.id);
    const b = setup(a.db, { lock: async () => false });
    await b.r.resume();
    await expect(b.r.discard(rec.id)).rejects.toThrow();
    expect(await a.db.recordings.get(rec.id)).toBeDefined();
    expect(await a.r.points(rec.id)).toHaveLength(1);
    await a.r.discard(rec.id);
    expect(await a.db.recordings.count()).toBe(0);
  });

  it("recomputes stats at most every 5 s while recording, and exactly at Finish", async () => {
    const { clock, gps, r, last } = setup();
    const rec = await r.start(START);
    const counted = vi.mocked(trackStats);
    counted.mockClear();
    for (let t = 1000; t <= 4000; t += 1000) {
      clock.now = t;
      gps.emit(fix(t));
    }
    await r.points(rec.id);
    expect(counted.mock.calls.length).toBe(0); // start computed them at 0 s
    clock.now = 5000;
    gps.emit(fix(5000));
    await r.points(rec.id);
    expect(counted.mock.calls.length).toBe(1);
    clock.now = 6000;
    await r.finish();
    expect(counted.mock.calls.length).toBe(2);
    expect(last().stats).toMatchObject({ durationS: 6 });
    expect(last().stats?.distanceM).toBeGreaterThan(3);
  });

  it("finishing while auto-paused ends the auto-pause at Finish", async () => {
    const { clock, gps, r } = setup();
    const rec = await r.start({ ...START, autoPauseOn: true });
    for (let t = 1000; t <= 40_000; t += 1000) {
      clock.now = t;
      gps.emit(fix(t, 1, { speed: 0 }));
    }
    await r.points(rec.id);
    clock.now = 45_000;
    expect((await r.finish()).autoPauses).toEqual([{ from: 1000, to: 45_000 }]);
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
