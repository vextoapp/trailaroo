"use client";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useLazy } from "@/lib/use-lazy";
import type { ReviewToolsProps } from "./review-tools";

/** Writing, search and filters: a chunk that loads only as the Reviews section nears the screen (first-load budget). */
const load = () => import("./review-tools");
const notYet = () => false;

/** Shows the server-rendered reviews (`children`) at once, and swaps in the interactive tools when they're needed and here. */
export function LazyReviewTools({ children, ...props }: Omit<ReviewToolsProps, "initial"> & { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const Tools = useLazy(load, near ? undefined : notYet);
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
  return <div ref={ref}>{Tools && Tools !== "none" ? <Tools {...props} initial={children} /> : children}</div>;
}
