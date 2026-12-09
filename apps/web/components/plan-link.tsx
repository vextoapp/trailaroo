"use client";
import type { ComponentProps } from "react";
import { type PlanVia, track } from "@/lib/lighthouse";

/** A directions or route-file (GPX, KML) link that counts as Lighthouse's North Star (trail_planned): someone's getting ready to go. */
export function PlanLink({ via, href, ...props }: ComponentProps<"a"> & { via: PlanVia; href: string }) {
  return <a href={href} {...props} onClick={() => track("trail_planned", { via })} />;
}
