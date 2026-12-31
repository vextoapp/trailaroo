// Which trails the signed-in person has saved, for Save buttons. Tiny on purpose: Save buttons are in first-load JS.
import { useEffect, useState } from "react";
import { track } from "./lighthouse";
import { isSignedIn, sessionEpoch } from "./signed-in";

let loaded: Promise<Set<string>> | undefined;
const listeners = new Set<() => void>();
let saved = new Set<string>();
/** Changed here: the list may have been asked for before that, so its answer doesn't undo it. Only for who was signed in then. */
const changed = new Map<string, { on: boolean; session: string }>();

const mark = (slug: string, on: boolean) => (on ? saved.add(slug) : saved.delete(slug));

function load(): Promise<Set<string>> {
  loaded ??= fetch("/v1/me/saved", { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : []))
    .then((slugs: unknown) => {
      saved = new Set(Array.isArray(slugs) ? slugs.filter((s): s is string => typeof s === "string") : []);
      for (const [slug, { on, session }] of changed) if (session === sessionEpoch()) mark(slug, on);
      for (const l of listeners) l();
      return saved;
    })
    .catch(() => saved);
  return loaded;
}

/** Marks a trail saved or not here at once (the outbox sends the change). */
export function setSaved(slug: string, on: boolean): void {
  if (on && !saved.has(slug)) track("trail_saved"); // once per trail saved, not per extra list it's added to
  saved = new Set(saved);
  changed.set(slug, { on, session: sessionEpoch() });
  mark(slug, on);
  for (const l of listeners) l();
}

/** The same as `useSaved`, at this moment. */
export const isSaved = (slug: string): boolean => saved.has(slug);

/** Whether this trail is in any of your lists; false when signed out. Loads the list once per page, after idle. */
export function useSaved(slug: string): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const update = () => setOn(saved.has(slug));
    listeners.add(update);
    update();
    if (isSignedIn()) {
      const idle = window.requestIdleCallback ?? ((cb: () => void) => setTimeout(cb, 200));
      idle(() => void load());
    }
    return () => {
      listeners.delete(update);
    };
  }, [slug]);
  return on;
}
