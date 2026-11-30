"use client";
import { type ReactNode, useEffect, useRef, useState } from "react";

/**
 * Renders `children` only once this spot comes within 400 px of the viewport, so a lazy chunk inside loads only when
 * it is about to be seen. The box keeps `minHeight` throughout, so nothing below moves when the children arrive.
 */
export function WhenVisible({ children, minHeight }: { children: ReactNode; minHeight: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return setVisible(true);
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        setVisible(true);
        io.disconnect();
      }
    }, { rootMargin: "400px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return <div ref={ref} style={{ minHeight }}>{visible && children}</div>;
}
