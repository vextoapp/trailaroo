import type { Metadata } from "next";
import { FixProbe } from "./fix-probe";

export const metadata: Metadata = { title: "Record", robots: { index: false } };

export default function RecordPage() {
  return (
    <main id="main" className="app-main">
      <h1>Record</h1>
      <FixProbe />
    </main>
  );
}
