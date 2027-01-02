import { distanceM, type Position } from "@trailaroo/core/client";
import { nearestOnLines } from "@trailaroo/core/geo";
import { type FollowTrail, followTrailOf, inSeparatePieces, repairLine } from "@trailaroo/core/navigation";
import { type Fix, trackStats } from "@trailaroo/core/recording";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { describe, expect, it, vi } from "vitest";
import trailFile from "../../../../packages/core/data/trails.json";
import { browserLocation, LocationError, type LocationSource } from "../location";
import { openRecorderDb, type RecorderDb } from "./db";
import { createRecorder, type LiveSnapshot, onTrail, type RecorderEvent } from "./recorder";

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
function setup(db: RecorderDb = openRecorderDb({ dexie: { indexedDB: new IDBFactory(), IDBKeyRange }, name: `rec${n++}` }), o: { lock?: typeof granted; flag?: (on: boolean) => boolean; alert?: () => void; silence?: () => void } = {}) {
  const clock = { now: 0 };
  const gps = fakeSource();
  const r = createRecorder({ db, source: gps.source, now: () => clock.now, lock: o.lock ?? granted, flag: o.flag ?? (() => true), alert: o.alert, silence: o.silence });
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

  it("doesn't say GPS is lost just because positions come late", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const { clock, gps, r, last } = setup();
      const rec = await r.start(START);
      clock.now = 40_000;
      gps.emit(fix(5000)); // taken 35 s ago, here now
      vi.advanceTimersByTime(5000);
      await r.points(rec.id);
      expect(last().gpsError).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps positions taken while the page was hidden that come once it's back, and the gap ends at the first", async () => {
    const { clock, gps, r, last } = setup();
    const rec = await r.start(START);
    clock.now = 1000;
    gps.emit(fix(1000));
    clock.now = 2000;
    r.pageHidden();
    clock.now = 90_000;
    r.pageVisible();
    for (const t of [70_000, 71_000, 72_000, 90_000]) gps.emit(fix(t));
    expect((await r.points(rec.id)).map((p) => p.t)).toEqual([1000, 70_000, 71_000, 72_000, 90_000]);
    expect(last().recording?.gaps).toMatchObject([{ from: 1000, to: 70_000 }]);
  });

  it.each([["right", 0, 0], ["30 s fast", 30_000, 0], ["10 minutes fast", 600_000, 0], ["10 minutes slow", -600_000, 0], ["put forward 5 minutes on the way", 0, 300_000]])("keeps the whole walk after a long silence and a pause, and the gap's length, when the phone's clock is %s", async (_clock, aheadAtStart, putForward) => {
    let ahead = aheadAtStart;
    vi.useFakeTimers({ toFake: ["Date"], now: 1_000_000_000 });
    let give: (p: unknown) => void = () => {};
    vi.stubGlobal("navigator", { geolocation: { watchPosition: (ok: typeof give) => { give = ok; return 1; }, clearWatch: () => {} } });
    try {
      const db = openRecorderDb({ dexie: { indexedDB: new IDBFactory(), IDBKeyRange }, name: `rec${n++}` });
      const r = createRecorder({ db, source: browserLocation, lock: granted, flag: () => true });
      const rec = await r.start(START);
      let i = 0;
      const walk = (seconds: number) => {
        for (let k = 0; k < seconds; k++) {
          vi.setSystemTime(Date.now() + 1000);
          give({ timestamp: Date.now() - 200 - ahead, coords: { longitude: 149.1 + i++ * 1e-5, latitude: -35.3, accuracy: 5, altitude: null, speed: null, heading: null } });
        }
      };
      walk(10);
      vi.setSystemTime(Date.now() + 660_000 + putForward);
      ahead += putForward;
      walk(10);
      await r.pause();
      vi.setSystemTime(Date.now() + 5000);
      await r.unpause();
      walk(20);
      expect(await r.points(rec.id)).toHaveLength(40);
      const done = await r.finish();
      expect(done.gaps.map((g) => g.to - g.from)).toEqual(putForward ? [661_000, putForward + 1000] : [661_000]); // the clock's own jump looks like one
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it("waits for a good position after the page was hidden, however long ago a rough one was taken", async () => {
    const { clock, gps, r, last } = setup();
    const rec = await r.start(START);
    clock.now = 1000;
    gps.emit(fix(1000));
    r.pageHidden();
    clock.now = 900_000;
    r.pageVisible();
    gps.emit(fix(300_000, 2, { accuracy: 200 }));
    clock.now = 901_000;
    gps.emit(fix(901_000, 500, { accuracy: 500 })); // 450 m off
    clock.now = 902_000;
    gps.emit(fix(902_000, 3));
    expect((await r.points(rec.id)).map((p) => p.t)).toEqual([1000, 902_000]);
    expect(last().recording?.gaps).toMatchObject([{ from: 1000, to: 902_000 }]);
  });

  it("keeps positions after a pause when the phone's clock is then put back", async () => {
    const { clock, gps, r } = setup();
    const rec = await r.start(START);
    clock.now = 600_000;
    await r.pause();
    clock.now = 605_000;
    await r.unpause();
    clock.now = 10_000;
    gps.emit(fix(10_000));
    expect(await r.points(rec.id)).toHaveLength(1);
  });

  it("doesn't store a position taken during a pause that comes after it", async () => {
    const { clock, gps, r, last } = setup();
    const rec = await r.start(START);
    clock.now = 1000;
    gps.emit(fix(1000));
    clock.now = 2000;
    await r.pause();
    clock.now = 10_000;
    await r.unpause();
    gps.emit(fix(9000));
    expect(await r.points(rec.id)).toHaveLength(1);
    expect(last().lastFix?.t).toBe(9000); // shown, as while paused
    clock.now = 11_000;
    gps.emit(fix(11_000));
    expect((await r.points(rec.id)).map((p) => p.t)).toEqual([1000, 11_000]);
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

  it("never counts time paused by hand as a gap: at Finish, after a reload, or after the page was hidden", async () => {
    const pausedThen = async (s: ReturnType<typeof setup>) => {
      const rec = await s.r.start(START);
      s.clock.now = 1000;
      s.gps.emit(fix(1000, 1));
      s.clock.now = 2000;
      await s.r.pause();
      s.clock.now = 100_000;
      await s.r.unpause();
      return rec;
    };
    const f = setup();
    await pausedThen(f);
    f.clock.now = 300_000;
    expect((await f.r.finish()).gaps).toMatchObject([{ from: 100_000, to: 300_000 }]);

    const a = setup();
    await pausedThen(a);
    const b = setup(a.db);
    b.clock.now = 200_000;
    expect((await b.r.resume())?.gaps).toMatchObject([{ from: 100_000, to: 200_000 }]);

    const h = setup();
    await pausedThen(h);
    h.clock.now = 101_000;
    h.r.pageHidden();
    h.clock.now = 200_000;
    h.r.pageVisible();
    await h.r.points("x");
    expect(h.last().recording?.gaps).toMatchObject([{ from: 100_000, to: 200_000 }]);
  });

  it("doesn't stretch a gap across a later manual pause", async () => {
    const { clock, gps, r, last } = setup();
    const rec = await r.start(START);
    clock.now = 1000;
    gps.emit(fix(1000, 1));
    clock.now = 2000;
    r.pageHidden();
    clock.now = 100_000;
    r.pageVisible();
    clock.now = 110_000;
    await r.pause();
    clock.now = 300_000;
    await r.unpause();
    clock.now = 301_000;
    gps.emit(fix(301_000, 2));
    await r.points(rec.id);
    expect(last().recording?.gaps).toMatchObject([{ from: 1000, to: 110_000 }]);
  });

  it("drops fixes queued after too many failed writes, and stays stopped until resume()", async () => {
    const { db, clock, gps, r, last } = setup();
    const rec = await r.start(START);
    const add = vi.spyOn(db.points, "add");
    for (let i = 0; i < 3; i++) add.mockRejectedValueOnce(new DOMException("x", "UnknownError"));
    for (let t = 1000; t <= 4000; t += 1000) {
      clock.now = t;
      gps.emit(fix(t));
    }
    expect(await r.points(rec.id)).toHaveLength(0);
    expect(last()).toMatchObject({ writeFailed: true, lastFix: undefined });
    clock.now = 5000;
    await r.resume();
    expect(gps.watches).toBe(2);
    clock.now = 6000;
    gps.emit(fix(6000));
    expect(await r.points(rec.id)).toHaveLength(1);
    expect(last().writeFailed).toBe(false);
  });

  it("reads the open recording only once it holds the lock", async () => {
    // Start: another tab started (and died) while this one waited for the lock. No second open recording.
    const a = setup();
    let first: string | undefined;
    const b = setup(a.db, { lock: async (_, fn) => { first = (await a.r.start(START)).id; return fn().then(() => true); } });
    expect((await b.r.start({ ...START, activity: "running" })).id).toBe(first);
    expect(await a.db.recordings.count()).toBe(1);

    // Resume: the other tab finished while this one waited. Nothing is written back and the lock is let go.
    const c = setup();
    const rec = await c.r.start(START);
    let held = 0;
    const d = setup(c.db, { lock: async (_, fn) => { await c.r.finish(); held++; return fn().then(() => { held--; return true; }); } });
    expect(await d.r.resume()).toBeUndefined();
    expect(held).toBe(0);
    expect(d.gps.watches).toBe(0);
    expect((await c.db.recordings.get(rec.id))?.state).toBe("finished");

    // Resume: the other tab kept a point while this one waited. This one carries on from the next seq.
    const e = setup();
    const r2 = await e.r.start(START);
    const g = setup(e.db, { lock: async (_, fn) => { e.clock.now = 1000; e.gps.emit(fix(1000)); await e.r.points(r2.id); return fn().then(() => true); } });
    g.clock.now = 2000;
    expect((await g.r.resume())?.nextSeq).toBe(1);
  });

  it("refuses to write once this tab has lost the lock", async () => {
    const { db, clock, gps, r } = setup();
    const rec = await r.start(START);
    clock.now = 1000;
    gps.emit(fix(1000));
    for (let i = 0; i < 3; i++) vi.spyOn(db.points, "add").mockRejectedValueOnce(new DOMException("x", "UnknownError"));
    for (let t = 2000; t <= 4000; t += 1000) {
      clock.now = t;
      gps.emit(fix(t));
    }
    await r.points(rec.id);
    // Try again fails too: the lock goes, so another tab may now be the one recording.
    vi.spyOn(db.recordings, "put").mockRejectedValueOnce(new DOMException("x", "UnknownError"));
    await expect(r.resume()).rejects.toThrow();
    const before = await db.recordings.get(rec.id);
    await expect(r.pause()).rejects.toThrow();
    await expect(r.unpause()).rejects.toThrow();
    await expect(r.addWaypoint()).rejects.toThrow();
    await expect(r.finish()).rejects.toThrow();
    await expect(r.discard(rec.id)).rejects.toThrow();
    expect(await db.recordings.get(rec.id)).toEqual(before);
    expect(await db.waypoints.count()).toBe(0);
  });

  it("sets the recording flag before it saves a new recording", async () => {
    const log: string[] = [];
    const { db, r } = setup(undefined, { flag: (on) => { log.push(`flag ${on}`); return true; } });
    const add = db.recordings.add.bind(db.recordings);
    vi.spyOn(db.recordings, "add").mockImplementation((x) => { log.push("saved"); return add(x); });
    await r.start(START);
    expect(log).toEqual(["flag true", "saved"]);
  });

  it("keeps auto-pause on when Pause can't be saved", async () => {
    const { db, clock, gps, r, last } = setup();
    const rec = await r.start({ ...START, autoPauseOn: true });
    for (let t = 1000; t <= 40_000; t += 1000) {
      clock.now = t;
      gps.emit(fix(t, 1, { speed: 0 }));
    }
    await r.points(rec.id);
    expect(last().autoPaused).toBe(true);
    vi.spyOn(db.recordings, "put").mockRejectedValueOnce(new DOMException("x", "UnknownError"));
    await expect(r.pause()).rejects.toThrow();
    // Still standing still: still auto-paused (a reset would start the 30 s again).
    clock.now = 41_000;
    gps.emit(fix(41_000, 1, { speed: 0 }));
    await r.points(rec.id);
    expect(last().autoPaused).toBe(true);
    expect(last().recording?.state).toBe("recording");
  });

  it("keeps recording when Finish can't be saved", async () => {
    const { db, clock, gps, r } = setup();
    const rec = await r.start(START);
    vi.spyOn(db.recordings, "put").mockRejectedValueOnce(new DOMException("x", "UnknownError"));
    clock.now = 1000;
    await expect(r.finish()).rejects.toThrow();
    expect(gps.stops).toBe(0);
    clock.now = 2000;
    gps.emit(fix(2000));
    expect(await r.points(rec.id)).toHaveLength(1);
    clock.now = 3000;
    await r.finish();
    expect(gps.stops).toBe(1);
  });

  it("recomputes stats the moment auto-pause starts or ends", async () => {
    const { clock, gps, r, last } = setup();
    const rec = await r.start({ ...START, autoPauseOn: true });
    for (let t = 1000; t <= 31_000; t += 1000) {
      clock.now = t;
      gps.emit(fix(t, 1, { speed: 0 }));
    }
    await r.points(rec.id);
    expect(last()).toMatchObject({ autoPaused: true, statsAt: 31_000 });
    clock.now = 33_000;
    gps.emit(fix(33_000, 2, { speed: 1.5 }));
    await r.points(rec.id);
    expect(last()).toMatchObject({ autoPaused: false, statsAt: 33_000 });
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

describe("following a trail", () => {
  // 1 km due east from where fix() starts, about 0.9 m a step; one degree of latitude is about 111,195 m.
  const line: [number, number][] = [[149.1, -35.3], [149.111, -35.3]];
  const trail: FollowTrail = { slug: "t", name: "T", lines: [line], lengthM: 998, routeType: "one-way", start: line[0] as [number, number] };
  const offBy = (m: number) => ({ lat: -35.3 + m / 111_195 });
  async function following(o: Partial<Parameters<ReturnType<typeof createRecorder>["start"]>[0]> = {}) {
    const alert = vi.fn();
    const s = setup(undefined, { alert });
    const rec = await s.r.start({ ...START, trail, ...o });
    let i = 0;
    /** One fix every 10 s (so moving 30 m sideways isn't a glitch), each `m` metres off the trail. */
    const go = async (...off: number[]) => goAt(5, ...off);
    let east = 0;
    const goAt = async (accuracy: number, ...off: number[]) => {
      for (const m of off) {
        i++;
        east++;
        s.clock.now = i * 10_000;
        s.gps.emit(fix(i * 10_000, east, { ...offBy(m), accuracy }));
      }
      await s.r.points(rec.id);
    };
    /** Walks `m` metres east in 10 m steps, `off` metres from the trail. */
    const walk = async (accuracy: number, m: number, off = 0) => {
      for (let k = 0; k < m / 10; k++) {
        east += 10; // 11 fix() steps are 10 m
        await goAt(accuracy, off);
      }
    };
    const alerts = () => alert.mock.calls.length;
    return { ...s, rec, go, goAt, walk, alerts, now: () => s.last().recording };
  }

  it("keeps the place on the trail with each point, and carries on from it after a reload", async () => {
    const a = await following();
    await a.go(0, 0, 0, 0, 0);
    expect(a.now()?.following?.atM).toBeCloseTo(4.5, 0);
    expect((await a.db.recordings.get(a.rec.id))?.following).toEqual(a.now()?.following);
    const b = setup(a.db);
    b.clock.now = 60_000;
    expect((await b.r.resume())?.following).toEqual(a.now()?.following);
  });

  it("keeps that they've been back where the recording started, also after a reload", async () => {
    const s = setup();
    const rec = await s.r.start({ ...START, trail });
    let t = 0;
    const to = async (...easts: number[]) => {
      for (const i of easts) {
        s.clock.now = t += 10_000;
        s.gps.emit(fix(t, i));
      }
      await s.r.points(rec.id);
    };
    await to(0, 20, 40, 60, 80, 100, 120, 140, 160, 180, 200);
    expect(s.last().recording?.beenBack).toBe(false);
    await to(180, 160, 140, 120, 100, 80);
    expect(s.last().recording?.beenBack).toBe(false);
    await to(60, 40, 20, 0);
    expect(s.last().recording?.beenBack).toBe(true);
    const again = setup(s.db);
    again.clock.now = t + 1000;
    expect((await again.r.resume())?.beenBack).toBe(true);
  });

  it("raises one alert for each time off the trail", async () => {
    const f = await following();
    await f.go(0, 30);
    expect(f.now()?.offRoute?.off).toBe(false);
    await f.go(30, 35, 40, 20);
    expect(f.now()?.offRoute?.off).toBe(true);
    expect(f.alerts()).toBe(1);
    await f.go(5);
    expect(f.now()?.offRoute?.off).toBe(false);
    await f.go(30, 30);
    expect(f.alerts()).toBe(2);
  });

  it("arms the alert only once they've been on the trail: walking to it from 200 m away is quiet", async () => {
    const f = await following();
    await f.go(200, 170, 140, 110, 80, 50, 30);
    expect(f.now()?.offRoute?.off ?? false).toBe(false);
    expect(f.now()?.following).toBeUndefined();
    await f.go(10, 0, 0);
    expect(f.alerts()).toBe(0);
    await f.go(30, 40, 60, 80);
    expect(f.now()?.offRoute?.off).toBe(true);
    expect(f.alerts()).toBe(1);
  });

  it("doesn't arm on one weak fix that lands on the trail: standing 55 m away stays quiet", async () => {
    const f = await following();
    await f.go(55, 55);
    await f.goAt(45, 10);
    await f.go(55, 55, 55, 55);
    expect(f.now()?.armed).toBeUndefined();
    expect(f.alerts()).toBe(0);
  });

  it("doesn't arm on weak fixes that wander near the trail without getting anywhere", async () => {
    const f = await following();
    await f.goAt(25, ...Array.from({ length: 30 }, (_, k) => (k % 2 ? 20 : 0))); // 600 m of wobble, 27 m of trail
    expect(f.now()?.armed).toBeUndefined();
    await f.go(55, 55, 55);
    expect(f.alerts()).toBe(0);
  });

  it("starts the weak-GPS count again after a fix away from the trail, a pause, a reload or a hidden page", async () => {
    const f = await following();
    await f.walk(25, 80);
    await f.goAt(25, 30);
    await f.walk(25, 80);
    expect(f.now()?.armed).toBeUndefined();
    await f.r.pause();
    f.clock.now += 5000;
    await f.r.unpause();
    await f.walk(25, 80);
    expect(f.now()?.armed).toBeUndefined();
    f.r.pageHidden();
    f.r.pageVisible();
    await f.walk(25, 80);
    expect(f.now()?.armed).toBeUndefined();
    const b = setup(f.db);
    b.clock.now = f.clock.now + 5000;
    await b.r.resume();
    // One weak fix on the trail 300 m further on: they could have driven there.
    b.clock.now += 295_000;
    b.gps.emit(fix(b.clock.now, 700, { accuracy: 25 }));
    await b.r.points(f.rec.id);
    expect(b.last().recording?.nextSeq).toBe((f.now()?.nextSeq ?? 0) + 1);
    expect(b.last().recording?.armed).toBeUndefined();
  });

  it("isn't put off the weak-GPS count by a fix too inaccurate to count", async () => {
    const f = await following();
    await f.walk(25, 60);
    await f.goAt(80, 60);
    await f.walk(25, 60);
    expect(f.now()).toMatchObject({ armed: true });
  });

  it("arms after 100 m on the trail with weak GPS, then alerts once when they leave it", async () => {
    const f = await following();
    await f.walk(25, 80);
    expect(f.now()?.armed).toBeUndefined();
    await f.walk(25, 220);
    expect(f.now()).toMatchObject({ armed: true });
    expect(f.now()?.following).toBeUndefined();
    // Weak fixes that could still be on the trail raise nothing.
    await f.goAt(25, 40, 50);
    expect(f.alerts()).toBe(0);
    await f.goAt(8, 80, 110, 140, 170, 200);
    expect(f.alerts()).toBe(1);
  });

  it("stays armed after a reload", async () => {
    const a = await following();
    await a.go(0, 0, 0, 0, 0);
    expect(a.now()).toMatchObject({ armed: true });
    const alert = vi.fn();
    const b = setup(a.db, { alert });
    b.clock.now = 60_000;
    await b.r.resume();
    for (const [i, m] of [30, 60, 90].entries()) {
      b.clock.now = 70_000 + i * 10_000;
      b.gps.emit(fix(b.clock.now, i + 7, { ...offBy(m), accuracy: 8 }));
    }
    await b.r.points(a.rec.id);
    expect(alert).toHaveBeenCalledTimes(1);
  });

  it("doesn't arm on a fix too inaccurate to count", async () => {
    const f = await following();
    await f.goAt(51, 0, 0, 0, 0, 0, 0);
    expect(f.now()?.nextSeq).toBeGreaterThan(0); // recorded, all the same
    await f.go(40, 60, 80);
    expect(f.now()?.armed).toBeUndefined();
    expect(f.alerts()).toBe(0);
  });

  it("lets the sound go when the recording is finished or discarded", async () => {
    const silence = vi.fn();
    const s = setup(undefined, { silence });
    await s.r.start({ ...START, trail });
    expect(silence).not.toHaveBeenCalled();
    await s.r.finish();
    expect(silence).toHaveBeenCalledTimes(1);
    const second = await s.r.start({ ...START, trail });
    await s.r.discard(second.id);
    expect(silence).toHaveBeenCalledTimes(2);
  });

  it("stays quiet when leaving on purpose, until back on the trail", async () => {
    const f = await following();
    await f.go(0, 30, 30);
    await f.r.leaveOnPurpose();
    await f.go(60, 40, 60);
    expect(f.now()).toMatchObject({ onPurpose: true, offRoute: { off: true } });
    expect(f.alerts()).toBe(1);
    await f.go(5);
    expect(f.now()?.onPurpose).toBe(false);
    await f.go(30, 30);
    expect(f.alerts()).toBe(2);
  });

  it("alerts with weak GPS once they're further off than its accuracy can explain", async () => {
    const f = await following();
    await f.go(0, 0);
    await f.goAt(30, 20, 40, 55);
    expect(f.alerts()).toBe(0);
    await f.goAt(30, 70, 90, 120);
    expect(f.alerts()).toBe(1);
  });

  it("isn't thrown by one bad fix after a hidden page: one gap that can be filled, and the next good fix is kept", async () => {
    const f = await following();
    await f.go(0, 0, 0);
    f.r.pageHidden();
    f.clock.now += 600_000;
    f.r.pageVisible();
    f.gps.emit(fix(f.clock.now, 500, { ...offBy(800), accuracy: 1500 }));
    await f.r.points(f.rec.id);
    const before = f.now()?.nextSeq ?? 0;
    f.clock.now += 1000;
    f.gps.emit(fix(f.clock.now, 500));
    expect(await f.r.points(f.rec.id)).toHaveLength(before + 1);
    f.clock.now += 1000;
    f.gps.emit(fix(f.clock.now, 501));
    await f.r.points(f.rec.id);
    const gaps = f.now()?.gaps ?? [];
    expect(gaps).toHaveLength(1);
    expect(repairLine(gaps[0] as NonNullable<(typeof gaps)[0]>, "trail", trail)?.addedM).toBeGreaterThan(400);
  });

  it("raises nothing while auto-paused, and still alerts when they walk off afterwards", async () => {
    const f = await following({ autoPauseOn: true });
    const rest = async (...off: number[]) => {
      for (const m of off) {
        f.clock.now += 10_000;
        f.gps.emit(fix(f.clock.now, 3, { ...offBy(m), speed: 0 }));
      }
      await f.r.points(f.rec.id);
    };
    const move = async (...off: number[]) => {
      for (const m of off) {
        f.clock.now += 10_000;
        f.gps.emit(fix(f.clock.now, 4, { ...offBy(m), speed: 1 }));
      }
      await f.r.points(f.rec.id);
    };
    await move(0, 10, 20);
    await rest(20, 20, 20, 20);
    expect(f.last().autoPaused).toBe(true);
    await rest(30, 32, 10, 31, 33, 8, 40, 40);
    expect(f.alerts()).toBe(0);
    await move(30, 50, 70);
    expect(f.alerts()).toBe(1);
    // Resting off the trail: drift back near it isn't coming back, so it isn't leaving again either.
    await rest(30, 30, 30, 30, 14, 30, 30, 12, 30, 30);
    await move(35, 40);
    expect(f.now()?.offRoute?.off).toBe(true);
    expect(f.alerts()).toBe(1);
  });

  describe("across a break in the mapped trail", () => {
    const real = (slug: string) => followTrailOf(trailFile.trails.find((t) => t.slug === slug) as unknown as FollowTrail);
    /** Every `m` metres from `a` to `b`. */
    const between = (a: Position, b: Position, m = 7): Position[] => {
      const n = Math.max(1, Math.round(distanceM(a, b) / m));
      return Array.from({ length: n + 1 }, (_, k) => [a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
    };
    const along = (line: Position[]) => line.slice(1).flatMap((b, i) => between(line[i] as Position, b));
    /** `m` metres north of `p`. */
    const north = (p: Position, m: number): Position => [p[0], p[1] + m / 111_195];
    async function on(t: FollowTrail) {
      const alert = vi.fn();
      let s = setup(undefined, { alert });
      const { id } = await s.r.start({ ...START, trail: t });
      const go = async (path: Position[], accuracy = 5) => {
        for (const [lon, lat] of path) {
          s.clock.now += 5000;
          s.gps.emit(fix(s.clock.now, 0, { lon, lat, accuracy }));
        }
        await s.r.points(id);
      };
      const reload = async () => {
        const { now } = s.clock;
        s = setup(s.db, { alert });
        s.clock.now = now + 5000;
        await s.r.resume();
      };
      return { go, reload, now: () => s.last().recording, alerts: () => alert.mock.calls.length };
    }
    // jerra-k9 has one break, straight across from the end of its first piece to the start of the next.
    const jerra = real("jerra-k9-3332563");
    const i = jerra.lines.findIndex((l, k) => k > 0 && distanceM(jerra.lines[k - 1]?.at(-1) as Position, l[0] as Position) > 50);
    const before = jerra.lines[i - 1] as Position[], after = jerra.lines[i] as Position[];
    const end = before.at(-1) as Position, next = after[0] as Position;
    const breakM = distanceM(end, next);

    it.each([5, 30])("walking the right way over it raises nothing, and says alerts are held (GPS accurate to %i m)", async (accuracy) => {
      const f = await on(jerra);
      await f.go(along(before).slice(-60), accuracy);
      expect(f.now()).toMatchObject({ armed: true, inBreak: false });
      const over = between(end, next);
      let held = 0;
      for (const p of over) {
        await f.go([p], accuracy);
        if (f.now()?.inBreak) held++;
      }
      if (accuracy === 5) expect(held).toBeGreaterThan(0);
      await f.go(along(after).slice(0, 30), accuracy);
      expect(f.now()?.inBreak).toBe(false);
      expect(f.alerts()).toBe(0);
    });

    it("walking away from it past the limit raises one alert, also after a reload", async () => {
      const f = await on(jerra);
      await f.go(along(before).slice(-60));
      // The way that leads furthest from the mapped trail.
      const away = (m: number): Position => north(end, m);
      await f.go(between(end, away(breakM + 60)));
      expect(f.now()).toMatchObject({ inBreak: true, offRoute: { off: false } });
      expect(f.alerts()).toBe(0);
      await f.reload();
      expect(f.now()?.inBreak).toBe(true);
      await f.go(between(away(breakM + 60), away(breakM + 90)));
      expect(f.alerts()).toBe(0);
      await f.go(between(away(breakM + 90), away(breakM + 250)));
      expect(f.now()).toMatchObject({ inBreak: false, offRoute: { off: true } });
      expect(f.alerts()).toBe(1);
      // Back within the limit it stays off, so it can't go off again there.
      await f.go(between(away(breakM + 250), away(breakM + 60)));
      expect(f.now()?.offRoute?.off).toBe(true);
      expect(f.alerts()).toBe(1);
    });

    it("leaving the same trail in the middle of a piece alerts as usual", async () => {
      const f = await on(jerra);
      const mid = before.slice(0, Math.floor(before.length / 2));
      await f.go(along(mid).slice(-30));
      const p = mid.at(-1) as Position;
      await f.go([20, 30, 40, 50, 60, 70, 80].map((m) => north(p, m)));
      expect(f.now()?.inBreak).toBe(false);
      expect(f.alerts()).toBe(1);
    });

    it("leaving where another piece carries on alerts as usual, though the next one in the list starts far away", async () => {
      const kings = real("kings-junction-7134393");
      const n = kings.lines.findIndex((l, k) => k > 0 && nearestOnLines(kings.lines[k - 1]?.at(-1) as Position, kings.lines.filter((_, j) => j !== k - 1)).distM < 25 && distanceM(kings.lines[k - 1]?.at(-1) as Position, l[0] as Position) > 200);
      const piece = kings.lines[n - 1] as Position[], join = piece.at(-1) as Position;
      // Whichever way leads away from the whole trail.
      const ways = Array.from({ length: 36 }, (_, k) => (m: number): Position => [join[0] + (m * Math.sin((k * Math.PI) / 18)) / 111_195 / Math.cos((join[1] * Math.PI) / 180), join[1] + (m * Math.cos((k * Math.PI) / 18)) / 111_195]);
      const least = (way: (m: number) => Position) => Math.min(...[40, 60, 80, 100].map((m) => nearestOnLines(way(m), kings.lines).distM / m));
      const away = ways.reduce((a, b) => (least(b) > least(a) ? b : a));
      const f = await on(kings);
      await f.go(along(piece).slice(-30));
      await f.go(between(join, away(100)));
      expect(f.now()?.inBreak).toBe(false);
      expect(f.alerts()).toBe(1);
    });

    it("walking on past a break of kilometres raises one alert once they're 600 m from its end", async () => {
      const p: Position = [149, -35], east = (m: number): Position => [149 + m / 111_195 / Math.cos((35 * Math.PI) / 180), -35];
      const f = await on({ ...jerra, lines: [[p, east(500)], [east(5500), east(6000)]], lengthM: 1000, start: p });
      await f.go(between(p, east(1080)));
      expect(f.now()?.inBreak).toBe(true);
      expect(f.alerts()).toBe(0);
      await f.go(between(east(1080), east(5000)));
      expect(f.now()).toMatchObject({ inBreak: false, offRoute: { off: true } });
      expect(f.alerts()).toBe(1);
    });

    // Where a break is over 100 m, the straight line over it can pass other parts of the trail, which looks the same as leaving those.
    it("walking any trail in the region with breaks of up to 100 m, straight over them, raises nothing", () => {
      const wrong: string[] = [];
      for (const raw of trailFile.trails) {
        const t = followTrailOf(raw as unknown as FollowTrail);
        const lines = t.lines.filter((l) => l.length > 1);
        if (lines.length < 2 || inSeparatePieces(t)) continue;
        let r = { trail: t } as Parameters<typeof onTrail>[0];
        for (const [k, p] of along(lines.flat()).entries()) {
          const was = r.offRoute?.off;
          r = { ...r, ...onTrail(r, { t: k, lon: p[0], lat: p[1], ele: null, accuracy: 5, speed: 1, heading: null }, true, false, lines[0]?.[0] as Position) };
          if (r.offRoute?.off && !was) wrong.push(t.slug);
        }
      }
      expect(wrong).toEqual([]);
    }, 60_000);
  });

  it("raises no alert when they're turned off, but still knows it's off the trail", async () => {
    const f = await following({ offRouteOn: false });
    await f.go(0, 30, 30);
    expect(f.now()?.offRoute?.off).toBe(true);
    expect(f.alerts()).toBe(0);
  });

  it("sets how a gap is filled while recording, without touching gaps added meanwhile", async () => {
    const f = await following();
    await f.go(0);
    f.clock.now = 100_000;
    f.gps.emit(fix(100_000, 100));
    f.clock.now = 200_000;
    f.gps.emit(fix(200_000, 200));
    await f.r.points(f.rec.id);
    const [first, second] = f.now()?.gaps ?? [];
    if (!first) throw new Error("no gap");
    await f.r.repairGap(f.rec.id, first.from, { repair: "trail", addedM: repairLine(first, "trail", trail)?.addedM });
    expect(f.now()?.gaps).toEqual([{ ...first, repair: "trail", addedM: expect.closeTo(90, -1) }, second]);
    expect(f.last().stats?.estimatedM).toBeCloseTo(90, -1);
    await f.r.repairGap(f.rec.id, first.from, { repair: "none" });
    expect(f.now()?.gaps[0]?.addedM).toBeUndefined();
    await f.r.finish();
    expect((await f.r.repairGap(f.rec.id, first.from, { repair: "straight", addedM: 5 })).gaps[0]).toMatchObject({ repair: "straight", addedM: 5 });
  });
});
