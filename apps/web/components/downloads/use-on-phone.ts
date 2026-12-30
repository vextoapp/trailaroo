import { useEffect, useState } from "react";
import { openDownloads } from "@/lib/downloads/db";
import { downloads } from "@/lib/downloads/downloader";
import { downloadOf, entries, isRunning, subscribe } from "@/lib/downloads/index-store";
import { type Item, itemsOf, storedBytes } from "@/lib/downloads/on-phone";

/** How long the phone's database has to answer before the screen says it's slow. It's still listened for after that. */
const SLOW_MS = 5000;

/** `bytes` is undefined when what's stored can't be added up. */
type Room = { bytes?: number; quota?: number; isProtected: boolean };
/** `items` is undefined until the database has answered; `trouble` says why, once that's known. */
export type OnPhone = { items?: Item[]; trouble?: "slow" | "unreadable"; room?: Room };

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

/** The downloads in the phone's database, read again whenever they change in this tab or another. */
export function useOnPhone(): OnPhone {
  const [found, setFound] = useState<OnPhone>({});
  useEffect(() => {
    let turn = 0; // only the latest reading counts
    let had: { list: string; percent?: number } | undefined;
    const add = (more: OnPhone) => setFound((all) => ({ ...all, ...more }));
    const slow = setTimeout(() => add({ trouble: "slow" }), SLOW_MS);

    const read = async () => {
      const mine = ++turn;
      try {
        const rows = await downloads.read();
        clearTimeout(slow);
        if (mine !== turn) return;
        add({ items: itemsOf(rows, listNow()), trouble: undefined });
        const room = await measure();
        if (mine === turn) add({ room });
      } catch (error) {
        console.error("downloads", error);
        clearTimeout(slow);
        if (mine === turn) setFound(({ items, room }) => (items ? { items: items.map(asListed), room } : { trouble: "unreadable" }));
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
    look();
    const stop = subscribe(look);
    return () => {
      turn = -1;
      clearTimeout(slow);
      stop();
    };
  }, []);
  return found;
}
