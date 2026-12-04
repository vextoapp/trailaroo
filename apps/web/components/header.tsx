"use client";
import { APP_NAME, t } from "@trailaroo/core/client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { IntentLink } from "./intent-link";
import { ThemeToggle } from "./theme-toggle";

// Links to the home page aren't prefetched: home is a separate layout, so its chunk repeats the header's
// strings and router code (about 8 kB on every app page, CLAUDE.md > Performance budget). It loads on tap.
// Explore is prefetched when someone reaches for the link (IntentLink), not in the background.
export function Header() {
  const path = usePathname();
  return (
    <header className="app-header">
      <Link href="/" prefetch={false} className="brand">
        <svg className="brand-mark" aria-hidden="true"><use href="/icons.svg#i-mark" /></svg>
        <span translate="no">{APP_NAME}</span>
      </Link>
      <nav aria-label={t("nav.main")}>
        <IntentLink href="/explore" aria-current={path.startsWith("/explore") ? "page" : undefined}>{t("nav.explore")}</IntentLink>
        <Link href="/saved" prefetch={false} aria-current={path.startsWith("/saved") || path.startsWith("/lists") ? "page" : undefined}>{t("nav.saved")}</Link>
        <Link href="/you" prefetch={false} aria-current={path.startsWith("/you") ? "page" : undefined}>{t("nav.you")}</Link>
        <Link href="/" prefetch={false} data-about>{t("nav.about")}</Link>
      </nav>
      <ThemeToggle />
    </header>
  );
}
