"use client";
import Link from "next/link";
import { type PointerEvent, type ReactNode, useRef } from "react";
import { type KeptTrail, keepTrail } from "@/lib/recorder/kept-trails";

/** A finger held this long is a long press (an iPhone says nothing else about one), not the start of a scroll. */
const HELD_MS = 300;

/**
 * Opens the record screen following this trail. The trail is left on the phone first, however the link is opened (a tap,
 * the keyboard, a new tab, the browser's own menu), so it works without signal at the trailhead.
 */
export function StartTrail({ trail, children }: { trail: KeptTrail; children: ReactNode }) {
  const held = useRef<ReturnType<typeof setTimeout>>(undefined);
  const keep = () => keepTrail(trail);
  const letGo = () => clearTimeout(held.current);
  const press = (e: PointerEvent) => {
    if (e.pointerType !== "touch") return keep(); // any mouse button, or dragging the link to another tab
    letGo();
    held.current = setTimeout(keep, HELD_MS);
  };
  return (
    <Link
      className="btn btn-primary start-trail" href={`/record?trail=${encodeURIComponent(trail.slug)}`} prefetch={false}
      onClick={keep} onContextMenu={keep} onPointerDown={press} onPointerUp={letGo} onPointerCancel={letGo}
    >
      {children}
    </Link>
  );
}
