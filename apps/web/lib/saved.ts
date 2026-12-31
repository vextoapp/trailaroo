// Which trails the signed-in person has saved, for Save buttons. Tiny on purpose: Save buttons are in first-load JS.
import { useEffect, useState } from "react";
import { track } from "./lighthouse";
import { isSignedIn, onSessionChange, sessionEpoch } from "./signed-in";

const listeners = new Set<() => void>();
/** Whose the rest is: it's all about one session. */
let session: string | undefined;
let asked = false;
let saved = new Set<string>();
/** Changed here: the list may have been asked for before that, so its answer doesn't undo it. */
const changed = new Map<string, boolean>();

/** What's saved, as far as it's known, by whoever is signed in now. The last person's is forgotten. */
function current(): Set<string> {
  if (session !== sessionEpoch()) {
    session = sessionEpoch();
    asked = false;
    saved = new Set();
    changed.clear();
  }
  return saved;
}

const mark = (slug: string, on: boolean) => (on ? saved.add(slug) : saved.delete(slug));

function load(): void {
  current();
  if (asked || !isSignedIn()) return;
  asked = true;
  const asOf = session;
  fetch("/v1/me/saved", { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : []))
    .then((slugs: unknown) => {
      if (sessionEpoch() !== asOf) return load();
      saved = new Set(Array.isArray(slugs) ? slugs.filter((s): s is string => typeof s === "string") : []);
      for (const [slug, on] of changed) mark(slug, on);
      for (const l of listeners) l();
    })
    .catch(() => {});
}

/** Marks a trail saved or not here at once (the outbox sends the change). */
export function setSaved(slug: string, on: boolean): void {
  if (on && !isSaved(slug)) track("trail_saved"); // once per trail saved, not per extra list it's added to
  saved = new Set(current());
  changed.set(slug, on);
  mark(slug, on);
  for (const l of listeners) l();
}

/** The same as `useSaved`, at this moment. */
export const isSaved = (slug: string): boolean => current().has(slug);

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
