import { distanceM, lineLengthM, nearestOnLines, type Position } from "./geo";
import { type FollowTrail, MAX_BREAK_M, OFF_ROUTE, progress } from "./navigation";

/** How far someone has to go back the other way before they count as having turned round. GPS wobble is well under this. */
export const TURN_M = 60;
/** Joining a one-way trail this close to one of its ends means starting from that end. */
const FROM_END_M = 100;
/** A jump to another part of the trail this soon after joining it means the first match was the wrong one. */
const JUST_JOINED_M = 100;
/** A loop is done this close to where it was joined. */
const FINISH_M = OFF_ROUTE.triggerM;
/** This far from the last place on the trail, that place says nothing about where someone is now. */
const CURRENT_M = 50;

/**
 * Where someone is on the trail they follow, and which way they're going. Kept with the recording, so it survives a
 * reload. People walk trails from the far end, loops the other way round, and turn back early.
 */
export type Following = {
  /** The last good fix on the trail. */
  p: Position;
  /** Metres along the trail as mapped, whichever way they're going. */
  atM: number;
  /** Metres from where they joined the trail: positive the way it's mapped, negative the other way. */
  netM: number;
  /** The furthest `netM` in the direction they're going; going back from it by TURN_M is turning round. */
  peakM: number;
  /** Going against the way the trail is mapped. */
  reversed: boolean;
  /** Which way they're going is known. Until then there's no telling how far is left. */
  clear: boolean;
  /** Turned round, and on the way back to where they joined. */
  back: boolean;
  /** Been all the way round a loop. */
  finished: boolean;
  /**
   * Went over a break in the mapped trail of more than MAX_BREAK_M, or its pieces are stored out of order. From then on
   * nobody can say how much is left, or which way is back. It never goes back to false.
   */
  broken: boolean;
};

/** Whether they're still about where the trail last had them. Poor fixes and pauses leave that place behind. */
export const onTrailAt = (s: Following | undefined, p: Position | undefined): s is Following => !!s && !!p && distanceM(s.p, p) <= CURRENT_M;

const mod = (n: number, m: number) => ((n % m) + m) % m;

/** `progress`, matching legs in the direction of travel, and across a loop's start. `movedM` is along the trail, signed as mapped. */
function step(s: Following, p: Position, trail: FollowTrail): { atM: number; movedM: number } {
  const L = trail.lengthM;
  const lines = s.reversed ? trail.lines.map((l) => l.toReversed()).reverse() : trail.lines;
  const lastM = s.reversed ? L - s.atM : s.atM;
  // Two laps end to end, so the start of a loop is a place like any other.
  const loop = trail.routeType === "loop";
  const fromM = loop && lastM < L / 2 ? lastM + L : lastM;
  const { atM } = progress(p, loop ? { ...trail, lines: [...lines, ...lines], lengthM: 2 * L } : { ...trail, lines }, fromM);
  const movedM = (atM - fromM) * (s.reversed ? -1 : 1);
  return { atM: loop ? mod(s.atM + movedM, L) : s.atM + movedM, movedM };
}

/** Metres of break between each piece and the next. */
const breaksM = (lines: Position[][]) => lines.slice(1).map((l, i) => distanceM(lines[i]?.at(-1) as Position, l[0] as Position));
const drawn = (trail: FollowTrail) => trail.lines.filter((l) => l.length > 1);
const hasWideBreak = (lines: Position[][]) => breaksM(lines).some((m) => m > MAX_BREAK_M);

/**
 * Whether the pieces of a trail are stored in another order or direction than they lie on the ground: going from piece
 * to nearest piece, from any end, leaves less break in total than the stored order does (by more than GPS noise).
 */
function outOfOrder(lines: Position[][]): boolean {
  if (!hasWideBreak(lines)) return false;
  const total = (ms: number[]) => ms.reduce((a, b) => a + b, 0);
  const storedM = total(breaksM(lines));
  return lines.some((line) =>
    [line[0], line.at(-1)].some((start) => {
      const left = lines.filter((l) => l !== line);
      let from = (start === line[0] ? line.at(-1) : line[0]) as Position;
      let m = 0;
      while (left.length) {
        const ends = left.flatMap((l, i) => [[l[0], l.at(-1)], [l.at(-1), l[0]]].map(([near, far]) => ({ i, m: distanceM(from, near as Position), far: far as Position })));
        const next = ends.reduce((a, b) => (b.m < a.m ? b : a));
        m += next.m;
        from = next.far;
        left.splice(next.i, 1);
      }
      return m < storedM - OFF_ROUTE.triggerM;
    }),
  );
}

/** Which stretch of the trail without a wide break a place on it is in, counting from 0. */
function stretchAt(p: Position, atM: number, trail: FollowTrail): number {
  const lines = drawn(trail), breaks = breaksM(lines);
  if (!breaks.some((m) => m > MAX_BREAK_M)) return 0;
  const lengths = lines.map(lineLengthM), scale = trail.lengthM / lengths.reduce((a, b) => a + b, 0);
  const stretches: { fromM: number; toM: number; lines: Position[][] }[] = [];
  let m = 0;
  for (const [i, line] of lines.entries()) {
    if (i === 0 || (breaks[i - 1] as number) > MAX_BREAK_M) stretches.push({ fromM: m, toM: m, lines: [] });
    const s = stretches.at(-1) as (typeof stretches)[number];
    m += (lengths[i] as number) * scale;
    s.toM = m;
    s.lines.push(line);
  }
  // The end of one stretch and the start of the next are the same `atM` (as are a loop's end and start): the nearer one it is.
  const here = stretches.map((s, i) => ({ i, s })).filter(({ s }) => [atM - trail.lengthM, atM, atM + trail.lengthM].some((a) => a >= s.fromM - 1 && a <= s.toM + 1));
  const offM = (s: { lines: Position[][] }) => nearestOnLines(p, s.lines).distM;
  return here.length < 2 ? (here[0]?.i ?? 0) : here.reduce((a, b) => (offM(b.s) < offM(a.s) ? b : a)).i;
}

function join(p: Position, atM: number, trail: FollowTrail): Following {
  const toEndM = trail.lengthM - atM, oneWay = trail.routeType === "one-way";
  return { p, atM, netM: 0, peakM: 0, reversed: oneWay && toEndM < atM, clear: oneWay && Math.min(atM, toEndM) <= FROM_END_M, back: false, finished: false, broken: outOfOrder(drawn(trail)) };
}

/**
 * The state after a fix, and how far the fix is from the trail. Poor fixes and time away from the trail leave the state
 * as it was; it's undefined until the first good fix on the trail.
 */
export function follow(s: Following | undefined, p: Position, accuracy: number, trail: FollowTrail): { following: Following | undefined; offM: number } {
  const first = progress(p, trail, null);
  const { offM } = first;
  if (accuracy > OFF_ROUTE.maxAccuracyM || offM > OFF_ROUTE.triggerM || !trail.lines.some((l) => l.length > 1)) return { following: s, offM };
  if (!s) return { following: join(p, first.atM, trail), offM };
  const L = trail.lengthM, loop = trail.routeType === "loop";
  const { atM, movedM } = step(s, p, trail);
  const next: Following = { ...s, p, atM, netM: s.netM + movedM };
  // Over a wide break the place on the trail still counts, but not how they got there: no more turning back or finishing.
  if (s.broken || stretchAt(s.p, s.atM, trail) !== stretchAt(p, atM, trail)) return { following: { ...next, broken: true }, offM };
  // Much further along the trail than they moved: they're on another part of it, by a shortcut or the other side of a
  // junction. On a loop that says nothing about how much is behind them until it's clear which way they go now.
  if (Math.abs(movedM) > 2 * distanceM(s.p, p) + TURN_M) {
    if (Math.max(Math.abs(s.netM), Math.abs(s.peakM)) < JUST_JOINED_M) return { following: join(p, atM, trail), offM };
    next.peakM = next.netM;
    if (loop) Object.assign(next, { clear: false, back: false });
    return { following: next, offM };
  }
  const way = s.reversed ? -1 : 1;
  const aheadM = way * (next.netM - s.peakM);
  if (!s.clear) {
    if (Math.abs(aheadM) < TURN_M) return { following: next, offM };
    next.clear = true;
    next.reversed = next.netM < s.peakM;
    next.peakM = next.netM;
    const now = next.reversed ? -1 : 1;
    if (loop) next.netM = next.peakM = now * mod(now * next.netM, L);
  } else if (aheadM >= 0) next.peakM = next.netM;
  else if (aheadM <= -TURN_M) {
    next.reversed = !s.reversed;
    next.peakM = next.netM;
    next.back = -way * next.netM < 0;
  }
  const outM = (next.reversed ? -1 : 1) * next.netM;
  // Back past where they joined, by more than wobble: that's going on to the other end.
  if (next.back && outM >= TURN_M) next.back = false;
  if (loop && !next.back && outM >= L - FINISH_M) next.finished = true;
  return { following: next, offM };
}

export type TrailProgress = {
  /** What `toGoM` counts to: the end of the trail (all the way round, for a loop), or back where they joined it. */
  towards: "end" | "start";
  /** Null on the way back, when "done" means nothing. Both null until it's clear which way they're going. */
  doneM: number | null;
  toGoM: number | null;
  /** To the end and then back to where they joined: what's left of the day on a one-way trail. */
  returnM: number | null;
  /** Along the trail to its mapped start, the shorter way round on a loop. Null when that means going over a wide break. */
  startM: number | null;
  finished: boolean;
  /** See Following: what's left can't be worked out on this trail any more. */
  broken: boolean;
};

export function progressOf(s: Following, trail: FollowTrail): TrailProgress {
  const L = trail.lengthM, loop = trail.routeType === "loop";
  const cut = s.broken || (loop ? hasWideBreak(drawn(trail)) : stretchAt(s.p, s.atM, trail) > 0);
  const startM = cut ? null : loop ? Math.min(s.atM, L - s.atM) : s.atM;
  if (s.finished) return { towards: "end", doneM: L, toGoM: 0, returnM: 0, startM, finished: true, broken: false };
  const rest = { startM, finished: false, broken: s.broken };
  if (!s.clear || s.broken) return { towards: "end", doneM: null, toGoM: null, returnM: null, ...rest };
  const outM = Math.max(0, (s.reversed ? -1 : 1) * s.netM);
  if (s.back) {
    const toGoM = Math.max(0, (s.reversed ? 1 : -1) * s.netM);
    return { towards: "start", doneM: null, toGoM, returnM: toGoM, ...rest };
  }
  const toGoM = loop ? Math.max(0, L - outM) : s.reversed ? s.atM : L - s.atM;
  return { towards: "end", doneM: outM, toGoM, returnM: loop ? toGoM : 2 * toGoM + outM, ...rest };
}
