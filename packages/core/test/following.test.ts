import { describe, expect, it } from "vitest";
import trailFile from "../data/trails.json";
import { type Following, follow, onTrailAt, progressOf, TURN_M } from "../src/following";
import { distanceM, lineLengthM, multiLineLengthM, type Position } from "../src/geo";
import type { FollowTrail } from "../src/navigation";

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
  expect(progressOf(r, loop).toGoM).toBeCloseTo(4000 - 1060, -1);
});

it("leaves the trail as it was", () => {
  const copy = structuredClone(lollipop);
  walk(lollipop, path([0, 0], [0, 1000], [600, 1000], [600, 1600]));
  expect(lollipop).toEqual(copy);
  expect(multiLineLengthM(lollipop.lines)).toBeCloseTo(4400, 0);
});

/** A trail mapped as several pieces. */
const piecesOf = (routeType: FollowTrail["routeType"], ...lines: [number, number][][]): FollowTrail => {
  const mapped = lines.map((l) => l.map(([e, n]) => at(e, n)));
  return { slug: "t", name: "T", lines: mapped, lengthM: multiLineLengthM(mapped), routeType, start: mapped[0]?.[0] as Position };
};

describe("following a trail mapped in pieces", () => {
  const inOrder = piecesOf("one-way", [[0, 0], [0, 1000]], [[0, 1500], [0, 2500]]);
  it("counts to go until a break of more than 100 m is crossed, then stops for good", () => {
    const before = walk(inOrder, path([0, 0], [0, 1000]));
    expect(last(before).toGoM).toBeCloseTo(1000, 0);
    expect(last(before).broken).toBe(false);
    const after = walk(inOrder, [...path([0, 0], [0, 1000]), ...path([0, 1500], [0, 2500], [0, 1500]), ...path([0, 1000], [0, 500])]).slice(before.length);
    for (const r of after) expect(r).toMatchObject({ broken: true, toGoM: null, returnM: null, doneM: null, towards: "end", finished: false });
  });
  it("carries on over a break of up to 100 m", () => {
    const r = last(walk(piecesOf("one-way", [[0, 0], [0, 1000]], [[0, 1090], [0, 2000]]), [...path([0, 0], [0, 1000]), ...path([0, 1090], [0, 1500])]));
    expect(r.broken).toBe(false);
    expect(r.toGoM).toBeCloseTo(500, 0);
  });
  it("stops from the first fix when the pieces are stored out of order", () => {
    // On the ground: 0 to 1000, then 1010 to 2000, then 2010 to 3000.
    const mixed = piecesOf("one-way", [[0, 0], [0, 1000]], [[0, 2010], [0, 3000]], [[0, 1010], [0, 2000]]);
    expect(walk(mixed, path([0, 0], [0, 500]))[0]).toMatchObject({ broken: true, toGoM: null });
    const turned = piecesOf("one-way", [[0, 0], [0, 1000]], [[0, 2500], [0, 1200]]);
    expect(walk(turned, path([0, 0], [0, 500]))[0]).toMatchObject({ broken: true, toGoM: null });
  });
  it("knows how far back the start is only when no break lies between", () => {
    expect(last(walk(inOrder, path([0, 0], [0, 400]))).startM).toBeCloseTo(400, 0);
    const second = last(walk(inOrder, path([0, 2500], [0, 1700])));
    expect(second.toGoM).toBeCloseTo(1200, 0);
    expect(second.startM).toBeNull();
    expect(last(walk(inOrder, [...path([0, 0], [0, 1000]), ...path([0, 1500], [0, 1600])])).startM).toBeNull();
    expect(last(walk(piecesOf("loop", [[0, 0], [0, 1000]], [[500, 1000], [500, 0], [10, 0]]), path([0, 0], [0, 400]))).startM).toBeNull();
  });
});

const joinM = (a: Position[], b: Position[]) => distanceM(last(a), b[0] as Position);
const breakM = (lines: Position[][]) => lines.slice(1).reduce((sum, l, i) => sum + joinM(lines[i] as Position[], l), 0);
/** The pieces in the order and direction they lie on the ground: from each end in turn, always on to the nearest one left. */
function asOnTheGround(lines: Position[][], start: Position): Position[][] {
  let best = lines;
  for (const { l: from, first } of lines.flatMap((l) => [{ l, first: l }, { l, first: l.toReversed() }])) {
    const out = [first];
    let left = lines.filter((l) => l !== from);
    while (left.length) {
      const next = left.flatMap((l) => [{ l, way: l }, { l, way: l.toReversed() }]).reduce((a, b) => (joinM(last(out), b.way) < joinM(last(out), a.way) ? b : a));
      out.push(next.way);
      left = left.filter((l) => l !== next.l);
    }
    if (breakM(out) < breakM(best) - 1) best = out;
  }
  return distanceM(last(last(best)), start) < distanceM(best[0]?.[0] as Position, start) ? best.map((l) => l.toReversed()).reverse() : best;
}

describe("the region's trails with a break of more than 100 m", () => {
  const pieced = (trailFile.trails as unknown as (Omit<FollowTrail, "routeType"> & { stats?: { routeType: FollowTrail["routeType"] } })[])
    .map((t): FollowTrail => ({ ...t, routeType: t.stats?.routeType ?? "one-way" }))
    .filter((t) => t.lines.some((l, i) => i > 0 && joinM(t.lines[i - 1] as Position[], l) > 100));
  /** A fix about every 10 m along the pieces, with how far there really is to go on foot (breaks not counted, as on the panel). */
  const walked = (t: FollowTrail, lines: Position[][]) => {
    const totalM = multiLineLengthM(lines);
    let doneM = 0;
    let s: Following | undefined;
    return lines.flatMap((l) => l.flatMap((b, i) => {
      const a = l[i - 1] ?? b, segM = distanceM(a, b), steps = Math.max(1, Math.ceil(segM / 10));
      return Array.from({ length: i ? steps : 1 }, (_, k) => {
        const f = i ? (k + 1) / steps : 0;
        s = follow(s, [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f], 5, t).following;
        const r = progressOf(s as Following, t);
        const truthM = ((totalM - doneM - segM * f) * t.lengthM) / totalM;
        if (i && k === steps - 1) doneM += segM;
        return { ...r, wrong: r.toGoM !== null && (r.towards === "start" || Math.abs(r.toGoM - truthM) > 500) };
      });
    }));
  };
  it("walked from either end, never says they turned back because of a break, and never counts wrong for long", () => {
    expect(pieced.length).toBeGreaterThan(50);
    const bad: string[] = [];
    for (const t of pieced) {
      const ground = asOnTheGround(t.lines, t.start);
      for (const [way, lines] of [["out", ground], ["back", ground.map((l) => l.toReversed()).reverse()]] as const) {
        const all = walked(t, lines);
        const wrong = all.filter((r) => r.wrong).length / all.length;
        // Not quite never: on Armidale's track the shortest order takes one 60 m piece backwards, which really is turning back.
        const back = all.filter((r) => r.towards === "start").length / all.length;
        if (wrong > 0.05 || back > 0.005) bad.push(`${t.slug} ${way}: wrong ${Math.round(100 * wrong)}%, turned back ${Math.round(100 * back)}%`);
      }
    }
    expect(bad).toEqual([]);
  }, 60_000);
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
