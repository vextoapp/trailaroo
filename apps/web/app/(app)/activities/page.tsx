import { rt } from "@trailaroo/core/record-i18n";
import type { Metadata } from "next";
import { Suspense } from "react";
import { HikeMessage } from "@/components/record/summary";
import { ActivityView } from "./activity-view";

// A recorded hike is private, so the page is drawn in the browser: from this phone's copy, or with the person's own
// session. One static page serves every hike (the id is in ?id=), so the service worker keeps it from install and a
// hike recorded on this phone opens in flight mode on the first tap, even if it was never opened online.
export const metadata: Metadata = { title: rt("summary.title"), robots: { index: false } };

export default function ActivityPage() {
  return (
    <main id="main" className="app-main">
      <Suspense fallback={<HikeMessage text={rt("summary.loading")} loading />}>
        <ActivityView />
      </Suspense>
    </main>
  );
}
