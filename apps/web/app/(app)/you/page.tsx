import { t } from "@trailaroo/core";
import { ct } from "@trailaroo/core/community-i18n";
import type { Metadata } from "next";
import Link from "next/link";
import { Icon } from "@/components/icon";
import { YouView } from "./you-view";

export const metadata: Metadata = { title: ct("you.title"), robots: { index: false } };

export default function YouPage() {
  return (
    <main id="main" className="app-main you">
      <YouView />
      <ul className="rows" style={{ marginTop: "var(--space-5)" }}>
        <li>
          <Link className="row" href="/privacy" prefetch={false}>
            <span className="grow"><strong>{t("privacy.link")}</strong><span className="meta">{t("privacy.linkMeta")}</span></span>
            <Icon id="i-chevron" />
          </Link>
        </li>
      </ul>
    </main>
  );
}
