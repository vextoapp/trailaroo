"use client";
import { DEFAULT_LOCALE } from "@trailaroo/core/client";
import { type OfflineMessageKey, ot } from "@trailaroo/core/offline-i18n";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Icon } from "@/components/icon";
import type { DownloadState, Entry } from "@/lib/downloads/index-store";
import { isIosBrowser } from "@/lib/install";
import { IosGuide, IosGuideNote } from "./ios-guide";
import { heldFor, useHeld, useOnline, useStart } from "./use-held";

const megabytes = new Intl.NumberFormat(DEFAULT_LOCALE, { style: "unit", unit: "megabyte", maximumFractionDigits: 1 });
export const sizeOf = (bytes: number) => megabytes.format(Math.max(bytes / 1_000_000, 0.1));

/** What's read out when a download starts and when it ends. The other states are only shown. */
const SAID: Partial<Record<DownloadState, OfflineMessageKey>> = {
  waiting: "dl.waiting", downloading: "dl.downloading", updating: "dl.updating", paused: "dl.paused", failed: "dl.failed", "no-room": "dl.noRoom", ready: "dl.ready",
};
const TONE = { "i-check": "live", "i-pause": "pending", "i-alert": "removed", "i-clock": undefined, "i-download": undefined } as const;
type Line = { icon: keyof typeof TONE; words: string; size?: string; tone?: "pending" | "plain"; said?: boolean };

const STOPPED: Record<NonNullable<Entry["stopped"]>, Line> = {
  paused: { icon: "i-pause", words: ot("dl.paused") },
  failed: { icon: "i-alert", words: ot("dl.failedLine") },
  "no-room": { icon: "i-alert", words: ot("dl.noRoom") },
};

export function linesFor(state: DownloadState, { percent = 0, bytes, unlisted }: { percent?: number; bytes?: number; unlisted?: boolean }, online: boolean): Line[] {
  switch (state) {
    case "waiting": return [{ icon: "i-clock", words: ot("dl.waiting") }];
    case "downloading": return [{ icon: "i-download", words: ot("dl.downloadingPercent", { n: percent }) }];
    case "updating": return [{ icon: "i-check", words: ot("dl.ready") }, { icon: "i-download", words: ot("dl.updatingPercent", { n: percent }) }];
    case "ready": return [{ icon: "i-check", words: bytes ? ot("dl.readySize", { size: sizeOf(bytes) }) : ot("dl.ready") }];
    case "newer-map": return [{ icon: "i-check", words: ot(online && !unlisted ? "dl.newerMap" : "dl.ready") }];
    case "broken": return [{ icon: "i-alert", tone: "pending", words: ot(unlisted ? "dl.brokenUnlisted" : "dl.broken") }];
    case "failed": return [unlisted ? { icon: "i-alert", words: ot("dl.failedUnlisted") } : STOPPED.failed];
    default: return [STOPPED[state]];
  }
}

/** Why an update or a repair stopped. */
export const stopOf = (entry: Entry | undefined) => ((entry?.state === "newer-map" || entry?.state === "broken") && !entry.unlisted ? entry.stopped : undefined);
/** What's read out for a state, or for why it stopped. */
export const sayingFor = (word: DownloadState | undefined, unlisted: boolean | undefined): string =>
  word === "failed" && unlisted ? ot("dl.failedUnlisted") : word && SAID[word] ? ot(SAID[word]) : "";

/** The button for a state. An unlisted trail has nothing to fetch, and without signal there's no newer map to get. */
function offerFor(state: DownloadState | undefined, unlisted: boolean | undefined, online: boolean): "download" | "tryAgain" | "update" | undefined {
  if (unlisted) return undefined;
  if (state === undefined || state === "no-room" || state === "broken") return "download";
  if (state === "failed") return "tryAgain";
  return state === "newer-map" && online ? "update" : undefined;
}

/** `starter`: in the Save sheet, which starts the download itself. `children`: what the sheet adds under the state. */
export default function DownloadStateBox({ slug, starter, children }: { slug: string; starter?: ReturnType<typeof useStart>; children?: ReactNode }) {
  const own = useStart(slug);
  const { asked, lost, begun, start } = starter ?? own;
  const entry = useHeld(slug);
  const online = useOnline();
  const [guide, setGuide] = useState(false);
  const status = useRef<HTMLParagraphElement>(null);

  const state = asked ?? entry?.state ?? (lost ? "failed" : undefined);
  const stop = lost && state !== "failed" ? "failed" : asked ? undefined : stopOf(entry);
  // One that only waits for signal says so without any; the rest is about trying again.
  const stopped = online || stop === "paused" || lost ? stop : undefined;
  const offer = offerFor(state, entry?.unlisted, online);
  const needsGuide = offer === "download" && state === undefined && isIosBrowser();
  const lines = state ? linesFor(state, entry ?? {}, online) : [];

  const word = stop ?? state;
  const saying = sayingFor(word, entry?.unlisted);
  // Nothing is announced on opening the page, only what happens from then on. Signal coming or going isn't news, so this
  // goes by `stop`, not by whether it's shown.
  const [heard, setHeard] = useState(saying);
  const [said, setSaid] = useState("");
  if (saying !== heard) {
    setHeard(saying);
    // Behind the Save sheet, once its own box is there to read this out.
    setSaid(!starter && document.querySelector(".sheet[open] .dl[data-says]") ? "" : saying);
  } else if (said !== "" && said !== saying && !lines.some(({ words }) => words === said)) {
    setSaid(""); // it was given what was on show when the button went, and that's no longer so
  }
  /** What's shown is also what was last read out. */
  const covered = said !== "" && said === saying && stop === stopped;

  // Opening a downloaded trail looks whether it's all still there, then carries on with what isn't finished.
  useEffect(() => {
    const held = heldFor(slug);
    if (!held) return;
    const look = async () => {
      const { check, settleMissing } = await import("@/lib/downloads/upkeep");
      const { downloads } = await import("@/lib/downloads/downloader");
      await check(held.osmId);
      for (const missing of await downloads.resume()) await settleMissing(missing);
    };
    look().catch((error) => console.error("downloads", error));
  }, [slug]);

  // A save may have started the download before this was here to read that out.
  useEffect(() => {
    if (begun.current) setSaid(saying);
    begun.current = false;
  });

  // The button that was tapped has gone: focus goes to the words in its place. A save leaves focus where it is.
  const tapped = useRef(false);
  useEffect(() => {
    if (asked && tapped.current) status.current?.focus();
    tapped.current = false;
  }, [asked]);

  // The button can also go by itself (signal lost, a repair that starts): if it had focus, the same.
  const hadFocus = useRef(false);
  useLayoutEffect(() => {
    if (!offer && hadFocus.current) {
      if (!covered) setSaid(lines[0]?.words ?? "");
      status.current?.focus();
    }
    hadFocus.current = false;
  });

  const download = () => {
    tapped.current = true;
    void start("waiting", async () => (await import("@/lib/downloads/downloader")).downloads.add(slug));
  };
  const update = (osmId: number) => {
    tapped.current = true;
    void start("updating", async () => (await import("@/lib/downloads/upkeep")).updateMap(osmId));
  };
  const onTap = () => {
    if (offer === "update" && entry) update(entry.osmId);
    else if (needsGuide) setGuide(true);
    else download();
  };

  return (
    <div className="dl" data-says data-boxed={state ? "" : undefined}>
      {lines.map((line) => <StatusLine key={line.icon} {...line} said={said === line.words || (covered && !stopped)} />)}
      {(state === "downloading" || state === "updating") && <div className="bar" aria-hidden="true"><span style={{ width: `${entry?.percent ?? 0}%` }} /></div>}
      {offer && !(starter && needsGuide) && (
        <button ref={(el) => () => { hadFocus.current = document.activeElement === el; }} type="button" className="btn" onClick={onTap}>
          {offer === "download" && <Icon id="i-download" small />}
          {ot(`dl.${offer}`)}
        </button>
      )}
      {stopped && <StatusLine {...STOPPED[stopped]} said={covered} />}
      {starter && needsGuide && <IosGuideNote onAnyway={download} />}
      {children}
      <p ref={status} className="visually-hidden" role="status" tabIndex={-1}>{said}</p>
      {!starter && <IosGuide open={guide} onClose={() => setGuide(false)} onAnyway={() => { setGuide(false); download(); }} />}
    </div>
  );
}

/** `said`: the status line has the same words, so this one is only for the eye. */
export function StatusLine({ icon, words, size, tone, said }: Line) {
  return <p className="status-line" data-state={tone ?? TONE[icon]} aria-hidden={said || undefined}><Icon id={icon} small />{words}{size && <span className="meta num">{size}</span>}</p>;
}
