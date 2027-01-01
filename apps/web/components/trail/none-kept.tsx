"use client";
import { useSyncExternalStore } from "react";
import { dayOf } from "@/lib/downloads/day-of";

const never = () => () => {};
const savedAt = () => document.documentElement.dataset.savedAt;

/** On a kept page with no reports left (globals.css), when it was saved. `words` come from the server: the catalogue stays out of first-load JS. */
export function NoneKept({ words }: { words: string }) {
  const at = useSyncExternalStore(never, savedAt, () => undefined);
  return at ? <p className="meta none-kept">{words.replace("{date}", dayOf(Number(at)))}</p> : null;
}
