"use client";
import { APP_NAME, t } from "@trailaroo/core/client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ThemeToggle } from "./theme-toggle";

export function Header() {
  const path = usePathname();
  return (
    <header className="app-header">
      <Link href="/" className="brand">
        <svg className="brand-mark" aria-hidden="true"><use href="/icons.svg#i-mark" /></svg>
        <span translate="no">{APP_NAME}</span>
      </Link>
      <nav aria-label={t("nav.main")}>
        <Link href="/explore" aria-current={path.startsWith("/explore") ? "page" : undefined}>{t("nav.explore")}</Link>
        <Link href="/saved" prefetch={false} aria-current={path.startsWith("/saved") || path.startsWith("/lists") ? "page" : undefined}>{t("nav.saved")}</Link>
        <Link href="/you" prefetch={false} aria-current={path.startsWith("/you") ? "page" : undefined}>{t("nav.you")}</Link>
        <Link href="/" data-about>{t("nav.about")}</Link>
      </nav>
      <ThemeToggle />
    </header>
  );
}
