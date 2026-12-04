import { ct } from "@trailaroo/core/community-i18n";
import type { Metadata } from "next";
import { YouView } from "./you-view";

export const metadata: Metadata = { title: ct("you.title"), robots: { index: false } };

export default function YouPage() {
  return (
    <main id="main" className="app-main you">
      <YouView />
    </main>
  );
}
