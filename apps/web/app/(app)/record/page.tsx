import type { Metadata } from "next";
import { LazyRecord } from "@/components/record/lazy-record";

export const metadata: Metadata = { title: "Record", robots: { index: false } };

/** The record screen (docs/mockups/record.html). Its code is lazy: nothing of it loads on other pages. */
export default function RecordPage() {
  return (
    <main id="main" className="app-main">
      <LazyRecord />
    </main>
  );
}
