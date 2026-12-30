"use client";
import { APP_NAME } from "@trailaroo/core/client";
import { ot } from "@trailaroo/core/offline-i18n";
import { useEffect, useRef, useState } from "react";
import { worksOffline } from "@/lib/downloads/index-store";
import { onInstallable } from "@/lib/install";
import { WithAppName } from "./app-name";
import { asksFirst, DeleteQuestion } from "./delete-question";
import DownloadStateBox, { linesFor, StatusLine, sayingFor, sizeOf, stopOf } from "./download-state";
import { heldFor, useHeld, useOnline, type useStart } from "./use-held";

/** The trail's download, inside the Save sheet (docs/mockups/list.html). `saved`: the trail is in at least one list. */
export default function SaveDownload({ slug, name, saved, starter }: { slug: string; name: string; saved: boolean; starter: ReturnType<typeof useStart> }) {
  if (!saved) return <Unsaved slug={slug} name={name} />;
  return <DownloadStateBox slug={slug} starter={starter}><InstallButton slug={slug} /></DownloadStateBox>;
}

/** For when the button is about to go: focus stays with the download's words, or goes to the sheet's close button if there are none to read out. */
const focusStatus = (button: HTMLElement | null) => {
  const status = button?.closest(".dl")?.querySelector<HTMLElement>("[role=status]");
  (status?.textContent ? status : button?.closest("dialog")?.querySelector<HTMLElement>(".sheet-head button"))?.focus();
};

/** Once a trail is downloaded, where the browser offers to install the app. Nothing depends on it. */
function InstallButton({ slug }: { slug: string }) {
  const state = useHeld(slug)?.state;
  const [prompt, setPrompt] = useState<() => Promise<void>>();
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => onInstallable((ask) => {
    if (!ask && document.activeElement === button.current) focusStatus(button.current);
    setPrompt(() => ask);
  }), []);
  if (!prompt || (state !== "ready" && state !== "newer-map")) return null;
  const install = () => {
    prompt().catch((error) => console.error("install", error));
    focusStatus(button.current);
    setPrompt(undefined); // the offer is used up
  };
  return <button ref={button} type="button" className="btn" onClick={install}><WithAppName words={ot("dl.install", { app: APP_NAME })} /></button>;
}

/** Unsaving a trail keeps its download: losing a map by unticking a box is worse than a few MB. */
function Unsaved({ slug, name }: { slug: string; name: string }) {
  const entry = useHeld(slug);
  const online = useOnline();
  const [deleting, setDeleting] = useState<"asked" | "failed">();
  const [asking, setAsking] = useState(false);
  const status = useRef<HTMLParagraphElement>(null);
  const deleted = deleting === "asked" && !entry;
  useEffect(() => {
    if (deleted && document.activeElement === document.body) status.current?.focus(); // its button has gone
  }, [deleted]);
  const sheet = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!asking || entry) return;
    setAsking(false); // deleted in another tab: the question has gone, and so has the button that opened it
    if (document.activeElement === document.body) sheet.current?.querySelector<HTMLElement>(".sheet-head button")?.focus();
  }, [asking, entry]);

  // The page's box is quiet while this is open, so what becomes of the download is read out here.
  const saying = entry ? sayingFor(stopOf(entry) ?? entry.state, entry.unlisted) : "";
  const [heard, setHeard] = useState(saying);
  const [news, setNews] = useState("");
  if (saying !== heard) {
    setHeard(saying);
    setNews(saying);
  }

  // This has just taken the place of the saved trail's box: its download hasn't gone with it.
  useEffect(() => {
    if (worksOffline(heldFor(slug))) setNews(ot("dl.still"));
  }, [slug]);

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
  const said = deleted ? ot("dl.deleted") : deleting === "failed" ? ot("dl.deleteFailed") : undefined;
  const lines = entry && (worksOffline(entry) ? [{ icon: "i-download" as const, words: ot("dl.still"), size: entry.bytes ? sizeOf(entry.bytes) : undefined }] : linesFor(entry.state, entry, online));
  return (
    <>
      <div className="dl" data-says>
        {lines?.map((line) => <StatusLine key={line.icon} {...line} said={!said && !line.size && news === line.words} />)}
        {entry && <button type="button" className="btn" onClick={(e) => { sheet.current = e.currentTarget.closest("dialog"); if (asksFirst(entry)) setAsking(true); else void remove(entry.osmId); }}>{ot("dl.delete")}</button>}
        {said && <StatusLine icon={deleted ? "i-check" : "i-alert"} tone={deleted ? "plain" : undefined} words={said} said />}
        <p ref={status} className="visually-hidden" role="status" tabIndex={-1}>{said ?? news}</p>
      </div>
      {asking && entry && <DeleteQuestion name={name} unlisted={entry.unlisted} onDelete={() => void remove(entry.osmId)} onClose={() => setAsking(false)} />}
    </>
  );
}
