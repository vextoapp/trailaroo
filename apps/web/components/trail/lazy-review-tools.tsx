"use client";
import dynamic from "next/dynamic";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { ReviewToolsProps } from "./review-tools";

/** Writing, search and filters: a chunk that loads only as the Reviews section nears the screen (first-load budget). */
const ReviewTools = dynamic(() => import("./review-tools"), { ssr: false });

/** Shows the server-rendered reviews (`children`) at once, and swaps in the interactive tools when they're needed. */
export function LazyReviewTools({ children, ...props }: Omit<ReviewToolsProps, "initial"> & { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return setNear(true);
    // A link to #reviews or a "Write a review" deep link should load the tools straight away.
    if (location.hash === "#reviews" || location.hash === "#write-review") return setNear(true);
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        setNear(true);
        io.disconnect();
      }
    }, { rootMargin: "600px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return <div ref={ref}>{near ? <ReviewTools {...props} initial={children} /> : children}</div>;
}
