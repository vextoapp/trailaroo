"use client";
import { APP_NAME } from "@trailaroo/core/client";
import { ot } from "@trailaroo/core/offline-i18n";
import { type MouseEvent, useEffect, useRef, useState } from "react";
import { worksOffline } from "@/lib/downloads/index-store";
import { onInstallable } from "@/lib/install";
import DownloadStateBox, { linesFor, StatusLine, sizeOf } from "./download-state";
import { useHeld, useOnline, type useStart } from "./use-held";

/** The trail's download, inside the Save sheet (docs/mockups/list.html). `saved`: the trail is in at least one list. */
export default function SaveDownload({ slug, saved, starter }: { slug: string; saved: boolean; starter: ReturnType<typeof useStart> }) {
  if (!saved) return <Unsaved slug={slug} />;
  return <DownloadStateBox slug={slug} starter={starter}><InstallButton slug={slug} /></DownloadStateBox>;
}

/** Once a trail is downloaded, where the browser offers to install the app. Nothing depends on it. */
function InstallButton({ slug }: { slug: string }) {
  const state = useHeld(slug)?.state;
  const [prompt, setPrompt] = useState<() => Promise<void>>();
  useEffect(() => onInstallable((ask) => setPrompt(() => ask)), []);
  if (!prompt || (state !== "ready" && state !== "newer-map")) return null;
  const install = (e: MouseEvent<HTMLButtonElement>) => {
    prompt().catch((error) => console.error("install", error));
    // The offer is used up, so the button goes: focus stays with the download.
    e.currentTarget.closest(".dl")?.querySelector<HTMLElement>("[role=status]")?.focus();
    setPrompt(undefined);
  };
  return <button type="button" className="btn" onClick={install}>{ot("dl.install", { app: APP_NAME })}</button>;
}

/** Unsaving a trail keeps its download: losing a map by unticking a box is worse than a few MB. */
function Unsaved({ slug }: { slug: string }) {
  const entry = useHeld(slug);
  const online = useOnline();
  const [deleting, setDeleting] = useState<"asked" | "failed">();
  const status = useRef<HTMLParagraphElement>(null);
  const deleted = deleting === "asked" && !entry;
  useEffect(() => {
    if (deleted && document.activeElement === document.body) status.current?.focus(); // its button has gone
  }, [deleted]);

  if (!entry && !deleted) return null;
  const remove = async (osmId: number) => {
    setDeleting("asked");
    try {
      await (await import("@/lib/downloads/downloader")).downloads.remove(osmId);
    } catch (error) {
      console.error("downloads", error);
      setDeleting("failed");
    }
  };
  const said = deleted ? ot("dl.deleted") : deleting === "failed" ? ot("dl.deleteFailed") : "";
  const lines = entry && (worksOffline(entry) ? [{ icon: "i-download" as const, words: ot("dl.still"), size: entry.bytes ? sizeOf(entry.bytes) : undefined }] : linesFor(entry.state, entry, online));
  return (
    <div className="dl">
      {lines?.map((line) => <StatusLine key={line.icon} {...line} />)}
      {entry && <button type="button" className="btn" onClick={() => void remove(entry.osmId)}>{ot("dl.delete")}</button>}
      {said && <StatusLine icon={deleted ? "i-check" : "i-alert"} tone={deleted ? "plain" : undefined} words={said} said />}
      <p ref={status} className="visually-hidden" role="status" tabIndex={-1}>{said}</p>
    </div>
  );
}
