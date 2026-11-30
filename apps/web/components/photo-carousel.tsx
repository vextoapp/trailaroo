"use client";
import { t } from "@trailaroo/core/client";
import { useRef, useState } from "react";
import type { Photo } from "./home-photos";
import { Icon } from "./icon";
import { PhotoCredit } from "./photo-credit";

/**
 * Photos of a trail, one at a time: swipe or the Previous and Next buttons, never autoplay. The visible
 * photo's credit shows with it. One photo is a plain cover; the caller shows the drawn route for none.
 * The "card" variant is for Explore cards: every image lazy, smaller steps and no credit (the trail page credits the photos).
 */
export function PhotoCarousel({ photos, label, priority = false, variant = "hero" }: { photos: Photo[]; label: string; priority?: boolean; variant?: "hero" | "card" }) {
  const slides = useRef<HTMLDivElement>(null);
  const [index, setIndex] = useState(0);
  const first = photos[0];
  if (!first) return null;
  const card = variant === "card";
  const img = (photo: Photo, i: number) => (
    // biome-ignore lint/performance/noImgElement: photos are pre-sized on our CDN; no image optimiser on the server keeps it small and cheap
    <img src={photo.src} alt={photo.alt} width={1000} height={667} {...(i === 0 && !card ? (priority ? { fetchPriority: "high" as const } : {}) : { loading: "lazy" as const })} />
  );
  if (photos.length === 1) {
    return (
      <div className="cover trail-cover">
        {img(first, 0)}
        <PhotoCredit photo={first} />
      </div>
    );
  }

  const total = photos.length;
  const current = photos[index] ?? first;
  const atStart = index === 0;
  const atEnd = index === total - 1;
  // aria-disabled, not disabled, at the ends: a disabled button would drop keyboard focus to the page.
  const go = (dir: -1 | 1) => {
    const el = slides.current;
    if (!el || (dir < 0 && atStart) || (dir > 0 && atEnd)) return;
    el.scrollTo({ left: (index + dir) * el.clientWidth });
  };
  // Swipes, buttons and keyboard scrolling all end up here, so the count and credit follow whatever moved the slides.
  const onScroll = () => {
    const el = slides.current;
    if (el?.clientWidth) setIndex(Math.min(total - 1, Math.round(el.scrollLeft / el.clientWidth)));
  };

  return (
    <section className={card ? "cover carousel" : "trail-cover carousel"} aria-roledescription="carousel" aria-label={t("photo.carousel", { trail: label })}>
      {/* Focusable so the arrow keys scroll the photos too. */}
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region needs keyboard access (WCAG 2.1.1) */}
      {/* biome-ignore lint/a11y/useSemanticElements: a named group so the focused scroller says what it holds; a fieldset is for form controls */}
      <div className="slides" role="group" ref={slides} onScroll={onScroll} tabIndex={0} aria-label={t("photo.carousel", { trail: label })}>
        {photos.map((photo, i) => (
          // biome-ignore lint/a11y/useSemanticElements: the WAI-ARIA carousel pattern labels each slide as a group; a fieldset is for form controls
          <div key={photo.src} className="slide" role="group" aria-roledescription="slide" aria-label={t("photo.slide", { n: i + 1, total })}>
            {img(photo, i)}
          </div>
        ))}
      </div>
      <button type="button" className="step" data-dir="-1" aria-label={t("photo.previous", { trail: label })} aria-disabled={atStart} onClick={() => go(-1)}>
        <Icon id="i-chevron" small />
      </button>
      <button type="button" className="step" data-dir="1" aria-label={t("photo.next", { trail: label })} aria-disabled={atEnd} onClick={() => go(1)}>
        <Icon id="i-chevron" small />
      </button>
      {!card && <PhotoCredit photo={current} />}
      <span className="photo-count num" aria-live="polite">{t("photo.slide", { n: index + 1, total })}</span>
    </section>
  );
}
