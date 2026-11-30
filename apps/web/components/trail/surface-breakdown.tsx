import { formatDistance, type SurfaceKind, type SurfaceRun, surfaceBreakdown } from "@trailaroo/core";
import { tt } from "@trailaroo/core/trail-i18n";

/** Colour of each class, the same tokens as the map's surface mode (trail-map.tsx). */
const COLOUR: Record<SurfaceKind, string> = { sealed: "var(--fam-snow)", gravel: "var(--fam-technical)", dirt: "var(--fam-foot)", unknown: "var(--text-muted)" };

/** Whole percents that add up to 100: round down, then give the leftover points to the largest remainders. */
function percents(metres: number[]): number[] {
  const total = metres.reduce((a, b) => a + b, 0);
  if (!total) return metres.map(() => 0);
  const exact = metres.map((m) => (m / total) * 100);
  const out = exact.map(Math.floor);
  const order = exact.map((e, i) => [e - Math.floor(e), i] as const).sort((a, b) => b[0] - a[0]);
  for (const [, i] of order.slice(0, 100 - out.reduce((a, b) => a + b, 0))) out[i] = (out[i] ?? 0) + 1;
  return out;
}

/** How much of the route is sealed, gravel, dirt or untagged, from the OSM surface runs. Server-only. */
export function SurfaceBreakdown({ runs }: { runs: SurfaceRun[] }) {
  const metres = surfaceBreakdown(runs);
  const kinds = Object.keys(metres) as SurfaceKind[];
  const pct = percents(kinds.map((k) => metres[k]));
  return (
    <section className="mapcard surface-card" aria-labelledby="surface-h" style={{ marginTop: "var(--space-3)" }}>
      <h3 id="surface-h">{tt("trail.surface")}</h3>
      <div className="bar" aria-hidden="true">
        {kinds.map((k, i) => (pct[i] ? <span key={k} style={{ width: `${pct[i]}%`, background: COLOUR[k] }} /> : null))}
      </div>
      <ul className="legend num">
        {kinds.map((k, i) => (
          <li key={k}><i style={{ background: COLOUR[k] }} />{tt("trail.surfaceShare", { kind: tt(`trail.surface.${k}`), distance: formatDistance(metres[k]), percent: pct[i] ?? 0 })}</li>
        ))}
      </ul>
      <p className="meta" style={{ marginTop: "var(--space-2)" }}>{tt("trail.surfaceNote")}</p>
    </section>
  );
}
