"use client";
import { type ApiList, apiListsSchema } from "@trailaroo/core/api";
import { t } from "@trailaroo/core/client";
import { ct } from "@trailaroo/core/community-i18n";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useRef, useState } from "react";
import { isWanted } from "@/components/downloads/look-after";
import { useStart } from "@/components/downloads/use-held";
import { Sheet } from "@/components/explore/sheet";
import { Icon } from "@/components/icon";
import { mayAutoDownload, useCanShow } from "@/lib/downloads/index-store";
import { trailCount, visibilityLabel } from "@/lib/list-text";
import { outbox } from "@/lib/outbox";
import { savedHere, savedThere, setSaved } from "@/lib/saved";
import { sessionEpoch } from "@/lib/signed-in";
import { useLazy } from "@/lib/use-lazy";

const ListFormSheet = dynamic(() => import("./list-form-sheet"), { ssr: false });
const loadDownload = () => import("./downloads/save-download");
/** On weak signal a request can hang without failing. As in Saved. */
const LISTS_LIMIT_MS = 10_000;

/** Saved to Favourites, and the other lists to add the trail to (docs/mockups/list.html). Opening it saves to Favourites, and saving downloads the trail. */
export default function SaveSheet({ slug, name, onClose }: { slug: string; name: string; onClose: () => void }) {
  const [lists, setLists] = useState<ApiList[]>();
  const [creating, setCreating] = useState(false);
  const [offline, setOffline] = useState(false);

  const starter = useStart(slug);
  const { start } = starter;
  const Download = useLazy(loadDownload, useCanShow(slug));

  const [session] = useState(sessionEpoch);
  const inside = useRef<HTMLButtonElement>(null);
  /** Whether someone else has signed in since it opened. Then it closes (the dialog itself, for the focus), and nothing in it counts. */
  const isOver = useCallback(() => {
    if (sessionEpoch() === session) return false;
    const sheet = inside.current?.closest("dialog");
    for (const dialog of [...(sheet?.querySelectorAll("dialog") ?? []), sheet]) dialog?.close();
    return true;
  }, [session]);

  /** Whatever comes of it, the trail is saved. */
  const download = useCallback(() => {
    if (isWanted(slug) && mayAutoDownload("save")) void start("waiting", async () => (await import("@/lib/downloads/downloader")).downloads.add(slug));
  }, [slug, start]);

  /** Whether it was saved when this opened, by what was done here before or else by the server's list: the lists made here don't count. */
  const before = useRef(savedHere(slug));
  const wasSaved = useCallback(() => before.current ?? savedThere(slug), [slug]);

  /** Favourites by trail alone, for when the lists aren't known. Queued until there's signal. A trail that's in a list already stays as it is. */
  const saveUnseen = useCallback(() => {
    if (wasSaved()) return;
    before.current = true;
    void outbox().enqueue({ method: "PUT", path: `/v1/me/favourites/${slug}` });
    setSaved(slug, true);
    download();
  }, [slug, download, wasSaved]);

  /** The lists haven't answered, and nothing has been saved in their place. */
  const waiting = useRef(true);
  /** All the lists are here, not just those made here. */
  const [known, setKnown] = useState(false);
  const allHere = useRef(false);
  /** They won't be. */
  const [lost, setLost] = useState(false);
  /** The lists unticked here. Before all of them are here that's a choice not to save it: Favourites isn't added. */
  const [unticked, setUnticked] = useState<readonly string[]>([]);
  const refused = useRef(false);
  const toggle = useCallback((list: ApiList, on: boolean) => {
    if (isOver()) return;
    void outbox().enqueue({ method: on ? "PUT" : "DELETE", path: `/v1/lists/${list.id}/items/${slug}` });
    setLists((all) => {
      const next = (all ?? []).map((l) => (l.id === list.id ? { ...l, contains: on, count: l.count + (on ? 1 : -1) } : l));
      setSaved(slug, next.some((l) => l.contains) || (allHere.current ? false : before.current));
      return next;
    });
    if (!on) {
      setUnticked((ids) => [...ids, list.id]);
      if (!allHere.current) refused.current = true;
      return;
    }
    setSaved(slug, true); // the sheet may close before the lists are drawn again
    download();
  }, [slug, download, isOver]);

  /** Lists made here before the others are. */
  const made = useRef(new Set<string>());
  useEffect(() => {
    let alive = true;
    const wanted = () => alive && waiting.current && !isOver();
    fetch(`/v1/me/lists?trail=${encodeURIComponent(slug)}`, { cache: "no-store", signal: AbortSignal.timeout(LISTS_LIMIT_MS) })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((body: unknown) => {
        if (!wanted()) return;
        const all = apiListsSchema.parse(body);
        waiting.current = false;
        allHere.current = true;
        setKnown(true);
        const others = all.filter((l) => !made.current.has(l.id)); // those made here are as they were left
        setLists((had = []) => [...others, ...had]);
        const fav = others.find((l) => l.system === "favourites");
        if (fav && !refused.current && !others.some((l) => l.contains)) toggle(fav, true); // a first tap on Save means "save it"
      })
      .catch(() => {
        if (!wanted()) return;
        waiting.current = false;
        setLost(true);
        if (refused.current) return;
        saveUnseen();
        setOffline(true);
      });
    return () => {
      alive = false;
    };
  }, [slug, toggle, saveUnseen, isOver]);

  /** Closed before the lists answered: the sheet has said it's saved, so it is. Not for whoever has signed in since. */
  const close = () => {
    if (waiting.current && !refused.current && sessionEpoch() === session) saveUnseen();
    waiting.current = false;
    onClose();
  };

  /** In any list, once that's known. If nothing can say, it isn't, as on the button. */
  const saved = lists?.some((l) => l.contains) || (known ? false : offline || (lists && (wasSaved() ?? (lost ? false : undefined))));
  const fav = lists?.find((l) => l.system === "favourites");
  // Until the lists load, opening the sheet has just saved it.
  const inFavourites = known ? fav?.contains : offline || !unticked.length;
  const title = inFavourites ? ct("save.title") : fav && unticked.includes(fav.id) ? ct("save.titleRemoved") : t(saved ? "save.saved" : "save.save", { name });

  return (
    <Sheet open onClose={close} title={title} foot={<button type="button" className="btn btn-primary" onClick={(e) => e.currentTarget.closest("dialog")?.close()}>{ct("save.done")}</button>}>
      {offline && <p className="meta">{ct("save.offline")}</p>}
      {Download !== "none" && (Download && saved !== undefined ? <Download slug={slug} name={name} saved={saved} starter={starter} /> : <div className="dl" />)}
      {lists && (
        <fieldset className="field">
          <legend>{ct("save.alsoAdd", { trail: name })}</legend>
          <ul className="rows">
            {lists.map((l) => (
              <li key={l.id}>
                <label className="row check-row">
                  <input type="checkbox" checked={Boolean(l.contains)} onChange={(e) => toggle(l, e.target.checked)} />
                  <span className="grow">
                    <strong>{l.system === "favourites" ? ct("saved.favourites") : l.name}</strong>
                    <span className="meta">{trailCount(l.count)} · {visibilityLabel(l.visibility)}</span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </fieldset>
      )}
      <button ref={inside} type="button" className="btn" onClick={() => setCreating(true)}>
        <Icon id="i-plus" small />
        {ct("save.newList")}
      </button>
      {/* Nested inside this sheet: hiding the Save sheet would close (and end) the whole flow. */}
      {creating && (
        <div style={{ display: "contents" }} onSubmitCapture={(e) => { if (isOver()) { e.preventDefault(); e.stopPropagation(); } }}>
          <ListFormSheet
            open
            onClose={() => setCreating(false)}
            onSaved={(list) => {
              setCreating(false);
              made.current.add(list.id);
              setLists((all) => [...(all ?? []), { ...list, contains: false }]);
              toggle({ ...list, contains: false }, true);
            }}
          />
        </div>
      )}
    </Sheet>
  );
}
