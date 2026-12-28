import { describe, expect, it } from "vitest";
import trailFile from "../data/trails.json";
import { beenBack, type Following, follow, onTrailAt, progressOf, TURN_M } from "../src/following";
import { distanceM, lineLengthM, multiLineLengthM, type Position } from "../src/geo";
import { type FollowTrail, followTrailOf, inSeparatePieces } from "../src/navigation";

const M_PER_DEG = (Math.PI / 180) * 6_371_008.8;
const at = (east: number, north: number): Position => [149 + east / (M_PER_DEG * Math.cos((35 * Math.PI) / 180)), -35 + north / M_PER_DEG];
const trailOf = (points: [number, number][], routeType: FollowTrail["routeType"]): FollowTrail => {
  const line = points.map(([e, n]) => at(e, n));
  return { slug: "t", name: "T", lines: [line], lengthM: lineLengthM(line), routeType, start: line[0] as Position };
};
/** Repeatable random numbers in [0, 1) (mulberry32). */
const seeded = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
};
/** Fixes about every 2 m along straight legs between the corners. */
const path = (...corners: [number, number][]): Position[] =>
  corners.slice(1).flatMap(([e, n], i) => {
    const [e0, n0] = corners[i] as [number, number];
    const steps = Math.max(1, Math.round(Math.hypot(e - e0, n - n0) / 2));
    return Array.from({ length: steps + 1 }, (_, k) => at(e0 + ((e - e0) * k) / steps, n0 + ((n - n0) * k) / steps));
  });
/** Walks the fixes and returns what the panel would show after each one. */
const walk = (trail: FollowTrail, fixes: Position[], accuracy = 5) => {
  let s: Following | undefined;
  return fixes.map((p) => {
    s = follow(s, p, accuracy, trail).following;
    return { s: s as Following, ...(s && progressOf(s, trail)) };
  });
};
const last = <T>(xs: T[]) => xs.at(-1) as T;

const oneWay = trailOf([[0, 0], [0, 1000], [0, 2000]], "one-way");
/** 4 km square: north, east, south, west. */
const loop = trailOf([[0, 0], [0, 1000], [1000, 1000], [1000, 0], [0, 0]], "loop");
/** 1 km stem north, a 2.4 km square loop, the same stem back: 4.4 km. */
const lollipop = trailOf([[0, 0], [0, 1000], [0, 1600], [600, 1600], [600, 1000], [0, 1000], [0, 0]], "loop");
/** 1 km out and the same way back, mapped as both legs. */
const outAndBack = trailOf([[0, 0], [0, 1000], [0, 0]], "loop");

describe("a loop that passes its start pin twice", () => {
  // From a junction round one 1.6 km square, back through the junction, and round another; the pin is at the junction.
  const eight = trailOf([[0, 400], [-400, 400], [-400, 0], [0, 0], [400, 0], [400, -400], [0, -400], [0, 0], [0, 400]], "loop");
  const pinned = { ...eight, start: at(0, 0) };
  it("is back at the start each time", () => {
    const first = path([0, 400], [-400, 400], [-400, 0], [0, 0]), round = path([0, 0], [400, 0], [400, -400], [0, -400], [0, 0]);
    expect(last(walk(pinned, first)).startM).toBeCloseTo(0, 0);
    expect(last(walk(pinned, [...first, ...round])).startM).toBeCloseTo(0, 0);
  });
  it("counts to the nearer of the two along the trail", () => {
    const fixes = path([0, 400], [-400, 400], [-400, 0], [0, 0], [400, 0], [400, -400], [0, -400], [0, -100]);
    expect(last(walk(pinned, fixes)).startM).toBeCloseTo(100, 0);
  });
});

describe("following a one-way trail", () => {
  it("counts done and to go from its start", () => {
    const r = last(walk(oneWay, path([0, 0], [0, 800])));
    expect(r.doneM).toBeCloseTo(800, 0);
    expect(r.toGoM).toBeCloseTo(1200, 0);
    expect(r.towards).toBe("end");
    // There and back again: the rest of the way, then all of it.
    expect(r.returnM).toBeCloseTo(3200, 0);
  });
  it("follows it the other way from its far end", () => {
    const all = walk(oneWay, path([0, 2000], [0, 1500]));
    expect(all[0]?.s.reversed).toBe(true);
    expect(all[0]?.toGoM).toBeCloseTo(2000, 0);
    expect(last(all).doneM).toBeCloseTo(500, 0);
    expect(last(all).toGoM).toBeCloseTo(1500, 0);
    expect(last(all).startM).toBeCloseTo(1500, 0);
  });
  it("shows nothing for someone who joins part way until it's clear which way they're going", () => {
    // Nearer the far end, but walking to it.
    const all = walk(oneWay, path([0, 1200], [0, 1500]));
    expect(all[0]?.s.reversed).toBe(true);
    expect(all[0]?.toGoM).toBeNull();
    expect(all[10]?.toGoM).toBeNull();
    expect(last(all).toGoM).toBeCloseTo(500, 0);
    expect(last(all).doneM).toBeCloseTo(300, 0);
    // And walking away from it.
    expect(last(walk(oneWay, path([0, 1200], [0, 1000]))).toGoM).toBeCloseTo(1000, 0);
  });
  it("counts the way back to where they started once they turn back early", () => {
    const r = last(walk(oneWay, path([0, 0], [0, 800], [0, 500])));
    expect(r.towards).toBe("start");
    expect(r.toGoM).toBeCloseTo(500, 0);
    expect(r.doneM).toBeNull();
    expect(r.startM).toBeCloseTo(500, 0);
  });
  it("counts the way back from the far end", () => {
    const r = last(walk(oneWay, path([0, 0], [0, 2000], [0, 1700])));
    expect(r).toMatchObject({ towards: "start", doneM: null });
    expect(r.toGoM).toBeCloseTo(1700, 0);
  });
  it("goes back to counting to the end when they turn round again", () => {
    const r = last(walk(oneWay, path([0, 0], [0, 800], [0, 500], [0, 900])));
    expect(r.towards).toBe("end");
    expect(r.doneM).toBeCloseTo(900, 0);
    expect(r.toGoM).toBeCloseTo(1100, 0);
  });
  it("carries on to the other end past the place they joined", () => {
    const r = last(walk(oneWay, path([0, 600], [0, 1000], [0, 300])));
    expect(r.towards).toBe("end");
    expect(r.toGoM).toBeCloseTo(300, 0);
  });
});

describe("following a loop", () => {
  it("counts round it as mapped", () => {
    const r = last(walk(loop, path([0, 0], [0, 1000], [700, 1000])));
    expect(r.doneM).toBeCloseTo(1700, -1);
    expect(r.toGoM).toBeCloseTo(2300, -1);
    expect(r.returnM).toBe(r.toGoM);
  });
  it("counts round it the other way", () => {
    const all = walk(loop, path([0, 0], [1000, 0], [1000, 500]));
    expect(last(all).s.reversed).toBe(true);
    expect(last(all).doneM).toBeCloseTo(1500, -1);
    expect(last(all).toGoM).toBeCloseTo(2500, -1);
    // Never close to done by mistake, not even at the start.
    for (const r of all) expect((r.toGoM ?? 4000) > 2400).toBe(true);
  });
  it("goes all the way round to where they joined it", () => {
    for (const fixes of [path([1000, 600], [1000, 0], [0, 0], [0, 200]), path([1000, 600], [1000, 1000], [0, 1000], [0, 200])]) {
      const r = last(walk(loop, fixes));
      expect((r.doneM ?? 0) + (r.toGoM ?? 0)).toBeCloseTo(4000, 0);
      expect(r.doneM).toBeCloseTo(lineLengthM(fixes), -1);
    }
  });
  it("is finished back at the start, and stays finished on the way to the car", () => {
    const round = path([0, 0], [0, 1000], [1000, 1000], [1000, 0], [0, 0]);
    expect(last(walk(loop, round)).finished).toBe(true);
    expect(last(walk(loop, [...round, ...path([0, 0], [0, 200])])).finished).toBe(true);
    expect(last(walk(loop, path([0, 0], [1000, 0], [1000, 1000], [0, 1000], [0, 0]))).finished).toBe(true);
  });
  it("counts the way back when they turn round part way", () => {
    const r = last(walk(loop, path([0, 0], [0, 1000], [300, 1000], [0, 1000])));
    expect(r).toMatchObject({ towards: "start", doneM: null });
    expect(r.toGoM).toBeCloseTo(1000, -1);
  });
  it("starts again after a short false start the wrong way", () => {
    const r = last(walk(loop, path([0, 0], [150, 0], [0, 0], [0, 400])));
    expect(r.finished).toBe(false);
    expect(r.towards).toBe("end");
    expect(r.doneM).toBeCloseTo(400, -1);
    expect(r.toGoM).toBeCloseTo(3600, -1);
  });
});

describe("following a lollipop", () => {
  it("counts stem, loop and stem as mapped", () => {
    expect(last(walk(lollipop, path([0, 0], [0, 1600], [600, 1600]))).toGoM).toBeCloseTo(2200, -1);
    expect(last(walk(lollipop, path([0, 0], [0, 1600], [600, 1600], [600, 1000], [0, 1000], [0, 400]))).toGoM).toBeCloseTo(400, -1);
  });
  it("counts it with the loop walked the other way", () => {
    const loopPart = last(walk(lollipop, path([0, 0], [0, 1000], [600, 1000], [600, 1600])));
    expect(loopPart.doneM).toBeCloseTo(2200, -1);
    expect(loopPart.toGoM).toBeCloseTo(2200, -1);
    const all = walk(lollipop, path([0, 0], [0, 1000], [600, 1000], [600, 1600], [0, 1600], [0, 1000], [0, 300]));
    expect(last(all).toGoM).toBeCloseTo(300, -1);
    expect(last(all).doneM).toBeCloseTo(4100, -1);
    // What it shows is right all the way round, or it shows nothing (while the turn at the junction becomes clear).
    let walked = 0;
    for (const [i, p] of path([0, 0], [0, 1000], [600, 1000], [600, 1600], [0, 1600], [0, 1000], [0, 300]).entries()) {
      const prev = path([0, 0], [0, 1000], [600, 1000], [600, 1600], [0, 1600], [0, 1000], [0, 300])[i - 1];
      if (prev) walked += distanceM(prev, p);
      const toGo = all[i]?.toGoM ?? null;
      if (toGo !== null) expect(Math.abs(toGo - (4400 - walked))).toBeLessThan(TURN_M);
    }
  });
});

describe("following an out-and-back mapped as both legs", () => {
  it("counts there and back", () => {
    expect(last(walk(outAndBack, path([0, 0], [0, 1000], [0, 700]))).toGoM).toBeCloseTo(700, -1);
  });
  it("counts the way back when they turn round early", () => {
    const r = last(walk(outAndBack, path([0, 0], [0, 600], [0, 400])));
    expect(r.toGoM).toBeCloseTo(400, -1);
    expect(r.doneM).toBeNull();
  });
});

it("isn't fooled when they join where the trail passes twice and the first guess is the wrong pass", () => {
  // The far end touches the trail at 400 m, on a trail that starts and finishes in different places.
  for (const type of ["loop", "one-way"] as const) {
    const hooked = trailOf([[0, 0], [0, 400], [0, 1000], [600, 1000], [600, 400], [0, 400]], type);
    const all = walk(hooked, path([0, 400], [600, 400], [600, 1000]));
    expect(last(all).toGoM).toBeCloseTo(type === "loop" ? 2800 - 1200 : 1600, -2);
    for (const r of all) expect((r.toGoM ?? 2800) > 1500 && r.towards === "end" && !r.finished).toBe(true);
  }
});

describe("what can't turn it round", () => {
  it("GPS wobble of ±15 m, walking or standing still", () => {
    const random = seeded(7);
    const wobble = () => random() * 30 - 15;
    for (const trail of [oneWay, loop]) {
      const fixes: Position[] = [];
      for (let n = 0; n <= 900; n++) fixes.push(at(wobble(), n + wobble()));
      for (let k = 0; k < 3000; k++) fixes.push(at(wobble(), 900 + wobble()));
      const all = walk(trail, fixes, 10);
      expect(all.every((r) => !r.s.reversed && r.towards === "end")).toBe(true);
      expect(Math.abs((last(all).doneM ?? 0) - 900)).toBeLessThan(40);
    }
  });
  it("fixes too inaccurate to count, and time away from the trail", () => {
    const s = last(walk(oneWay, path([0, 0], [0, 800]))).s;
    expect(follow(s, at(0, 400), 60, oneWay).following).toBe(s);
    const away = follow(s, at(300, 800), 5, oneWay);
    expect(away.following).toBe(s);
    expect(away.offM).toBeCloseTo(300, 0);
  });
  it("starting away from the trail: it joins when it gets there", () => {
    expect(follow(undefined, at(-200, 0), 5, oneWay).following).toBeUndefined();
    expect(last(walk(oneWay, path([-200, 0], [0, 0], [0, 300]))).doneM).toBeCloseTo(300, -1);
  });
});

it("carries on from the state kept with the recording", () => {
  const before = last(walk(loop, path([0, 0], [1000, 0]))).s;
  const kept = JSON.parse(JSON.stringify(before)) as Following;
  const r = follow(kept, at(1000, 60), 5, loop).following as Following;
  expect(progressOf(r, loop)?.toGoM).toBeCloseTo(4000 - 1060, -1);
});

it("leaves the trail as it was", () => {
  const copy = structuredClone(lollipop);
  walk(lollipop, path([0, 0], [0, 1000], [600, 1000], [600, 1600]));
  expect(lollipop).toEqual(copy);
  expect(multiLineLengthM(lollipop.lines)).toBeCloseTo(4400, 0);
});

describe("a trail whose map is in separate pieces", () => {
  /** A trail mapped as several pieces. */
  const piecesOf = (routeType: FollowTrail["routeType"], ...lines: [number, number][][]): FollowTrail => {
    const mapped = lines.map((l) => l.map(([e, n]) => at(e, n)));
    return { slug: "t", name: "T", lines: mapped, lengthM: multiLineLengthM(mapped), routeType, start: mapped[0]?.[0] as Position };
  };
  it("has no progress, from the first fix on", () => {
    const trail = piecesOf("one-way", [[0, 0], [0, 1000]], [[0, 1101], [0, 2000]]);
    expect(inSeparatePieces(trail)).toBe(true);
    const { following } = follow(undefined, at(0, 0), 5, trail);
    expect(following).toBeDefined();
    expect(progressOf(following as Following, trail)).toBeNull();
  });
  it("counts as before over a break of up to 100 m", () => {
    const trail = piecesOf("one-way", [[0, 0], [0, 1000]], [[0, 1090], [0, 2000]]);
    expect(inSeparatePieces(trail)).toBe(false);
    expect(last(walk(trail, [...path([0, 0], [0, 1000]), ...path([0, 1090], [0, 1500])])).toGoM).toBeCloseTo(500, 0);
  });
  it("doesn't count the way from a loop's end to its start as a break", () => {
    expect(inSeparatePieces(piecesOf("loop", [[0, 0], [0, 1000]], [[0, 1050], [1000, 1000], [290, 0]]))).toBe(false);
  });

  it("across the region: no progress anywhere on those trails, and progress on every other", () => {
    const all = trailFile.trails.map((t) => followTrailOf(t as unknown as Parameters<typeof followTrailOf>[0]));
    const wide = (t: FollowTrail) => t.lines.some((l, i) => i > 0 && distanceM(last(t.lines[i - 1] as Position[]), l[0] as Position) > 100);
    const wrong: string[] = [];
    for (const t of all) {
      let s: Following | undefined;
      let shown = 0, fixes = 0;
      for (const l of t.lines) for (const [i, b] of l.entries()) {
        const a = l[i - 1] ?? b, steps = Math.max(1, Math.ceil(distanceM(a, b) / 20));
        for (let k = 1; k <= steps; k++) {
          s = follow(s, [a[0] + ((b[0] - a[0]) * k) / steps, a[1] + ((b[1] - a[1]) * k) / steps], 5, t).following;
          fixes++;
          if (s && progressOf(s, t)?.toGoM != null) shown++;
        }
      }
      if (wide(t) ? shown > 0 : shown < fixes / 2) wrong.push(`${t.slug}: ${shown} of ${fixes}`);
    }
    expect(wrong).toEqual([]);
    const pieced = all.filter(inSeparatePieces).map((t) => t.slug);
    expect(pieced).toEqual(all.filter(wide).map((t) => t.slug));
    expect(pieced.length).toBeGreaterThan(0);
  }, 60_000);
});

it("measures the way back to the trail's own start, which isn't always the first point of its line", () => {
  const raw = trailFile.trails.find((t) => t.slug === "bathers-way-1871114");
  const trail = followTrailOf(raw as unknown as FollowTrail);
  // Its start is where its longest piece begins, 2.6 km along.
  const there = last(walk(trail, [trail.start]));
  expect(there.startM).toBeLessThan(5);
  const first = last(walk(trail, [(trail.lines[0] as Position[])[0] as Position]));
  expect(first.startM).toBeGreaterThan(2500);
  expect(first.startM).toBeLessThan(2750);
});

describe("onTrailAt", () => {
  it("is true only within 50 m of the last place on the trail", () => {
    const { s } = last(walk(oneWay, path([0, 0], [0, 800])));
    expect(onTrailAt(s, at(0, 845))).toBe(true);
    expect(onTrailAt(s, at(0, 855))).toBe(false);
    expect(onTrailAt(s, at(60, 800))).toBe(false);
    expect(onTrailAt(s, undefined)).toBe(false);
    expect(onTrailAt(undefined, at(0, 800))).toBe(false);
  });
});

describe("a loop that finishes 200 m from its start", () => {
  const corners: [number, number][] = [[0, 0], [1000, 0], [1000, 1000], [0, 1000], [0, 200]];
  const trail = trailOf(corners, "loop");
  it("doesn't give a way back along the trail when the shorter way crosses those 200 m, which aren't mapped", () => {
    expect(last(walk(trail, path(...corners))).startM).toBeNull();
    // 400 m before the finish, then 1 km after the start.
    expect(last(walk(trail, path(...corners.slice(0, 4), [0, 600]))).startM).toBeNull();
    expect(last(walk(trail, path([0, 0], [1000, 0]))).startM).toBeCloseTo(1000, 0);
  });
  it("counts a finish within 100 m of the start as joined to it", () => {
    const near = [...corners.slice(0, 4), [0, 80]] as [number, number][];
    expect(last(walk(trailOf(near, "loop"), path(...near))).startM).toBeCloseTo(80, 0);
    expect(last(walk(trailOf(near, "loop"), path(...near.slice(0, 4), [0, 600]))).startM).toBeCloseTo(600, 0);
  });
  it("counts them in what's left of the day, but not in what's left of the trail", () => {
    const r = last(walk(trail, path(...corners.slice(0, 4), [0, 600])));
    expect(r.toGoM).toBeCloseTo(400, 0);
    expect(r.returnM).toBeCloseTo(600, 0);
  });
  it("counts them only while they're still ahead, for someone who joined partway round", () => {
    // Joined 400 m before the finish, which is still to come.
    const before = last(walk(trail, path([0, 600], [0, 400])));
    expect(before.returnM).toBeCloseTo((before.toGoM as number) + 200, 0);
    const after = last(walk(trail, path([0, 600], [0, 200], [0, 0], [1000, 0], [1000, 1000], [0, 1000], [0, 900])));
    expect(after.toGoM).toBeCloseTo(300, -1);
    expect(after.returnM).toBeCloseTo(300, -1);
  });
  it("counts them the same way for someone going round the other way", () => {
    const before = last(walk(trail, path([1000, 0], [500, 0])));
    expect(before.returnM).toBeCloseTo((before.toGoM as number) + 200, 0);
    const after = last(walk(trail, path([1000, 0], [0, 0], [0, 200], [0, 1000], [500, 1000])));
    expect(after.returnM).toBeCloseTo(after.toGoM as number, 0);
  });
});

it("knows the far end of a one-way trail, and only that", () => {
  expect(last(walk(oneWay, path([0, 0], [0, 1990]))).atEnd).toBe(true);
  expect(last(walk(oneWay, path([0, 2000], [0, 10]))).atEnd).toBe(true);
  expect(last(walk(oneWay, path([0, 0], [0, 1900]))).atEnd).toBe(false);
  expect(last(walk(oneWay, path([0, 0], [0, 2000], [0, 1900]))).atEnd).toBe(false);
  expect(walk(oneWay, path([0, 2000], [0, 1900]))[0]?.atEnd).toBe(false);
  expect(last(walk(loop, path([0, 0], [0, 1000], [1000, 1000], [1000, 0], [0, 0]))).atEnd).toBe(false);
});

describe("being back where the recording started", () => {
  /** As the recorder keeps it: worked out with each fix, from the one before. */
  const back = (trail: FollowTrail, fixes: Position[], o: { start?: Position; accuracy?: number } = {}) => {
    let s: Following | undefined, was = false;
    return fixes.map((p) => {
      s = follow(s, p, o.accuracy ?? 5, trail).following;
      was = beenBack(was, s, trail, p, o.accuracy ?? 5, o.start ?? (fixes[0] as Position));
      return was;
    });
  };
  const wideCorners: [number, number][] = [[0, 0], [1000, 0], [1000, 1000], [0, 1000], [0, 200]];
  const wide = trailOf(wideCorners, "loop");
  it("comes with the finish, on a loop that ends where it started", () => {
    const all = back(loop, path([0, 0], [0, 1000], [1000, 1000], [1000, 0], [0, 0]));
    expect(all.slice(0, -20)).not.toContain(true);
    expect(last(all)).toBe(true);
  });
  it("waits for the walk from the finish to the start, then stays on the way to the car", () => {
    expect(last(back(wide, path(...wideCorners)))).toBe(false);
    expect(last(back(wide, path(...wideCorners, [0, 60])))).toBe(false);
    expect(last(back(wide, path(...wideCorners, [0, 40])))).toBe(true);
    expect(last(back(wide, path(...wideCorners, [0, 0], [-300, 0])))).toBe(true);
  });
  it("is measured to where the recording started, not where the trail does", () => {
    const start = at(-300, 0), round = path([0, 0], [0, 1000], [1000, 1000], [1000, 0], [0, 0]);
    expect(last(back(loop, round, { start }))).toBe(false);
    expect(last(back(loop, [...round, ...path([0, 0], [-300, 0])], { start }))).toBe(true);
  });
  it("comes when they've turned back and got there, and goes when they head out again", () => {
    expect(last(back(oneWay, path([0, 0], [0, 800], [0, 100])))).toBe(false);
    expect(last(back(oneWay, path([0, 0], [0, 800], [0, 0])))).toBe(true);
    expect(last(back(oneWay, path([0, 0], [0, 800], [0, 0], [0, 300])))).toBe(false);
  });
  it("goes when they carry on past where they joined, to the other end", () => {
    expect(last(back(oneWay, path([0, 1000], [0, 1500], [0, 1000])))).toBe(true);
    expect(last(back(oneWay, path([0, 1000], [0, 1500], [0, 960])))).toBe(true);
    expect(last(back(oneWay, path([0, 1000], [0, 1500], [0, 700])))).toBe(false);
  });
  it("isn't for passing near the start with more of the trail to go", () => {
    // A hairpin: 700 m along, the trail comes back to 40 m from where it began.
    const hairpin = trailOf([[0, 0], [0, 350], [40, 350], [40, 0], [900, 0]], "one-way");
    expect(back(hairpin, path([0, 0], [0, 350], [40, 350], [40, 0], [900, 0]))).not.toContain(true);
    const turned = back(hairpin, path([0, 0], [0, 350], [40, 350], [40, 0], [300, 0], [40, 0]));
    expect(turned).not.toContain(true);
  });
  it("comes at the far end of a one-way trail that ends where it began", () => {
    const ring = trailOf([[0, 0], [0, 500], [500, 500], [500, 0], [20, 0]], "one-way");
    expect(last(back(ring, path([0, 0], [0, 500], [500, 500], [500, 0], [20, 0])))).toBe(true);
  });
  it("needs a fix good enough to count", () => {
    const s = last(walk(wide, path(...wideCorners))).s;
    expect(beenBack(false, s, wide, at(0, 0), 60, at(0, 0))).toBe(false);
    expect(beenBack(false, s, wide, at(0, 0), 50, at(0, 0))).toBe(true);
    expect(beenBack(false, undefined, wide, at(0, 0), 5, at(0, 0))).toBe(false);
  });
});
