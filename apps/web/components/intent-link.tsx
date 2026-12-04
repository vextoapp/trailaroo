"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { ComponentProps } from "react";

/**
 * A link that prefetches only when someone reaches for it (pointer over, touch, keyboard focus), not when it scrolls
 * into view. For links to Explore from other app pages: a background prefetch of Explore costs about 38 kB of
 * JavaScript and a 96 kB data payload on every visit (docs/perf, CLAUDE.md > Performance budget).
 */
export function IntentLink({ href, ...props }: Omit<ComponentProps<typeof Link>, "href" | "prefetch"> & { href: string }) {
  const router = useRouter();
  const warm = () => router.prefetch(href);
  return <Link {...props} href={href} prefetch={false} onPointerEnter={warm} onTouchStart={warm} onFocus={warm} />;
}
