/** Steepness of a route from its elevation profile (thresholds in SPEC > Models in use). */
export type Steepness = "flat" | "moderate" | "steep" | "very-steep";

const WINDOW_M = 100;

/** Band for a grade in percent; uphill and downhill count the same. */
export function steepness(gradePct: number): Steepness {
  const g = Math.round(Math.abs(gradePct) * 1e6) / 1e6; // absorbs float noise at a band edge
  if (g < 5) return "flat";
  if (g < 10) return "moderate";
  if (g < 15) return "steep";
  return "very-steep";
}

/**
 * Signed grade (percent, unrounded) over consecutive windows of at least 100 m, covering the whole
 * length. A last window shorter than the others is merged into the one before it. `profile` is
 * evenly spaced elevations along `lengthM`.
 */
export function windowGrades(profile: number[], lengthM: number): { fromM: number; toM: number; gradePct: number }[] {
  const steps = profile.length - 1;
  if (steps < 1 || !(lengthM > 0)) return [];
  const stepM = lengthM / steps;
  const size = Math.max(1, Math.ceil(WINDOW_M / stepM));
  const count = Math.max(1, Math.floor(steps / size));
  return Array.from({ length: count }, (_, i) => {
    const from = i * size;
    const to = i === count - 1 ? steps : from + size;
    const rise = (profile[to] as number) - (profile[from] as number);
    return { fromM: from * stepM, toM: to * stepM, gradePct: (rise / ((to - from) * stepM)) * 100 };
  });
}

/** The largest absolute window grade, in whole percent. */
export function maxGradePct(profile: number[], lengthM: number): number {
  const max = Math.max(0, ...windowGrades(profile, lengthM).map((w) => Math.abs(w.gradePct)));
  return Math.round(max);
}

/** Runs of equal steepness along the route, whole metres, same shape as `SurfaceRun`. */
export function steepRuns(profile: number[], lengthM: number): [Steepness, number, number][] {
  const runs: [Steepness, number, number][] = [];
  for (const w of windowGrades(profile, lengthM)) {
    const band = steepness(w.gradePct);
    const last = runs.at(-1);
    if (last?.[0] === band) last[2] = Math.round(w.toM);
    else runs.push([band, Math.round(w.fromM), Math.round(w.toM)]);
  }
  return runs;
}
