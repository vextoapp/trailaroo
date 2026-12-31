"use client";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useLazy } from "@/lib/use-lazy";
import type { ConditionToolsProps } from "./condition-tools";

/** Report, Still there and Gone now: a chunk that loads as the section nears the screen (first-load budget). The server's reports show until it has. */
const load = () => import("./condition-tools");
const notYet = () => false;

export function LazyConditionTools({ children, ...props }: Omit<ConditionToolsProps, "initial"> & { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const Tools = useLazy(load, near ? undefined : notYet);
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
  return <div ref={ref}>{Tools && Tools !== "none" ? <Tools {...props} initial={children} /> : children}</div>;
}
