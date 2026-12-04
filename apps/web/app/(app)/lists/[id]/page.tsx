import { ct } from "@trailaroo/core/community-i18n";
import type { Metadata } from "next";
import { ListView } from "./list-view";

// Lists can be private or shared by link, so the page is drawn in the browser with the person's own session.
export const metadata: Metadata = { title: ct("saved.lists"), robots: { index: false } };

export default async function ListPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <main id="main" className="app-main">
      <ListView id={(await params).id} />
    </main>
  );
}
