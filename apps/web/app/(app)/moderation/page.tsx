import { ct } from "@trailaroo/core/community-i18n";
import type { Metadata } from "next";
import { ModerationView } from "./moderation-view";

export const metadata: Metadata = { title: ct("mod.title"), robots: { index: false } };

export default function ModerationPage() {
  return (
    <main id="main" className="app-main">
      <ModerationView />
    </main>
  );
}
