"use client";
import { DEFAULT_LOCALE } from "@trailaroo/core/client";
import { ct } from "@trailaroo/core/community-i18n";
import { ot } from "@trailaroo/core/offline-i18n";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Sheet } from "@/components/explore/sheet";
import { Icon } from "@/components/icon";
import { osmIdOf } from "@/lib/downloads/db";
import { downloads } from "@/lib/downloads/downloader";
import { autoOn, canDownload, setAutoOn } from "@/lib/downloads/index-store";
import { nameFromSlug } from "@/lib/downloads/on-phone";
import { updateMap } from "@/lib/downloads/upkeep";
import { isIosBrowser } from "@/lib/install";
import { trailCount } from "@/lib/list-text";
import { asksFirst, DeleteQuestion, dropSecondTap } from "./delete-question";
import DownloadStateBox, { oneLine, StatusLine, sizeOf } from "./download-state";
import { IosGuide } from "./ios-guide";
import { lookAfter } from "./look-after";
import { type KeepFocus, NotOnPhone, NotOnPhoneFailed, useSavedTrails, useTrailNames } from "./not-on-phone";
import { useOnline } from "./use-held";
import { type OnPhone, useOnPhone } from "./use-on-phone";

const gigabytes = new Intl.NumberFormat(DEFAULT_LOCALE, { style: "unit", unit: "gigabyte", maximumFractionDigits: 1 });
const quotaText = (bytes: number) => (bytes < 1_000_000_000 ? sizeOf(bytes) : oneLine(gigabytes.format(bytes / 1_000_000_000)));

/**
 * The trails kept on this phone, and the ones that could be (docs/mockups/saved.html). Everything here comes from the
 * phone's database, so it works with no signal and signed out. `account`: the person's lists, once they've been loaded.
 * `onTally`: what the link at the top of Saved says.
 */
export default function DownloadsSection({ account, onTally }: { account: unknown; onTally: (words?: string) => void }) {
  const { items, damaged = 0, trouble, room, caughtUp } = useOnPhone();
  const online = useOnline();
  const [able] = useState(canDownload);
  const saved = useSavedTrails(able && online ? account : undefined);
  const missing = items && saved.slugs?.filter((slug) => !items.some((item) => item.osmId === osmIdOf(slug)));
  const names = useTrailNames(Boolean(missing?.length || items?.some((item) => !item.name)));
  const nameOf = (slug: string) => names?.get(osmIdOf(slug)) ?? nameFromSlug(slug);

  /** Read out, about more than one row or one that has just gone. A row says the rest about itself. */
  const [news, setNews] = useState({ words: "", again: false });
  const say = useCallback((words: string) => setNews((last) => ({ words, again: last.words === words && !last.again })), []);
  const [asking, setAsking] = useState(false);
  const [askingFor, setAskingFor] = useState<{ osmId: number; name: string; unlisted?: boolean }>();
  if (askingFor && items && !items.some((item) => item.osmId === askingFor.osmId)) setAskingFor(undefined); // deleted in another tab
  const [updating, setUpdating] = useState(false);
  const [guideFor, setGuideFor] = useState<string[]>();
  const [showAll, setShowAll] = useState(false);
  const [lost, setLost] = useState<string[]>([]);
  /** What couldn't be done: by OSM number, or to all of them. */
  const [failed, setFailed] = useState<number | "all">();

  useEffect(() => void lookAfter(), []);

  const count = items && items.length + damaged;
  const size = room?.bytes === undefined ? undefined : sizeOf(room.bytes);
  useEffect(() => {
    onTally(count === undefined ? undefined : count === 0 ? ot("dl.noneYet") : size ? ot("dl.trailsAndSize", { trails: trailCount(count), size }) : trailCount(count));
  }, [count, size, onTally]);

  // Something that had focus can go: a row, or a button that no longer applies. What comes next takes it.
  const heading = useRef<HTMLHeadingElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const nextFocus = useRef<() => HTMLElement | null | undefined>(undefined);
  const keepFocus: KeepFocus = (next = () => heading.current) => (el: HTMLElement | null) => () => {
    if (el?.contains(document.activeElement)) nextFocus.current = next;
  };
  useLayoutEffect(() => {
    if (nextFocus.current && document.activeElement === document.body) (nextFocus.current() ?? heading.current)?.focus();
    nextFocus.current = undefined;
  });

  // A row goes as soon as it's out of the database; clearing its pieces can wait behind a download.
  const deleting = useRef(new Map<number, string>());
  const deletingAll = useRef(false);
  useEffect(() => {
    if (!items) return;
    if (deletingAll.current && items.length + damaged === 0) {
      deletingAll.current = false;
      deleting.current.clear();
      return say(ot("dl.deletedAll"));
    }
    for (const [osmId, name] of deleting.current) {
      if (items.some((item) => item.osmId === osmId)) continue;
      deleting.current.delete(osmId);
      say(ot("dl.about", { name, words: ot("dl.deleted") }));
    }
  }, [items, damaged, say]);

  const remove = (osmId: number, name: string) => {
    setFailed(undefined);
    deleting.current.set(osmId, name);
    downloads.remove(osmId).catch((error) => {
      console.error("downloads", error);
      deleting.current.delete(osmId);
      setFailed(osmId);
      say(ot("dl.about", { name, words: ot("dl.deleteFailed") }));
    });
  };
  const removeAll = () => {
    setFailed(undefined);
    deletingAll.current = true;
    downloads.removeAll().catch((error) => {
      console.error("downloads", error);
      deletingAll.current = false;
      setFailed("all");
      say(ot("dl.deleteAllFailed"));
    });
  };
  const updateAll = async () => {
    setUpdating(true);
    await updateMap();
    setUpdating(false);
  };

  const download = useCallback((slugs: string[], about: string) => {
    setLost([]);
    say(ot("dl.about", { name: about, words: ot("dl.waiting") }));
    // All are written down at once, so closing the app loses none. The downloader takes one at a time.
    for (const slug of slugs) {
      downloads.add(slug).catch((error) => {
        console.error("downloads", error);
        setLost((all) => [...all, slug]);
        say(ot("dl.about", { name: about, words: ot("dl.failed") }));
      });
    }
  }, [say]);
  const aboutThese = (slugs: string[]) => (slugs.length === 1 && slugs[0] ? nameOf(slugs[0]) : trailCount(slugs.length));
  const onDownload = (slugs: string[]) => (isIosBrowser() ? setGuideFor(slugs) : download(slugs, aboutThese(slugs)));

  const toUpdate = items?.filter(({ entry }) => !entry.unlisted && (entry.state === "newer-map" || entry.state === "updating")).length ?? 0;
  return (
    <section className="section downloads" id="downloads" aria-labelledby="dl-h">
      <div className="section-head">
        <h2 id="dl-h" ref={heading} tabIndex={-1}>{ct("saved.downloads")}</h2>
        {online && !updating && toUpdate > 1 && <button type="button" className="btn" ref={keepFocus()} onClick={() => void updateAll()}>{ot("dl.updateAll")}</button>}
      </div>
      {!items && <NoAnswer trouble={able ? trouble : "cannot"} />}
      {count === 0 && <p className="card card-pad">{ot(able ? "dl.none" : "dl.cannot")}</p>}
      {items && count !== 0 && (
        <>
          <Storage room={room} shared={items.length > 1} />
          {damaged > 0 && <p className="notice">{damaged === 1 ? ot("dl.damagedOne") : ot("dl.damagedMany", { count: damaged })}</p>}
          {items.length > 0 && <ul className="rows" ref={list}>
            {items.map(({ osmId, slug, name = nameOf(slug), entry }, i) => (
              <li key={osmId} className="row" ref={keepFocus(() => [...(list.current?.querySelectorAll<HTMLElement>("li > button") ?? [])].at(Math.min(i, items.length - 2)))}>
                <DownloadStateBox slug={slug} inList={{ name, entry, caughtUp }}>
                  {failed === osmId && <StatusLine icon="i-alert" words={ot("dl.deleteFailed")} />}
                </DownloadStateBox>
                <button
                  type="button"
                  className="btn btn-icon btn-quiet"
                  aria-label={ot("dl.deleteName", { name })}
                  // The next row's button takes this one's place and its focus: a double tap or a held Enter deletes one only.
                  onKeyDown={(e) => { if (e.repeat && e.key === "Enter") e.preventDefault(); }}
                  onClick={(e) => {
                    if (e.detail > 1) return;
                    if (asksFirst(entry)) setAskingFor({ osmId, name, unlisted: entry.unlisted });
                    else remove(osmId, name);
                  }}
                >
                  <Icon id="i-close" small />
                </button>
              </li>
            ))}
          </ul>}
          <div className="dl">
            <button type="button" className="btn" ref={keepFocus()} onClick={() => setAsking(true)}>{ot("dl.deleteAll")}</button>
            {failed === "all" && <StatusLine icon="i-alert" words={ot("dl.deleteAllFailed")} />}
          </div>
        </>
      )}

      {missing && missing.length > 0 && names && <NotOnPhone trails={missing.map((slug) => ({ slug, name: nameOf(slug) }))} all={showAll} onShowAll={() => setShowAll(true)} lost={lost} onDownload={onDownload} keepFocus={keepFocus} />}
      <NotOnPhoneFailed failed={saved.failed} asking={saved.asking ?? false} onRetry={saved.retry} keepFocus={keepFocus} />

      {able && <AutoSetting />}
      {isIosBrowser() && room && !room.isProtected && (
        <div className="notice" role="note">
          <Icon id="i-info" />
          <div><strong>{ot("dl.iphoneTitle")}</strong> {ot("dl.iphoneBody")}</div>
        </div>
      )}

      <p className="visually-hidden" role="status">{news.words}{news.again && "\u00a0" /* or the same words twice aren't read out twice */}</p>
      {askingFor && <div ref={keepFocus()}><DeleteQuestion name={askingFor.name} unlisted={askingFor.unlisted} onDelete={() => remove(askingFor.osmId, askingFor.name)} onClose={() => setAskingFor(undefined)} /></div>}
      <Sheet open={asking} onClose={() => setAsking(false)} title={ot("dl.deleteAllTitle")}>
        <p>{ot("dl.deleteAllBody")}</p>
        <div className="actions">
          <button type="button" className="btn" onClick={(e) => e.currentTarget.closest("dialog")?.close()}>{ot("dl.deleteAllKeep")}</button>
          <button
            type="button"
            className="btn btn-danger"
            onClick={(e) => {
              if (e.detail > 1) return; // as in DeleteQuestion
              e.currentTarget.closest("dialog")?.close();
              dropSecondTap();
              removeAll();
            }}
          >
            {ot("dl.deleteAll")}
          </button>
        </div>
      </Sheet>
      <IosGuide open={guideFor !== undefined} many={guideFor !== undefined && guideFor.length > 1} onClose={() => setGuideFor(undefined)} onAnyway={() => { setGuideFor(undefined); if (guideFor) download(guideFor, aboutThese(guideFor)); }} />
    </section>
  );
}

/** While the phone's database hasn't answered, that's what is said, never that there are no downloads. */
function NoAnswer({ trouble }: { trouble: OnPhone["trouble"] | "cannot" }) {
  if (!trouble) return <p className="meta" role="status">{ct("saved.downloadsLoading")}</p>;
  return <p className="notice" data-severity={trouble === "unreadable" ? "danger" : undefined} role="status">{trouble === "slow" ? ct("saved.downloadsSlow") : ot(`dl.${trouble}`)}</p>;
}

function Storage({ room, shared }: { room: OnPhone["room"]; shared: boolean }) {
  if (!room) return <div className="card card-pad storage"><p>&nbsp;</p><div className="bar" /></div>;
  const { bytes, quota, isProtected } = room;
  if (bytes === undefined) return null;
  return (
    <div className="card card-pad storage">
      <p><strong>{sizeOf(bytes)}</strong>{quota ? ` ${ot("dl.ofQuota", { quota: quotaText(quota) })}` : ""}</p>
      {quota ? <div className="bar" aria-hidden="true"><span style={{ width: `${Math.min(100, (100 * bytes) / quota)}%` }} /></div> : null}
      {shared && <p className="meta">{ot("dl.sharedOnce")}</p>}
      {isProtected && <p className="meta">{ot("dl.protected")}</p>}
    </div>
  );
}

function AutoSetting() {
  const [on, setOn] = useState(autoOn);
  const change = (next: boolean) => {
    setAutoOn(next);
    setOn(autoOn()); // as it was, if it couldn't be kept
  };
  return (
    <ul className="rows">
      <li className="row">
        <label htmlFor="auto-dl"><strong>{ot("dl.auto")}</strong><span className="meta">{ot("dl.autoMeta")}</span></label>
        <input id="auto-dl" className="switch" type="checkbox" role="switch" aria-checked={on} checked={on} onChange={(e) => change(e.target.checked)} />
      </li>
    </ul>
  );
}
