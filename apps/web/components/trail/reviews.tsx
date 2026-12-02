import type { ApiReviewList } from "@trailaroo/core/api";
import { DEFAULT_LOCALE } from "@trailaroo/core/client";
import { ct } from "@trailaroo/core/community-i18n";
import type { CSSProperties } from "react";
import { LazyReviewTools } from "./lazy-review-tools";
import { ReviewItem } from "./review-item";

const oneDecimal = new Intl.NumberFormat(DEFAULT_LOCALE, { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/**
 * The Reviews section (docs/mockups/trail.html #rev-h): summary and the first 10 reviews, rendered on the server.
 * Writing, search, filters and "show more" load in a small chunk as the section nears the screen.
 */
export function Reviews({ slug, trailName, list }: { slug: string; trailName: string; list: ApiReviewList }) {
  const { summary } = list;
  return (
    <section className="section" aria-labelledby="rev-h" id="reviews">
      <div className="section-head"><h2 id="rev-h">{ct("reviews.heading")}</h2></div>
      {summary.count > 0 && summary.avg !== null ? (
        <div className="review-summary">
          <div>
            <p className="big-rating num">{oneDecimal.format(summary.avg)}</p>
            <p className="meta">{summary.count === 1 ? ct("reviews.countOne") : ct("reviews.count", { count: summary.count })}</p>
          </div>
          <ul className="dist" aria-label={ct("reviews.breakdown")} style={{ listStyle: "none", margin: 0, padding: 0 }}>
            {[5, 4, 3, 2, 1].map((s) => {
              const n = summary.distribution[String(s)] ?? 0;
              return (
                <li key={s} style={{ display: "contents" }}>
                  <span className="visually-hidden">{ct("reviews.starsRow", { stars: s, count: n })}</span>
                  <div aria-hidden="true">
                    <span>{s}</span>
                    <i style={{ "--w": `${Math.round((n / summary.count) * 100)}%` } as CSSProperties} />
                    <span>{n}</span>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
      <LazyReviewTools slug={slug} trailName={trailName} total={summary.count} nextCursor={list.nextCursor}>
        {list.reviews.length ? list.reviews.map((r) => <ReviewItem key={r.id} review={r} />) : <p className="meta">{ct("reviews.none")}</p>}
      </LazyReviewTools>
      <p className="meta" style={{ marginTop: "var(--space-3)" }}>{ct("reviews.licence")}</p>
    </section>
  );
}
