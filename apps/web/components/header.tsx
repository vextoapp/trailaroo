"use client";
import { APP_NAME, t } from "@trailaroo/core/client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useRecordingFlag } from "@/lib/recorder/recording-flag";
import { Icon } from "./icon";
import { IntentLink } from "./intent-link";
import { ThemeToggle } from "./theme-toggle";

// Links to the home page aren't prefetched: home is a separate layout, so its chunk repeats the header's
// strings and router code (about 8 kB on every app page, CLAUDE.md > Performance budget). It loads on tap.
// Explore is prefetched when someone reaches for the link (IntentLink), not in the background.
export function Header() {
  const path = usePathname();
  // Set by the record screen (a one-bit flag, so the recorder itself stays out of every page's JavaScript).
  const recording = useRecordingFlag();
  return (
    <header className="app-header">
      <Link href="/" prefetch={false} className="brand">
        <svg className="brand-mark" aria-hidden="true"><use href="/icons.svg#i-mark" /></svg>
        <span translate="no">{APP_NAME}</span>
      </Link>
      <nav aria-label={t("nav.main")}>
        <IntentLink href="/explore" aria-current={path.startsWith("/explore") ? "page" : undefined}>{t("nav.explore")}</IntentLink>
        <Link href="/record" prefetch={false} className="nav-record" aria-current={path.startsWith("/record") ? "page" : undefined}>
          <Icon id="i-record" />
          {recording ? <span className="rec-live"><i aria-hidden="true" /><span className="lbl">{t("nav.recording")}</span></span> : <span className="lbl">{t("nav.record")}</span>}
        </Link>
        <Link href="/saved" prefetch={false} aria-current={path.startsWith("/saved") || path.startsWith("/lists") ? "page" : undefined}>{t("nav.saved")}</Link>
        <Link href="/you" prefetch={false} aria-current={path.startsWith("/you") ? "page" : undefined}>{t("nav.you")}</Link>
        <Link href="/" prefetch={false} data-about>{t("nav.about")}</Link>
      </nav>
      <ThemeToggle />
    </header>
  );
}
