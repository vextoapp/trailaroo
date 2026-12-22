"use client";
import { FOLLOW_TRAIL_KEY } from "@trailaroo/core/client";
import Link from "next/link";
import type { ReactNode } from "react";
import { writeStored } from "@/lib/device-store";

type Trail = { slug: string; name: string; lines: [number, number][][]; lengthM: number; start: [number, number]; stats?: { routeType: "loop" | "one-way" } };

/** Opens the record screen following this trail. The trail goes with it on the phone, so it works without signal at the trailhead. */
export function StartTrail({ trail, children }: { trail: Trail; children: ReactNode }) {
  return (
    <Link className="btn btn-primary start-trail" href={`/record?trail=${encodeURIComponent(trail.slug)}`} prefetch={false} onClick={() => writeStored(FOLLOW_TRAIL_KEY, trail)}>
      {children}
    </Link>
  );
}
