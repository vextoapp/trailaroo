import { t } from "@trailaroo/core/client";
import type { NoMapWhy } from "@/lib/use-map-code";

/** The button goes once it has worked: if it has the focus then, the map takes it. */
const focusMap = (el: HTMLElement | null) => () => {
  if (el && el === document.activeElement) requestAnimationFrame(() => document.querySelector<HTMLElement>(".map > .map-canvas")?.focus());
};

/** In a map's place when there's none (docs/mockups/record.html and trail.html). `rest`: what still works without it. */
export function NoMap({ why, rest, onAgain }: { why: NoMapWhy; rest?: string; onAgain: () => void }) {
  return (
    <div className="no-map" data-why={why}>
      <p role="status">{why === "loading" ? t("map.loading") : <><strong>{t(`map.${why}`)}</strong>{rest && ` ${rest}`}</>}</p>
      {why !== "cannot" && <button ref={focusMap} type="button" className="btn" onClick={onAgain}>{t("error.retry")}</button>}
    </div>
  );
}
