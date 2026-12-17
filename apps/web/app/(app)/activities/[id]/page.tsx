import { rt } from "@trailaroo/core/record-i18n";
import type { Metadata } from "next";
import { ActivityView } from "./activity-view";

// A recorded hike is private, so the page is drawn in the browser: from this phone's copy, or with the person's own session.
export const metadata: Metadata = { title: rt("summary.title"), robots: { index: false } };

export default async function ActivityPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <main id="main" className="app-main">
      <ActivityView id={id} />
    </main>
  );
}
