import type { ApiReview } from "@trailaroo/core/api";
import { DEFAULT_LOCALE } from "@trailaroo/core/client";
import { ct } from "@trailaroo/core/community-i18n";
import type { ReactNode } from "react";

const dateFmt = new Intl.DateTimeFormat(DEFAULT_LOCALE, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const initials = (name: string) =>
  name
    .split(/\s+/)
    .map((w) => w[0] ?? "")
    .join("")
    .slice(0, 2)
    .toUpperCase();
type Key = Parameters<typeof ct>[0];

/** Filled stars for a rating, read as "4 stars". */
export function Stars({ rating }: { rating: number }) {
  return (
    <p className="stars" role="img" aria-label={rating === 1 ? ct("reviews.starsOne") : ct("reviews.stars", { count: rating })}>
      {Array.from({ length: rating }, (_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the stars are identical and never reorder
        <svg key={i} aria-hidden="true"><use href="/icons.svg#i-star" /></svg>
      ))}
    </p>
  );
}

/** One review (docs/mockups/trail.html `.review`). Shared by the server-rendered list and the client tools. */
export function ReviewItem({ review, status }: { review: ApiReview; status?: ReactNode }) {
  const meta = [ct("reviews.hiked", { date: dateFmt.format(new Date(`${review.hikedOn}T00:00:00Z`)) }), review.difficultyFelt && ct("reviews.felt", { level: ct(`felt.${review.difficultyFelt}` as Key).toLowerCase() })]
    .filter(Boolean)
    .join(" · ");
  const chips = [...review.conditions.map((c) => `cond.${c}`), ...review.tags.map((t) => `tag.${t}`), review.parking && `parking.${review.parking}`].filter(Boolean) as string[];
  return (
    <article className="review" id={`review-${review.id}`}>
      {status}
      <header>
        <span className="avatar" aria-hidden="true">{initials(review.author.name)}</span>
        <div>
          <strong>{review.author.name}</strong>
          <p className="meta">{meta}</p>
        </div>
      </header>
      <Stars rating={review.rating} />
      {review.body && <p style={{ whiteSpace: "pre-line", overflowWrap: "anywhere" }}>{review.body}</p>}
      {chips.length > 0 && (
        <p className="actions">
          {chips.map((k) => (
            <span key={k} className="tag">{k.startsWith("parking.") ? `${ct("write.parking")}: ${ct(k as Key).toLowerCase()}` : ct(k as Key)}</span>
          ))}
        </p>
      )}
    </article>
  );
}
