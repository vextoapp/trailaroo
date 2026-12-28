import { describe, expect, it } from "vitest";
import trailFile from "../data/trails.json";
import { distanceM, lineLengthM, multiLineLengthM, nearestOnLines, type Position } from "../src/geo";
import { bearingDeg, type FollowTrail, followTrailOf, inBreak, nearestOnTrail, OFF_ROUTE, type OffRoute, offRoute, progress, repairer, repairLine, sunset, timeToGoS, toDms } from "../src/navigation";
import type { Gap } from "../src/recording";
import { trailSchema } from "../src/trail";

/** A position `east` and `north` metres from a point near Canberra, on the same sphere as geo.ts. */
const M_PER_DEG = (Math.PI / 180) * 6_371_008.8;
const at = (east: number, north: number): Position => [149 + east / (M_PER_DEG * Math.cos((35 * Math.PI) / 180)), -35 + north / M_PER_DEG];
const trailOf = (lines: Position[][], o: Partial<FollowTrail> = {}): FollowTrail => ({
  slug: "t", name: "T", lines, lengthM: multiLineLengthM(lines), routeType: "one-way", start: lines[0]?.[0] ?? at(0, 0), ...o,
});
/** Repeatable random numbers in [0, 1) (mulberry32), so a failing run can be replayed. */
const seeded = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
};
/** Walk the positions in order, feeding each atM back in, and return every result. */
const walk = (trail: FollowTrail, path: Position[], last: number | null = null) =>
  path.map((p) => {
    const r = progress(p, trail, last);
    last = r.atM;
    return r;
  });
const range = (from: number, to: number, step = 1) => Array.from({ length: Math.floor(Math.abs(to - from) / step) + 1 }, (_, i) => from + Math.sign(to - from) * i * step);
/** A line up to 1 km north and back, `side` metres to the east on the way back, with a vertex every 50 m. */
const outAndBack = (side: number) => trailOf([[...range(0, 1000, 50).map((n) => at(0, n)), ...range(1000, 0, 50).map((n) => at(side, n))]]);
/** A 1 km square loop from (0, 0): north, east, south, west. */
const square = trailOf([[at(0, 0), at(0, 250), at(250, 250), at(250, 0), at(0, 0)]], { routeType: "loop" });
const bigSquare = trailOf([[at(0, 0), at(0, 1000), at(1000, 1000), at(1000, 0), at(0, 0)]], { routeType: "loop" });

describe("nearestOnLines with a window", () => {
  const lines = [[at(0, 0), at(0, 1000)], [at(5, 1000), at(5, 0)]];
  it("only looks at the part of the route inside the window", () => {
    expect(nearestOnLines(at(0, 400), lines)).toEqual({ distM: 0, atM: 400 });
    expect(nearestOnLines(at(0, 400), lines, { fromM: 1100, toM: 1900 })).toEqual({ distM: 5, atM: 1600 });
  });
  it("stops at the window's edges, even inside a segment", () => {
    expect(nearestOnLines(at(0, 400), lines, { fromM: 500, toM: 700 })).toEqual({ distM: 100, atM: 500 });
    expect(nearestOnLines(at(0, 400), lines, { fromM: -300, toM: 250 })).toEqual({ distM: 150, atM: 250 });
  });
  it("finds nothing when the window is past the end", () => {
    expect(nearestOnLines(at(0, 400), lines, { fromM: 3000, toM: 3500 }).distM).toBe(Infinity);
  });
});

describe("progress", () => {
  it("gives distance done, to go and off the trail", () => {
    const r = progress(at(30, 400), trailOf([[at(0, 0), at(0, 1000)]]), 390);
    expect(r.atM).toBeCloseTo(400, 0);
    expect(r.doneM).toBe(r.atM);
    expect(r.toGoM).toBeCloseTo(600, 0);
    expect(r.offM).toBeCloseTo(30, 0);
  });
  it("lets a hiker walk back the way they came on a one-way trail", () => {
    const r = walk(trailOf([[at(0, 0), at(0, 1000)]]), [...range(0, 800), ...range(799, 100)].map((n) => at(0, n)));
    expect(r[800]?.atM).toBeCloseTo(800, 0);
    expect(r.at(-1)?.atM).toBeCloseTo(100, 0);
  });

  it("follows an out-and-back trail without jumping to the other leg", () => {
    const trail = outAndBack(5);
    const out = walk(trail, range(0, 1000).map((n) => at(0, n)));
    for (const [n, r] of out.entries()) expect(Math.abs(r.atM - n)).toBeLessThan(6);
    const back = walk(trail, range(1000, 0).map((n) => at(5, n)), out.at(-1)?.atM);
    for (const [i, r] of back.entries()) expect(Math.abs(r.atM - (1005 + i))).toBeLessThan(6);
    expect(back.at(-1)?.toGoM).toBeCloseTo(0, 0);
  });
  it("follows an out-and-back trail whose legs are the same line", () => {
    const r = walk(outAndBack(0), [...range(0, 1000), ...range(999, 0)].map((n) => at(0, n)));
    for (const [i, x] of r.entries()) expect(Math.abs(x.atM - i)).toBeLessThan(1);
  });
  it("takes the way back when the hiker turns round just short of the mapped end", () => {
    const r = walk(outAndBack(0), [...range(0, 985), ...range(984, 0)].map((n) => at(0, n)));
    expect(r.at(-1)?.atM).toBeCloseTo(2000, 0);
  });
  it.each([
    { side: 0, drift: 0 }, { side: 5, drift: 0 }, { side: 0, drift: 0.95 }, { side: 5, drift: 0.95 },
  ])("stays on the right leg with GPS noise, legs $side m apart, drift $drift", ({ side, drift }) => {
    const trail = outAndBack(side);
    for (let seed = 1; seed <= 100; seed++) {
      const rnd = seeded(seed);
      // About 4 m standard deviation each way. With drift, each error carries over to the next fix, as a phone's does.
      const wobble = () => {
        let e = 0;
        return () => (e = drift * e + (rnd() + rnd() + rnd() - 1.5) * 8 * Math.sqrt(1 - drift ** 2));
      };
      const east = wobble(), north = wobble();
      const path = [...range(0, 1000, 5).map((n) => at(east(), n + north())), ...range(1000, 0, 5).map((n) => at(side + east(), n + north()))];
      for (const [i, r] of walk(trail, path).entries()) {
        const truth = i <= 200 ? i * 5 : (i - 1) * 5 + side;
        // Close to the turnaround either leg fits, so only the size of the error is held there.
        expect(Math.abs(r.atM - truth), `seed ${seed}, fix ${i}`).toBeLessThan(Math.abs(truth - 1000) < 60 ? 80 : 20);
      }
    }
  });

  it("follows a loop past its start", () => {
    const { lengthM } = bigSquare;
    const r = walk(bigSquare, [...range(0, 1000).map((n) => at(0, n)), ...range(1, 1000).map((e) => at(e, 1000)), ...range(999, 0).map((n) => at(1000, n)), ...range(999, 0).map((e) => at(e, 0))]);
    for (const [i, x] of r.entries()) expect(Math.abs(x.atM - i)).toBeLessThan(2);
    expect(r.at(-1)?.atM).toBeCloseTo(lengthM, 0);
    expect(r.at(-1)?.toGoM).toBeCloseTo(0, 0);
  });
  it("starts a loop at its start, not its end", () => {
    // Exactly on it, and with the first fix 15 m along the last leg.
    for (const loop of [square, bigSquare]) for (const p of [at(0, 0), at(3, -4), at(15, 0)]) expect(progress(p, loop, null).atM).toBeLessThan(1);
    expect(progress(at(0, 20), bigSquare, null).atM).toBeCloseTo(20, 0);
  });
  it("starts on the way out when both legs of an out-and-back are as near", () => {
    expect(progress(at(0, 400), outAndBack(0), null).atM).toBeCloseTo(400, 0);
    expect(progress(at(5, 400), outAndBack(5), null).atM).toBeCloseTo(400, 0);
  });
  it("joins a trail part way along", () => {
    expect(progress(at(1000, 500), bigSquare, null).atM).toBeCloseTo(2500, 0);
  });

  it("finds the hiker again after a shortcut or a long gap", () => {
    // Last seen 200 m up the first side; next seen on the third side, 2,300 m further on.
    expect(progress(at(1000, 500), bigSquare, 200).atM).toBeCloseTo(2500, 0);
    // Walking a loop the other way round leaves the start at once.
    const r = walk(bigSquare, range(0, 200).map((e) => at(e, 0)));
    expect(r.at(-1)?.atM).toBeCloseTo(3800, 0);
  });
  it("isn't pulled to a far bend when the hiker is just past the window", () => {
    // 510 m on along a straight; the only closest pass inside the window is the bend behind, 460 m away.
    const trail = trailOf([[at(-200, 50), at(0, 50), at(0, 2000)]]);
    expect(progress(at(0, 460), trail, 100).atM).toBeCloseTo(600, 0);
  });
  it("compares exact distances with the 25 m limit", () => {
    // 25.4 m from the part in the window (25 when rounded), and right on a later leg outside it.
    const trail = trailOf([[at(0, 0), at(0, 1000), at(25.4, 1000), at(25.4, 0)]]);
    expect(progress(at(25.4, 200), trail, 200).atM).toBeCloseTo(1825.4, 0);
    expect(progress(at(24.6, 200), trail, 200).atM).toBeCloseTo(200, 0);
  });
  it("keeps its place while the hiker is off the trail everywhere", () => {
    const r = progress(at(-60, 300), bigSquare, 290);
    expect(r.atM).toBeCloseTo(300, 0);
    expect(r.offM).toBeCloseTo(60, 0);
    // Nearest to the far side, but more than 25 m from it: not a match, so no jump out of the window.
    expect(progress(at(900, 500), bigSquare, 200).atM).toBeLessThanOrEqual(701);
  });

  it("scales to the trail's own length when the display line is shorter", () => {
    const line = [at(0, 0), at(0, 1000)];
    const trail = trailOf([line], { lengthM: 1100 });
    const r = walk(trail, range(0, 1000).map((n) => at(0, n)));
    for (const x of r) expect(x.doneM + x.toGoM).toBeCloseTo(1100, 6);
    expect(r[500]?.atM).toBeCloseTo(550, 0);
    expect(r.at(-1)?.doneM).toBeCloseTo(1100, 6);
    expect(r.at(-1)?.toGoM).toBeCloseTo(0, 6);
  });
  it("counts across pieces, repeated points and single-point pieces", () => {
    const trail = trailOf([[at(0, 0), at(0, 200), at(0, 200), at(0, 500)], [at(0, 510)], [at(0, 520), at(0, 1000)]]);
    const r = walk(trail, range(0, 1000).map((n) => at(0, n)));
    expect(r[200]?.atM).toBeCloseTo(200, 0);
    expect(r[700]?.atM).toBeCloseTo(680, 0);
    expect(r.at(-1)?.toGoM).toBeCloseTo(0, 0);
  });
  it("measures to the start when the trail has no usable line", () => {
    for (const lines of [[], [[]], [[at(0, 0)]], [[at(0, 0), at(0, 0)]]]) {
      const r = progress(at(0, 40), trailOf(lines, { lengthM: 500 }), null);
      expect(r).toMatchObject({ atM: 0, doneM: 0, toGoM: 500 });
      expect(r.offM).toBeCloseTo(40, 0);
    }
  });
});

describe("offRoute", () => {
  const start: OffRoute = { off: false, streak: 0 };
  it("raises the alert by 30 m when walking straight off the trail", () => {
    const trail = trailOf([[at(0, 0), at(0, 1000)]]);
    let s = start, last: number | null = 500, firedAt: number | null = null;
    for (const e of range(0, 60)) {
      const r = progress(at(e, 500), trail, last);
      last = r.atM;
      s = offRoute(s, r.offM, 5);
      if (s.off && firedAt === null) firedAt = r.offM;
    }
    expect(firedAt).toBeGreaterThan(OFF_ROUTE.triggerM);
    expect(firedAt).toBeLessThanOrEqual(30);
  });
  it("never fires on GPS wobble of ±15 m", () => {
    const trail = trailOf([[at(0, 0), at(0, 10_000)]]);
    const rnd = seeded(7);
    let s = start, last: number | null = null;
    for (const n of range(1, 10_000)) {
      const r = progress(at(rnd() * 30 - 15, n), trail, last);
      last = r.atM;
      s = offRoute(s, r.offM, 10);
      expect(s.off).toBe(false);
    }
  });
  it("ignores fixes with poor accuracy that could still be on the trail", () => {
    expect(offRoute(offRoute(start, 50, 30), 50, 30)).toEqual(start);
    // One neither counts towards the streak nor breaks it.
    expect(offRoute(offRoute(offRoute(start, 60, 20), 5, 30), 60, 20).off).toBe(true);
    expect(offRoute({ off: true, streak: 2 }, 5, 21).off).toBe(true);
  });
  it("counts a poor fix that is further off than its accuracy can explain", () => {
    expect(offRoute(start, 55, 30)).toBe(start); // could be 25 m off
    const one = offRoute(start, 56, 30);
    expect(one).toEqual({ off: false, streak: 1 });
    expect(offRoute(one, 60, 30).off).toBe(true);
    expect(offRoute(one, 600, 1500)).toBe(one);
  });
  it("never counts a position accurate to worse than 50 m, as from phone masts, however far off it is", () => {
    expect(offRoute(offRoute(start, 2000, 1000), 2000, 1000)).toBe(start);
    expect(offRoute(start, 2000, 50).streak).toBe(1);
    expect(offRoute(start, 2000, 51)).toBe(start);
  });
  it("needs two fixes in a row past 25 m", () => {
    const one = offRoute(start, 26, 5);
    expect(one).toEqual({ off: false, streak: 1 });
    expect(offRoute(one, 25, 5)).toEqual(start);
    expect(offRoute(one, 26, 5).off).toBe(true);
  });
  it("clears when back within 15 m", () => {
    const off = offRoute(offRoute(start, 40, 5), 40, 5);
    expect(offRoute(off, 16, 5)).toEqual({ off: true, streak: 0 });
    expect(offRoute(off, 15, 5)).toEqual(start);
  });
});

describe("inBreak", () => {
  // Two pieces running east, 200 m apart, and a third 40 m after the second.
  const m = (east: number, north = 0): Position => [149 + east / (111_195 * Math.cos((35 * Math.PI) / 180)), -35 + north / 111_195];
  const trail = { slug: "t", name: "T", lines: [[m(0), m(500)], [m(700), m(1200)], [m(1240), m(1700)]], lengthM: 1460, routeType: "one-way" as const, start: m(0) };
  it("is true from either end of a break, for its length and 100 m more", () => {
    expect(inBreak(m(490), m(600), trail)).toBe(true);
    expect(inBreak(m(710), m(600), trail)).toBe(true);
    expect(inBreak(m(490), m(500, 295), trail)).toBe(true);
    expect(inBreak(m(490), m(500, 305), trail)).toBe(false);
  });
  it("is false at an end where another piece carries on: the pieces are only stored out of order", () => {
    // The third piece starts 200 m past the first one's end, and the second, stored between them, starts 20 m from that end.
    const joined = { ...trail, lines: [[m(0), m(500)], [m(1000, 300), m(500, 300), m(500, 20)], [m(1700), m(2200)]] };
    expect(inBreak(m(490), m(560), joined)).toBe(false);
    // The far side of the same break is still a real end.
    expect(inBreak(m(1700), m(1600), joined)).toBe(true);
    // An end that meets the middle of another piece is joined to it too.
    const crossed = { ...trail, lines: [[m(0), m(500)], [m(700), m(1200)], [m(500, -300), m(500, 300)]] };
    expect(inBreak(m(490), m(560), crossed)).toBe(false);
  });
  it("holds for at most 600 m, however long the break", () => {
    const long = { ...trail, lines: [[m(0), m(500)], [m(5500), m(6000)]] };
    expect(inBreak(m(500), m(1090), long)).toBe(true);
    expect(inBreak(m(500), m(1110), long)).toBe(false);
  });
  it("is false when they left the trail anywhere else: mid-piece, at its start or finish, or at a break of up to 50 m", () => {
    expect(inBreak(m(440), m(440, 60), trail)).toBe(false);
    expect(inBreak(m(0), m(-60), trail)).toBe(false);
    expect(inBreak(m(1700), m(1760), trail)).toBe(false);
    expect(inBreak(m(1200), m(1220, 60), trail)).toBe(false);
  });
  it("is false at the tip of a dead-end branch, or where a trail with one finishes: nothing is missing there", () => {
    // The branch leaves from halfway along, so its start is stored 500 m from the main piece's end.
    const branch = { ...trail, lines: [[m(0), m(1000)], [m(500), m(500, 300)]] };
    expect(inBreak(m(990), m(1060), branch)).toBe(false);
    const tipFirst = { ...trail, lines: [[m(0), m(1000)], [m(500, 300), m(500)]] };
    expect(inBreak(m(500, 290), m(500, 360), tipFirst)).toBe(false);
    // The way back from a short branch is less than 100 m, but it's mapped.
    const short = { ...trail, lines: [[m(500), m(500, 80)], [m(480), m(1000)]] };
    expect(inBreak(m(500, 80), m(500, 140), short)).toBe(false);
  });
  it("holds at the gap between two groups of pieces, wherever the pieces are in the list", () => {
    // A side branch is stored between the two pieces either side of a 500 m gap.
    const between = { ...trail, lines: [[m(0), m(500)], [m(300, 200), m(300)], [m(1000), m(1500)]] };
    expect(inBreak(m(490), m(1090), between)).toBe(true);
    expect(inBreak(m(1010), m(410), between)).toBe(true);
    expect(inBreak(m(300, 190), m(300, 260), between)).toBe(false);
  });
  it("doesn't hold at a trailhead because a gap opens partway along its piece", () => {
    const partway = { ...trail, lines: [[m(0), m(1000)], [m(500, 60), m(500, 500)]] };
    expect(inBreak(m(500, 70), m(500, 30), partway)).toBe(true);
    expect(inBreak(m(0), m(-60), partway)).toBe(false);
  });
  it("is false when the pieces cross or touch partway along: they're joined there, however far off their ends are", () => {
    const crossing = { ...trail, lines: [[m(0), m(500), m(1000)], [m(500, -500), m(500), m(500, 500)]] };
    expect(inBreak(m(10), m(-60), crossing)).toBe(false);
    // The point they share can be simplified away, which leaves no point of either near the crossing.
    const simplified = { ...trail, lines: [[m(0), m(1000)], [m(500, -500), m(500, 500)]] };
    expect(inBreak(m(10), m(-60), simplified)).toBe(false);
    const touching = { ...trail, lines: [[m(0), m(1000)], [m(0, 500), m(500, 5), m(1000, 500)]] };
    expect(inBreak(m(10), m(-60), touching)).toBe(false);
  });
  it("holds at a break of up to 100 m that neither end joins, though the pieces meet elsewhere", () => {
    const ring = (gapM: number) => ({ ...trail, lines: [[m(0), m(500)], [m(500 + gapM), m(500 + gapM, 300), m(0, 300), m(0, 20)]] });
    expect(inBreak(m(490), m(540), ring(80))).toBe(true);
    expect(inBreak(m(580), m(540), ring(80))).toBe(true);
    // A longer one looks the same as two dead ends, where a real wrong turn would be told late.
    expect(inBreak(m(490), m(540), ring(150))).toBe(false);
  });
  it("on the region's trails, holds at a real gap and not at a side branch", () => {
    const real = (slug: string) => followTrailOf(trailSchema.parse(trailFile.trails.find((t) => t.slug === slug)));
    const north = ([lon, lat]: Position, n: number): Position => [lon, lat + n / 111_195];
    const heldAt = (t: FollowTrail) => t.lines.flatMap((l) => [l[0] as Position, l.at(-1) as Position]).filter((p) => inBreak(p, north(p, 60), t));
    const murramarang = real("murramarang-south-coast-walk-2702047");
    expect(heldAt(murramarang)).toEqual([murramarang.lines[0]?.at(-1), murramarang.lines[1]?.[0]]);
    expect(heldAt(real("heritage-walk-trail-19539304"))).toEqual([]);
  });
});

describe("timeToGoS", () => {
  it("uses the pace so far, once 200 m are done", () => {
    expect(timeToGoS(3000, 199, 199)).toBeNull();
    expect(timeToGoS(3000, 240, 200)).toBe(3600);
    expect(timeToGoS(0, 240, 200)).toBe(0);
  });
  it("says nothing without moving time", () => expect(timeToGoS(3000, 0, 500)).toBeNull());
});

describe("sunset", () => {
  const canberra: Position = [149 + 8 / 60, -(35 + 17 / 60)];
  const minutesFrom = (d: Date | null, iso: string) => Math.abs((d?.getTime() ?? NaN) - Date.parse(iso)) / 60_000;
  // Geoscience Australia's calculator, https://geodesyapps.ga.gov.au/sunrise, for 35°17′ S 149°08′ E (read 22 Dec 2026).
  it("puts sunset in Canberra on 21 June within 2 minutes of 4:58 pm AEST", () => {
    expect(minutesFrom(sunset(new Date("2026-06-21T09:00:00+10:00"), canberra), "2026-06-21T16:58:00+10:00")).toBeLessThanOrEqual(2);
  });
  it("puts sunset in Canberra on 21 December within 2 minutes of 8:17 pm AEDT", () => {
    expect(minutesFrom(sunset(new Date("2026-12-21T09:00:00+11:00"), canberra), "2026-12-21T20:17:00+11:00")).toBeLessThanOrEqual(2);
  });
  it("gives the same day's sunset from early morning to late evening", () => {
    for (const time of ["01:00", "06:00", "10:30", "16:00", "23:00"]) {
      expect(minutesFrom(sunset(new Date(`2026-06-21T${time}:00+10:00`), canberra), "2026-06-21T16:58:00+10:00")).toBeLessThanOrEqual(2);
    }
  });
  it("is null when the sun doesn't set, or doesn't rise", () => {
    const svalbard: Position = [15.6, 78.2];
    expect(sunset(new Date("2026-06-21T12:00:00Z"), svalbard)).toBeNull();
    expect(sunset(new Date("2026-12-21T12:00:00Z"), svalbard)).toBeNull();
  });
});

describe("bearingDeg", () => {
  it("is 0 for north and goes clockwise", () => {
    expect(bearingDeg(at(0, 0), at(0, 100))).toBeCloseTo(0, 1);
    expect(bearingDeg(at(0, 0), at(100, 0))).toBeCloseTo(90, 1);
    expect(bearingDeg(at(0, 0), at(0, -100))).toBeCloseTo(180, 1);
    expect(bearingDeg(at(0, 0), at(-100, 0))).toBeCloseTo(270, 1);
  });
});

describe("nearestOnTrail", () => {
  it("gives the nearest point, inside a segment or at an end", () => {
    const trail = trailOf([[at(0, 0), at(0, 1000)], [at(500, 0), at(500, 1000)]]);
    expect(distanceM(nearestOnTrail(at(40, 333), trail), at(0, 333))).toBeLessThan(0.1);
    expect(distanceM(nearestOnTrail(at(460, 333), trail), at(500, 333))).toBeLessThan(0.1);
    expect(distanceM(nearestOnTrail(at(-30, -40), trail), at(0, 0))).toBeLessThan(0.1);
  });
  it("gives a corner when that is nearest, from any side and with repeated points", () => {
    const corner = at(3, 304);
    const trail = trailOf([[at(0, 0), corner, corner, at(-290, 17)]]);
    for (const d of range(0, 40)) for (const e of [-0.3, 0, 0.3]) {
      expect(distanceM(nearestOnTrail(at(3 + d * e, 304 + d), trail), corner)).toBeLessThan(0.1);
    }
  });
  it("is the start when the trail has no usable line", () => {
    expect(nearestOnTrail(at(0, 40), trailOf([], { start: at(1, 2) }))).toEqual(at(1, 2));
  });
});

it("takes what following needs from a trail, and treats one of unknown shape as one-way", () => {
  const line = [at(0, 0), at(0, 100)];
  const trail = { slug: "a", name: "A", lines: [line], lengthM: 100, start: line[0] as Position, park: "P" };
  expect(followTrailOf(trail)).toEqual({ slug: "a", name: "A", lines: [line], lengthM: 100, start: line[0], routeType: "one-way" });
  expect(followTrailOf({ ...trail, stats: { routeType: "loop" as const } }).routeType).toBe("loop");
});

describe("repairLine", () => {
  const gap = (fromAt: Position, toAt: Position): Gap => ({ from: 0, to: 300_000, fromAt, toAt });
  const bend = trailOf([[at(0, 0), at(0, 300), at(300, 300)]]);
  it("repairs a gap along the trail only when both ends are within 50 m", () => {
    const r = repairLine(gap(at(40, 100), at(200, 340)), "trail", bend);
    expect(r?.addedM).toBeCloseTo(400, 0);
    expect(r?.line).toHaveLength(3);
    expect(distanceM(r?.line[0] as Position, at(0, 100))).toBeLessThan(0.1);
    expect(r?.line[1]).toEqual(at(0, 300));
    expect(distanceM(r?.line[2] as Position, at(200, 300))).toBeLessThan(0.1);
    expect(repairLine(gap(at(-51, 100), at(200, 300)), "trail", bend)).toBeNull();
    expect(repairLine(gap(at(0, 100), at(200, 351)), "trail", bend)).toBeNull();
  });
  it("runs backwards along the trail when the hiker did", () => {
    const r = repairLine(gap(at(200, 300), at(0, 100)), "trail", bend);
    expect(r?.addedM).toBeCloseTo(400, 0);
    expect(distanceM(r?.line[0] as Position, at(200, 300))).toBeLessThan(0.1);
  });
  it("crosses from one piece of the trail to the next", () => {
    const r = repairLine(gap(at(0, 100), at(0, 400)), "trail", trailOf([[at(0, 0), at(0, 200)], [at(0, 220), at(0, 500)]]));
    expect(r?.line).toHaveLength(4);
    expect(r?.addedM).toBeCloseTo(300, 0);
  });
  it("takes the shortest way when legs overlap, so it never adds a trip to the far end", () => {
    expect(repairLine(gap(at(0, 300), at(5, 500)), "trail", outAndBack(5))?.addedM).toBeCloseTo(200, 0);
  });
  it("goes through a loop's start, in either direction", () => {
    const before = at(50, 0), after = at(0, 50); // 50 m before the finish, 50 m after the start
    for (const [from, to] of [[before, after], [after, before]] as const) {
      const r = repairLine(gap(from, to), "trail", bigSquare);
      expect(r?.addedM).toBeCloseTo(100, 0);
      expect(distanceM(r?.line[0] as Position, from)).toBeLessThan(0.1);
      expect(distanceM(r?.line.at(-1) as Position, to)).toBeLessThan(0.1);
      expect(r?.line.some((p) => distanceM(p, at(0, 0)) < 0.1)).toBe(true);
    }
    // Still the direct way when that is shorter.
    expect(repairLine(gap(at(0, 500), at(500, 1000)), "trail", bigSquare)?.addedM).toBeCloseTo(1000, 0);
  });
  it("goes through a loop's start when it finishes at the other corner of the car park, but not across a wide one", () => {
    const loop = (short: number) => trailOf([[at(0, 0), at(0, 1000), at(1000, 1000), at(1000, 0), at(short, 0)]], { routeType: "loop" });
    expect(repairLine(gap(at(150, 0), at(0, 50)), "trail", loop(80))?.addedM).toBeCloseTo(200, 0);
    expect(repairLine(gap(at(250, 0), at(0, 50)), "trail", loop(200))).toBeNull();
  });
  it("never joins the ends of a trail that isn't a loop", () => {
    const horseshoe = trailOf([[at(0, 0), at(0, 1000), at(400, 1000), at(400, 0)]]);
    expect(repairLine(gap(at(0, 100), at(400, 100)), "trail", horseshoe)?.addedM).toBeCloseTo(2200, 0);
    // Nor when they're close together: only a loop's ends are known to meet.
    for (const apart of [90, 150]) {
      const u = trailOf([[at(0, 0), at(0, 1000), at(apart, 1000), at(apart, 0)]]);
      expect(repairLine(gap(at(0, 100), at(apart, 100)), "trail", u)?.addedM).toBeCloseTo(1800 + apart, 0);
    }
  });
  it("is null across a large break between pieces, but still repairs a small one or a gap inside one piece", () => {
    const pieces = (breakM: number) => trailOf([[at(0, 0), at(0, 200)], [at(0, 200 + breakM), at(0, 400 + breakM)]]);
    expect(repairLine(gap(at(0, 190), at(0, 3210)), "trail", pieces(3000))).toBeNull();
    expect(repairLine(gap(at(0, 3210), at(0, 190)), "trail", pieces(3000))).toBeNull();
    expect(repairLine(gap(at(0, 190), at(0, 300)), "trail", pieces(90))?.addedM).toBeCloseTo(110, 0);
    expect(repairLine(gap(at(0, 50), at(0, 150)), "trail", pieces(3000))?.addedM).toBeCloseTo(100, 0);
  });
  it("crosses the junction of a loop on a stem, not the whole loop", () => {
    // mackays-walk's shape: an 877 m stem, then a 4,400 m loop back to the junction.
    const lollipop = trailOf([[at(0, -877), at(0, 0), at(-1100, 0), at(-1100, 1100), at(0, 1100), at(0, 0)]]);
    const from = at(-20, 0), to = at(0, 21);
    for (const g of [gap(from, to), gap(to, from)]) {
      const r = repairLine(g, "trail", lollipop);
      expect(r?.addedM).toBeCloseTo(41, 0);
      expect(r?.addedM).toBeCloseTo(lineLengthM(r?.line ?? []), 6);
      expect(r?.line.some((p) => distanceM(p, at(0, 0)) < 0.1)).toBe(true);
    }
    // From the stem onto the end of the loop.
    expect(repairLine(gap(at(0, -100), at(0, 200)), "trail", lollipop)?.addedM).toBeCloseTo(300, 0);
  });
  it("turns off where the trail crosses itself mid-segment", () => {
    const crossing = trailOf([[at(0, 0), at(0, 1000), at(500, 1000), at(500, 503), at(-500, 503)]]);
    const r = repairLine(gap(at(0, 400), at(-100, 503)), "trail", crossing);
    expect(Math.abs((r?.addedM ?? NaN) - 203)).toBeLessThan(6);
    // It keeps to the trail: up to the crossing, then along the other leg.
    for (const p of r?.line ?? []) expect(progress(p, crossing, null).offM).toBeLessThan(0.1);
    expect(r?.line.length).toBeLessThan(6);
  });
  it("steps across to a leg within 10 m, but not to one further away", () => {
    // The second leg runs on 400 m past the start, so this isn't a loop.
    const legs = (apart: number) => trailOf([[at(0, 0), at(0, 1000), at(apart, 1000), at(apart, -400)]]);
    const across = (apart: number) => repairLine(gap(at(-30, 300), at(apart + 30, 500)), "trail", legs(apart))?.addedM;
    expect(across(9)).toBeLessThan(215);
    expect(across(12)).toBeCloseTo(1212, 0);
  });
  it("doesn't cut the corners of a winding trail", () => {
    const zigzag = trailOf([range(0, 400, 8).map((n, k) => at(k % 2 ? 6 : 0, n))]);
    const whole = multiLineLengthM(zigzag.lines);
    expect(repairLine(gap(at(0, 0), at(0, 400)), "trail", zigzag)?.addedM).toBeCloseTo(whole, 0);
    // Nor when it comes back over the same line.
    const there = zigzag.lines[0] as Position[];
    const back = trailOf([[...there, ...[...there].reverse()]]);
    expect(repairLine(gap(at(0, 0), at(0, 400)), "trail", back)?.addedM).toBeCloseTo(whole, 0);
  });
  it("is null when the short way crosses a wide break, even if a longer mapped way goes round", () => {
    // A 150 m break in a straight, and a 1,350 m way round it that starts and ends on the two pieces.
    const trail = trailOf([[at(0, -900), at(0, 0)], [at(0, 150), at(0, 500)], [at(0, 500), at(600, 500), at(600, -100), at(0, -100)]]);
    expect(repairLine(gap(at(0, -20), at(0, 170)), "trail", trail)).toBeNull();
    // Away from the break, the way round is the short way.
    expect(repairLine(gap(at(0, 480), at(300, 500)), "trail", trail)?.addedM).toBeCloseTo(320, 0);
  });
  it("counts breaks when it picks the shortest way", () => {
    // From the end of the first piece, the hiker's next point is 130 m on across the 90 m break (only 40 m of it on the
    // trail), or 101 m back along the second piece, which passes 5 m from where they were.
    const trail = trailOf([[at(0, 0), at(0, 100)], [at(90, 100), at(90, 60), at(0, 105), at(-60, 105)]]);
    expect(repairLine(gap(at(0, 100), at(90, 60)), "trail", trail)?.addedM).toBeLessThan(105);
  });
  it("leaves the trail as it was", () => {
    const trail = trailOf([[at(0, 0), at(0, 500)], [at(0, 510), at(500, 510)], [at(500, 500), at(500, 0), at(5, 0)]]);
    const before = structuredClone(trail);
    for (const [from, to] of [[at(100, 510), at(400, 510)], [at(400, 510), at(100, 510)]] as const) repairLine(gap(from, to), "trail", trail);
    expect(trail).toEqual(before);
  });
  it("is null along a trail with no line, or with no trail", () => {
    expect(repairLine(gap(at(0, 0), at(0, 100)), "trail")).toBeNull();
    expect(repairLine(gap(at(0, 0), at(0, 100)), "trail", trailOf([]))).toBeNull();
  });
  it("mends many gaps from one network, each as if it were the only one", () => {
    const trail = trailOf([[at(0, -877), at(0, 0), at(-1100, 0), at(-1100, 1100), at(0, 1100), at(0, 0)]]);
    const repair = repairer(trail);
    const spots = [at(-20, 0), at(0, 21), at(0, -100), at(-1103, 500), at(-1101, 502), at(-500, 1140), at(300, 300)];
    for (const from of spots) for (const to of spots) expect(repair(gap(from, to))).toEqual(repairLine(gap(from, to), "trail", trail));
    expect(repair(gap(at(-20, 0), at(0, 21)))?.addedM).toBeCloseTo(41, 0);
    // Both ends inside one 5 m step of the network.
    expect(repair(gap(at(-1101, 501), at(-1101, 503)))?.addedM).toBeCloseTo(2, 1);
    expect(repair(gap(at(-1101, 503), at(-1101, 501)))?.addedM).toBeCloseTo(2, 1);
  });
  it("joins the ends with a straight line", () => {
    const g = gap(at(0, 0), at(300, 400));
    expect(repairLine(g, "straight")).toEqual({ line: [g.fromAt, g.toAt], addedM: lineLengthM([g.fromAt, g.toAt]) });
  });
});

describe("toDms", () => {
  it("formats degrees, minutes and seconds", () => expect(toDms(-35.2809, 149.13)).toBe("35°16′51″ S 149°07′48″ E"));
  it("carries rounded seconds, and names north and west", () => expect(toDms(35.99999, -0.5)).toBe("36°00′00″ N 0°30′00″ W"));
});
