// Which trails the signed-in person has saved, for Save buttons. Tiny on purpose: Save buttons are in first-load JS.
import { useEffect, useState } from "react";
import { track } from "./lighthouse";
import { isSignedIn, onSessionChange, sessionEpoch, sessionShared } from "./signed-in";

const listeners = new Set<() => void>();
/** Whose the rest is: it's all about one session. */
let session: string | undefined;
/** Goes up when it's forgotten. */
let turn = 0;
let asked = false;
/** The server's list, once it has answered. */
let saved: Set<string> | undefined;
/** Changed here: the list may have been asked for before that, so its answer doesn't undo it. */
const changed = new Map<string, boolean>();

/** Forgets the last person's, if someone else is signed in now. */
function current(): void {
  if (session !== sessionEpoch()) {
    session = sessionEpoch();
    turn++;
    asked = false;
    saved = undefined;
    changed.clear();
  }
}

// The marker may stay the same for the next person when it can't be written.
if (typeof window !== "undefined") onSessionChange(() => { if (!sessionShared()) session = undefined; });

function load(): void {
  current();
  if (asked || !isSignedIn()) return;
  asked = true;
  const asOf = turn;
  fetch("/v1/me/saved", { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : []))
    .then((slugs: unknown) => {
      current();
      if (turn !== asOf) return load();
      saved = new Set(Array.isArray(slugs) ? slugs.filter((s): s is string => typeof s === "string") : []);
      for (const l of listeners) l();
    })
    .catch(() => {});
}

/** Marks a trail saved or not here at once (the outbox sends the change). Undefined: as the server has it. */
export function setSaved(slug: string, on: boolean | undefined): void {
  if (on && !isSaved(slug)) track("trail_saved"); // once per trail saved, not per extra list it's added to
  current();
  if (on === undefined) changed.delete(slug);
  else changed.set(slug, on);
  for (const l of listeners) l();
}

/** The same as `useSaved`, at this moment. */
export const isSaved = (slug: string): boolean => (savedHere(slug) ?? savedThere(slug)) === true;
/** What was last done about it here, if anything. */
export function savedHere(slug: string): boolean | undefined {
  current();
  return changed.get(slug);
}
/** What the server's list says, once it has answered. */
export function savedThere(slug: string): boolean | undefined {
  current();
  return saved?.has(slug);
}

/** Whether this trail is in any of your lists; false when signed out. Loads the list once per page and person, after idle. */
export function useSaved(slug: string): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const update = () => setOn(isSaved(slug));
    const look = () => {
      update();
      const idle = window.requestIdleCallback ?? ((cb: () => void) => setTimeout(cb, 200));
      idle(load);
    };
    listeners.add(update);
    look();
    const off = onSessionChange(look);
    return () => {
      listeners.delete(update);
      off();
    };
  }, [slug]);
  return on;
}
