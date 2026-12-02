"use client";
import dynamic from "next/dynamic";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { ConditionToolsProps } from "./condition-tools";

/** Report, Still there and Gone now: a chunk that loads as the section nears the screen (first-load budget). */
const ConditionTools = dynamic(() => import("./condition-tools"), { ssr: false });

export function LazyConditionTools({ children, ...props }: Omit<ConditionToolsProps, "initial"> & { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  // A cached page (offline, or before the tools load) may hold reports that have since expired: hide them now.
  useEffect(() => {
    const now = Date.now();
    for (const n of ref.current?.querySelectorAll<HTMLElement>("[data-expires-at]") ?? []) {
      if (new Date(n.dataset.expiresAt ?? "").getTime() <= now) n.hidden = true;
    }
  }, []);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined" || location.hash === "#report-conditions") return setNear(true);
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        setNear(true);
        io.disconnect();
      }
    }, { rootMargin: "600px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return <div ref={ref}>{near ? <ConditionTools {...props} initial={children} /> : children}</div>;
}
