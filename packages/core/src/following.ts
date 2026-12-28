import { distanceM, type Position } from "./geo";
import { type FollowTrail, inSeparatePieces, MAX_BREAK_M, OFF_ROUTE, progress, startsAtM } from "./navigation";
import { countsForDistance } from "./recording";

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
/** Back where the recording started, this close to it: under trees GPS can be this far out. */
const HOME_M = 50;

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

function join(p: Position, atM: number, trail: FollowTrail): Following {
  const toEndM = trail.lengthM - atM, oneWay = trail.routeType === "one-way";
  return { p, atM, netM: 0, peakM: 0, reversed: oneWay && toEndM < atM, clear: oneWay && Math.min(atM, toEndM) <= FROM_END_M, back: false, finished: false };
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
  // Much further along the trail than they moved: they're on another part of it, by a shortcut or the other side of a
  // junction. On a loop that says nothing about how much is behind them until it's clear which way they go now.
  if (Math.abs(movedM) > 2 * distanceM(s.p, p) + TURN_M) {
    if (Math.max(Math.abs(s.netM), Math.abs(s.peakM)) < JUST_JOINED_M) return { following: join(p, atM, trail), offM };
    next.peakM = next.netM;
    if (loop) next.clear = next.back = false;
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
    next.back = way * next.netM > 0;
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
  /**
   * To the end and then back to where they joined: what's left of the day. 0 once finished: what's left then isn't on
   * the trail, so it's measured from where they are.
   */
  returnM: number | null;
  /**
   * Along the trail to `trail.start` (not always the first point of its line), the shorter way round on a loop. Null when
   * that way crosses more than MAX_BREAK_M between a loop's finish and start: it isn't mapped, so it isn't along the trail.
   */
  startM: number | null;
  finished: boolean;
  /** At the far end of a one-way trail: they may walk back, or be picked up. */
  atEnd: boolean;
};

/** Null on a trail whose map is in separate pieces: none of these numbers would be true. */
export function progressOf(s: Following, trail: FollowTrail): TrailProgress | null {
  if (inSeparatePieces(trail)) return null;
  const L = trail.lengthM, loop = trail.routeType === "loop";
  // A loop's finish can be over a kilometre from its start: at least that far to walk, in a straight line. The two are the
  // same place in `atM`, so the straight line from where they are tells them apart.
  const closingM = loop ? distanceM(trail.lines.at(-1)?.at(-1) as Position, trail.lines[0]?.[0] as Position) : 0;
  const shorterM = (m: number) => (loop ? Math.min(m, L - m + closingM) : m);
  const fromStartM = startsAtM(trail).map((m) => Math.abs(s.atM - m)).reduce((a, b) => (shorterM(b) < shorterM(a) ? b : a));
  const viaFinishM = L - fromStartM + closingM, straightM = distanceM(s.p, trail.start);
  const unmapped = closingM > MAX_BREAK_M && (viaFinishM < fromStartM || straightM > fromStartM + CURRENT_M);
  const startM = !loop ? fromStartM : unmapped ? null : Math.max(Math.min(fromStartM, viaFinishM), straightM);
  if (s.finished) return { towards: "end", doneM: L, toGoM: 0, returnM: 0, startM, finished: true, atEnd: false };
  const rest = { startM, finished: false, atEnd: false };
  if (!s.clear) return { towards: "end", doneM: null, toGoM: null, returnM: null, ...rest };
  const outM = Math.max(0, (s.reversed ? -1 : 1) * s.netM);
  if (s.back) {
    const toGoM = Math.max(0, (s.reversed ? 1 : -1) * s.netM);
    return { towards: "start", doneM: null, toGoM, returnM: toGoM, ...rest };
  }
  const toGoM = loop ? Math.max(0, L - outM) : s.reversed ? s.atM : L - s.atM;
  // Someone who joined a loop partway round may already have been from its finish to its start (a metre for rounding).
  const closingAhead = s.reversed ? s.atM - toGoM <= 1 : s.atM + toGoM >= L - 1;
  return { towards: "end", doneM: outM, toGoM, returnM: loop ? toGoM + (closingAhead ? closingM : 0) : 2 * toGoM + outM, ...rest, atEnd: !loop && toGoM <= FINISH_M };
}

/**
 * Whether they've been back where the recording started since they went all the way, or turned back and came to the end
 * of the way back. Worked out with each fix from the one before (`was`), so it stays true on the way to the car, but not
 * for someone who had turned back and then carries on along the trail past where they joined: that's on to its other end.
 */
export function beenBack(was: boolean, s: Following | undefined, trail: FollowTrail, p: Position, accuracy: number, start: Position): boolean {
  const r = s && progressOf(s, trail);
  const walked = r && (r.finished || r.atEnd || (r.towards === "start" && r.toGoM !== null && r.toGoM <= HOME_M));
  if (!walked) return false;
  return was || (countsForDistance(accuracy) && distanceM(p, start) <= HOME_M);
}
