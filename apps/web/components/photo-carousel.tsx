"use client";
import { t } from "@trailaroo/core";
import { useRef, useState } from "react";
import type { Photo } from "./home-photos";
import { Icon } from "./icon";
import { PhotoCredit } from "./photo-credit";

/**
 * Photos of a trail, one at a time: swipe or the Previous and Next buttons, never autoplay. The visible
 * photo's credit shows with it. One photo is a plain cover; the caller shows the drawn route for none.
 */
export function PhotoCarousel({ photos, label, priority = false }: { photos: Photo[]; label: string; priority?: boolean }) {
  const slides = useRef<HTMLDivElement>(null);
  const [index, setIndex] = useState(0);
  const first = photos[0];
  if (!first) return null;
  const img = (photo: Photo, i: number) => (
    // biome-ignore lint/performance/noImgElement: photos are pre-sized on our CDN; no image optimiser on the server keeps it small and cheap
    <img src={photo.src} alt={photo.alt} width={1000} height={667} {...(i === 0 ? (priority ? { fetchPriority: "high" as const } : {}) : { loading: "lazy" as const })} />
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
  const go = (dir: -1 | 1) => {
    const el = slides.current;
    if (el) el.scrollTo({ left: Math.min(total - 1, Math.max(0, index + dir)) * el.clientWidth });
  };
  // Swipes, buttons and keyboard scrolling all end up here, so the count and credit follow whatever moved the slides.
  const onScroll = () => {
    const el = slides.current;
    if (el?.clientWidth) setIndex(Math.min(total - 1, Math.round(el.scrollLeft / el.clientWidth)));
  };

  return (
    <section className="trail-cover carousel" aria-roledescription="carousel" aria-label={t("photo.carousel", { trail: label })}>
      {/* Focusable so the arrow keys scroll the photos too. */}
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region needs keyboard access (WCAG 2.1.1) */}
      <div className="slides" ref={slides} onScroll={onScroll} tabIndex={0}>
        {photos.map((photo, i) => (
          // biome-ignore lint/a11y/useSemanticElements: the WAI-ARIA carousel pattern labels each slide as a group; a fieldset is for form controls
          <div key={photo.src} className="slide" role="group" aria-roledescription="slide" aria-label={t("photo.slide", { n: i + 1, total })}>
            {img(photo, i)}
          </div>
        ))}
      </div>
      <button type="button" className="step" data-dir="-1" aria-label={t("photo.previous", { trail: label })} disabled={index === 0} onClick={() => go(-1)}>
        <Icon id="i-chevron" small />
      </button>
      <button type="button" className="step" data-dir="1" aria-label={t("photo.next", { trail: label })} disabled={index === total - 1} onClick={() => go(1)}>
        <Icon id="i-chevron" small />
      </button>
      <PhotoCredit photo={current} />
      <span className="photo-count num" aria-live="polite">{t("photo.slide", { n: index + 1, total })}</span>
    </section>
  );
}
