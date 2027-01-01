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
