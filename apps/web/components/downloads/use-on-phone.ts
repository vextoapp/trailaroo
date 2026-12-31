import { useCallback, useEffect, useRef, useState } from "react";
import { openDownloads } from "@/lib/downloads/db";
import { downloads } from "@/lib/downloads/downloader";
import { downloadOf, entries, isRunning, subscribe } from "@/lib/downloads/index-store";
import { type Item, itemsOf, storedBytes } from "@/lib/downloads/on-phone";

/** How long the phone's database has to answer before the screen says it's slow. It's still listened for after that. */
const SLOW_MS = 5000;
/** Adding up reads every stored file, so it waits until the list has stayed the same this long. */
const SETTLED_MS = 1000;

/** `bytes` is undefined when what's stored can't be added up. */
type Room = { bytes?: number; quota?: number; isProtected: boolean };
/** `items` is undefined until the database has answered; `trouble` says why, once that's known. `damaged`: how many more there are that can't be read. */
export type OnPhone = { items?: Item[]; damaged?: number; trouble?: "slow" | "unreadable"; room?: Room };

async function measure(): Promise<Room> {
  const db = openDownloads();
  try {
    const [bytes, estimate, isProtected] = await Promise.all([
      storedBytes(db).catch((error) => console.error("downloads", error)),
      (async () => navigator.storage.estimate())().catch((): StorageEstimate => ({})), // Safari before 17 can't say
      (async () => navigator.storage.persisted())().catch(() => false),
    ]);
    return { bytes: bytes ?? undefined, quota: estimate.quota, isProtected };
  } finally {
    db.close();
  }
}

/** The quick list, with how far the one that's running has got. */
const listNow = (): Item["entry"][] => entries().map((e) => downloadOf(e.slug) ?? e);

/** For a database that stopped answering: the list has been told that nothing can be said to work (upkeep.ts). */
const asListed = (item: Item): Item => ({ ...item, entry: listNow().find((e) => e.osmId === item.osmId) ?? item.entry });

/**
 * The downloads in the phone's database, read again whenever they change in this tab or another, and when this tab comes
 * to the front: damaged ones aren't in the quick list, so another tab's Delete all may not change it. `caughtUp` reads them
 * once more and resolves when what's shown is what was read, or when it can't be.
 */
export function useOnPhone(): OnPhone & { caughtUp: () => Promise<void> } {
  const [found, setFound] = useState<OnPhone>({});
  const readRows = useRef<() => Promise<void>>(async () => {});
  useEffect(() => {
    let turn = 0; // only the latest reading counts
    let first = true; // the first adding up doesn't wait, and only that one
    let totalled = false;
    let had: { list: string; percent?: number } | undefined;
    const add = (more: OnPhone) => setFound((all) => ({ ...all, ...more }));
    const slow = setTimeout(() => add({ trouble: "slow" }), SLOW_MS);

    let waiting: (() => void)[] = [];
    const shown = () => {
      for (const done of waiting) done();
      waiting = [];
    };
    const read = async () => {
      const mine = ++turn;
      try {
        const { rows, damaged } = await downloads.readAll();
        clearTimeout(slow);
        if (mine !== turn) return;
        add({ items: itemsOf(rows, listNow()), damaged, trouble: undefined });
        shown();
        const isFirst = first;
        first = false;
        if (!isFirst) await new Promise((done) => setTimeout(done, SETTLED_MS));
        if (mine !== turn) return;
        const room = await measure();
        // The list may have changed since. The first total still shows, until a later one does.
        if (mine !== turn && (!isFirst || totalled)) return;
        totalled = true;
        add({ room });
      } catch (error) {
        console.error("downloads", error);
        clearTimeout(slow);
        if (mine !== turn) return;
        // None then may not be none now.
        setFound(({ items, damaged, room }) => (items && (items.length > 0 || damaged) ? { items: items.map(asListed), damaged, room } : { trouble: "unreadable" }));
        shown();
      }
    };
    const look = () => {
      const running = entries().find(isRunning);
      const now = { list: JSON.stringify(entries()), percent: running && downloadOf(running.slug)?.percent };
      const onlyFurther = had?.list === now.list && had.percent !== now.percent;
      had = now;
      if (!onlyFurther) return void read();
      // The rows are as they were, and reading them at every step would slow the download.
      const percent = now.percent;
      setFound((all) => ({ ...all, items: all.items?.map((item) => (item.osmId === running?.osmId ? { ...item, entry: { ...item.entry, percent } } : item)) }));
    };
    readRows.current = () => new Promise((done) => { waiting.push(done); void read(); });
    look();
    const stop = subscribe(look);
    const onFront = () => document.visibilityState === "visible" && void read();
    document.addEventListener("visibilitychange", onFront);
    return () => {
      turn = -1;
      shown();
      clearTimeout(slow);
      stop();
      document.removeEventListener("visibilitychange", onFront);
    };
  }, []);
  return { ...found, caughtUp: useCallback(() => readRows.current(), []) };
}
