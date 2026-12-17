import type { ReactNode } from "react";
import { Header } from "@/components/header";
import { RecordingKeeper } from "@/components/recording-keeper";

/** Every screen except the home page gets the app header. */
export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <Header />
      <RecordingKeeper />
      {children}
    </>
  );
}
