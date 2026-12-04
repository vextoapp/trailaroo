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
const LICENCE = { "CC-BY-SA-4.0": "CC BY-SA 4.0", "CC-BY-4.0": "CC BY 4.0" } as const;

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
export function ReviewItem({ review, status, actions }: { review: ApiReview; status?: ReactNode; actions?: ReactNode }) {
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
      {review.photos.length > 0 && (
        <>
          <div className="review-photos">
            {review.photos.map((p) => (
              <a key={p.id} href={p.urls.w1600} aria-label={ct("photos.open", { alt: p.alt })}>
                {/* biome-ignore lint/performance/noImgElement: our CDN already serves sized WebP copies; next/image would resize them again */}
                <img
                  src={p.urls.w400}
                  srcSet={`${p.urls.w400} 400w, ${p.urls.w960} 960w`}
                  sizes="120px"
                  width={120}
                  height={120}
                  alt={p.alt}
                  loading="lazy"
                  decoding="async"
                  style={{ backgroundImage: `url(${p.placeholder})` }}
                />
              </a>
            ))}
          </div>
          <p className="meta">{ct("photos.credit", { name: review.author.name, licence: [...new Set(review.photos.map((p) => LICENCE[p.license]))].join(", ") })}</p>
        </>
      )}
      {chips.length > 0 && (
        <p className="actions">
          {chips.map((k) => (
            <span key={k} className="tag">{k.startsWith("parking.") ? `${ct("write.parking")}: ${ct(k as Key).toLowerCase()}` : ct(k as Key)}</span>
          ))}
        </p>
      )}
      {actions}
    </article>
  );
}
