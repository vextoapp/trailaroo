"use client";
import { canDownload } from "@/lib/downloads/index-store";
import { useLazy } from "@/lib/use-lazy";

const load = () => import("./download-state");

/**
 * Keeps a trail on this phone (docs/mockups/trail.html). The button, its states and their words load after the page, and
 * its place is kept meanwhile. There's no button where the browser can't keep anything (a private window).
 */
export function DownloadButton({ slug }: { slug: string }) {
  const State = useLazy(load, canDownload);
  if (State === "none") return null;
  return State ? <State key={slug} slug={slug} /> : <div className="dl" />;
}
