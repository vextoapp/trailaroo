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
      {list.aiSummary && <AiSummary summary={list.aiSummary} />}
      <LazyReviewTools slug={slug} trailName={trailName} total={summary.count} nextCursor={list.nextCursor}>
        {list.reviews.length ? list.reviews.map((r) => <ReviewItem key={r.id} review={r} />) : <p className="meta">{ct("reviews.none")}</p>}
      </LazyReviewTools>
      <p className="meta" style={{ marginTop: "var(--space-3)" }}>{ct("reviews.licence")}</p>
    </section>
  );
}

const stars = (n: number) => (n === 1 ? ct("reviews.starsOne") : ct("reviews.stars", { count: n }));

/** The weekly AI summary (docs/mockups/trail.html .ai-summary): every number links to the review it came from. */
function AiSummary({ summary }: { summary: NonNullable<ApiReviewList["aiSummary"]> }) {
  return (
    <section className="ai-summary" aria-label={ct("reviews.ai.label")} style={{ marginTop: "var(--space-4)" }}>
      <p>
        {summary.sentences.map((s, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: sentences are fixed for the page and never reorder
          <span key={i}>
            {i > 0 && " "}
            {s.text}
            {s.sources.map((n) => (
              <sup key={n}>
                <a href={`#src-${n}`} aria-label={ct("reviews.ai.source", { n })}>{n}</a>
              </sup>
            ))}
          </span>
        ))}
      </p>
      <ol className="ai-sources" aria-label={ct("reviews.ai.sources")}>
        {summary.sources.map((r, i) => (
          <li key={r.id} id={`src-${i + 1}`}>
            {ct("reviews.ai.quote", { excerpt: r.excerpt })} <span className="meta">{ct("reviews.ai.by", { author: r.author, stars: stars(r.rating) })}</span>
          </li>
        ))}
      </ol>
      <p className="meta">{ct("reviews.ai.note", { count: summary.reviewCount })}</p>
    </section>
  );
}
