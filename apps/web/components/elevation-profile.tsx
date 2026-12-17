"use client";
import { formatClimb, formatDistance, type Position, pointAlong, type Steepness, steepness, t } from "@trailaroo/core/client";
import { type CSSProperties, useEffect, useMemo, useState } from "react";

const W = 600, H = 110, PAD = 6;
const gradeOf = (pct: number | undefined) => (pct === undefined ? "" : t("profile.gradePct", { grade: Math.round(pct) + 0 }));
export const SCRUB_EVENT = "trail:scrub";

type Grade = { fromM: number; toM: number; gradePct: number };
const NO_GRADES: Grade[] = [];

/**
 * The elevation profile, its area coloured by steepness band (grades come from the server). Drag (or
 * use the arrow keys) along it and a dot follows the route on the map (TrailMap listens for
 * SCRUB_EVENT). The table below is the text version. Without `grades` (a recorded hike) it's one colour, with no grade column.
 */
export function ElevationProfile({ profile, lengthM, lines, grades = NO_GRADES, maxGradePct }: { profile: number[]; lengthM: number; lines: Position[][]; grades?: Grade[]; maxGradePct?: number }) {
  const [at, setAt] = useState(0);
  const lo = Math.min(...profile), hi = Math.max(...profile), span = Math.max(hi - lo, 20);
  const { line, bands } = useMemo(() => {
    const last = profile.length - 1;
    const pts = profile.map((e, i) => `${((i / last) * W).toFixed(1)} ${(H - PAD - ((e - lo) / span) * (H - 2 * PAD)).toFixed(1)}`);
    // One filled shape per run of windows in the same band, from the line down to the bottom edge.
    const runs: { band: Steepness; from: number; to: number }[] = [];
    for (const g of grades) {
      const band = steepness(g.gradePct), from = Math.round((g.fromM / lengthM) * last), to = Math.round((g.toM / lengthM) * last);
      const prev = runs.at(-1);
      if (prev?.band === band) prev.to = to;
      else runs.push({ band, from, to });
    }
    const x = (i: number) => ((i / last) * W).toFixed(1);
    const area = (from: number, to: number) => `M${x(from)} ${H}L${pts.slice(from, to + 1).join("L")}L${x(to)} ${H}Z`;
    return { line: `M${pts.join("L")}`, bands: runs.length ? runs.map((r) => ({ cls: `grade-${r.band}`, d: area(r.from, r.to) })) : [{ cls: "area", d: area(0, last) }] };
  }, [profile, lo, span, grades, lengthM]);
  const gradeAt = (m: number) => grades.find((g) => m <= g.toM)?.gradePct;
  const heightAt = (fraction: number) => profile[Math.round(fraction * (profile.length - 1))] ?? lo;
  const f = at / 1000;
  const elev = heightAt(f);
  const dist = formatDistance(f * lengthM);
  const readout = t("profile.readout", { distance: dist, elevation: formatClimb(elev) });

  useEffect(() => {
    window.dispatchEvent(new CustomEvent(SCRUB_EVENT, { detail: at > 0 ? pointAlong(lines, f) : null }));
  }, [at, f, lines]);

  const rows = Array.from({ length: 11 }, (_, i) => i / 10);
  return (
    <div className="scrub-profile elevation" style={{ "--f": f } as CSSProperties}>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
        {bands.map((b) => <path key={b.d} className={b.cls} d={b.d} />)}
        <path className="line" d={line} />
      </svg>
      <span className="scrub-cursor" />
      <input
        type="range" min={0} max={1000} value={at}
        onChange={(e) => setAt(e.target.valueAsNumber)}
        aria-label={t("profile.label")}
        aria-valuetext={readout}
      />
      <div className="elev-axis num">
        <span aria-hidden="true">{formatClimb(lo)}–{formatClimb(hi)}</span>
        {maxGradePct !== undefined && <span>{t("profile.maxGrade", { grade: maxGradePct })}</span>}
        <span aria-hidden="true">{formatDistance(lengthM)}</span>
      </div>
      <span className="scrub-readout num" aria-hidden="true">{at > 0 ? readout : t("profile.hint")}</span>
      <details className="text-version">
        <summary>{t("profile.table")}</summary>
        <table>
          <thead><tr><th scope="col">{t("profile.distance")}</th><th scope="col">{t("profile.height")}</th>{grades.length > 0 && <th scope="col">{t("profile.grade")}</th>}</tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r}>
                <td className="num">{formatDistance(r * lengthM)}</td>
                <td className="num">{formatClimb(heightAt(r))}</td>
                {grades.length > 0 && <td className="num">{gradeOf(gradeAt(r * lengthM))}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}
