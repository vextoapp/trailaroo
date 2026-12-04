import { ct } from "@trailaroo/core/community-i18n";
import type { Metadata } from "next";
import { SavedView } from "./saved-view";

export const metadata: Metadata = { title: ct("saved.title"), robots: { index: false } };

export default function SavedPage() {
  return (
    <main id="main" className="app-main">
      <SavedView />
    </main>
  );
}
