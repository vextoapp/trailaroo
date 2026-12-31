// A readable hint that this browser has a session, so pages only ask the API about the person when there is one.
// Holds no data; the real session is the API's HttpOnly cookie. Tiny on purpose: it's in first-load JS.
import { identifyMember } from "./lighthouse";

const NAME = "ta_signed_in";
/** Fired on window by markSignedIn, so the recorder's uploader can send what waited for a sign-in. */
export const SIGNED_IN_EVENT = "ta-signed-in";

export const isSignedIn = (): boolean => typeof document !== "undefined" && document.cookie.split("; ").includes(`${NAME}=1`);

/**
 * The last account seen while signed in (lib/account.ts), so the logbook can tell whose hikes to show offline and a
 * hike started offline knows its owner. Kept with the session it was seen in, so it can never stand in for the next person.
 */
export const LOGBOOK_ACCOUNT_KEY = "ta-logbook-account";

/**
 * Changes whenever markSignedIn runs, in this tab or any other (it's in localStorage). The account an answer was
 * about may not be the one signed in now if this changed while it was on its way, so such answers are dropped.
 */
const SESSION_KEY = "ta-session";
const newEpoch = () => `${Date.now()}-${Math.random()}`;
// Storage blocked: only this tab's changes are seen. Random, never shared: a marker from another tab never matches.
let thisTab = newEpoch();
/** The marker can't be trusted to follow sign-ins: a write failed here, or another tab said one failed there. */
let unshared = false;
/** Fired on window when another tab says the marker can't be trusted. */
const SESSION_EVENT = "ta-session-change";
/**
 * Says "unshared" to the other tabs when this tab couldn't write the marker (storage reads but won't write), since
 * they'd otherwise trust the marker it didn't change. Without BroadcastChannel they aren't told.
 */
const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel(SESSION_KEY) : undefined;
(channel as { unref?: () => void } | undefined)?.unref?.(); // Node (tests): don't keep the process alive
channel?.addEventListener("message", (e) => {
  if (e.data !== "unshared") return;
  unshared = true;
  if (typeof window !== "undefined") window.dispatchEvent(new Event(SESSION_EVENT));
});

export function sessionEpoch(): string {
  try {
    return localStorage.getItem(SESSION_KEY) ?? thisTab;
  } catch {
    return thisTab;
  }
}

/**
 * Whether sessionEpoch follows every sign-in in every tab. When storage is blocked, or a write of it failed here or
 * in another tab, it doesn't, so no answer about the account can be tied to the session now (lib/account.ts treats it
 * as unknown). A later write that works here trusts it again.
 */
export function sessionShared(): boolean {
  try {
    localStorage.getItem(SESSION_KEY);
    return !unshared;
  } catch {
    return false;
  }
}

/** Calls `fn` when the session changes in this tab or another. Returns the unsubscribe. */
export function onSessionChange(fn: () => void): () => void {
  const other = (e: StorageEvent) => e.key === SESSION_KEY && fn();
  window.addEventListener("storage", other);
  window.addEventListener(SIGNED_IN_EVENT, fn);
  window.addEventListener(SESSION_EVENT, fn);
  return () => {
    window.removeEventListener("storage", other);
    window.removeEventListener(SIGNED_IN_EVENT, fn);
    window.removeEventListener(SESSION_EVENT, fn);
  };
}

const accountNow = (epoch: string, id: string) => JSON.stringify({ epoch, id });
/** Whether `id` is already the account known for this session. */
function sameSession(id: string): boolean {
  try {
    return !unshared && isSignedIn() && localStorage.getItem(LOGBOOK_ACCOUNT_KEY) === accountNow(sessionEpoch(), id);
  } catch {
    return false;
  }
}

/**
 * `id`: the account, when it's known, so what's written before the API is next asked has an owner (lib/account.ts reads
 * it). The account already known for this session is still the same session: what waits for it keeps waiting for it.
 */
export function markSignedIn(on: boolean, id?: string): void {
  const same = on && id && sameSession(id);
  // Before the marker: other tabs look at it as soon as that changes.
  // biome-ignore lint/suspicious/noDocumentCookie: a plain flag cookie; the Cookie Store API isn't in Safari.
  document.cookie = `${NAME}=${on ? "1" : ""}; Path=/; Max-Age=${on ? 60 * 60 * 24 * 60 : 0}; SameSite=Lax${location.protocol === "https:" ? "; Secure" : ""}`;
  if (!same) startSession(on ? id : undefined);
  void identifyMember(on);
  window.dispatchEvent(new Event(SIGNED_IN_EVENT));
}

/**
 * The API named `id` for the session cookie, asked while the session was `asOf`. The first name for a session keeps it, so
 * what was written in it is still theirs; another account than the one known is a new session. An answer that crossed a
 * sign-in is dropped, and names no one if the marker couldn't follow them all.
 */
export function nameAccount(asOf: string, id: string): void {
  if (sessionEpoch() !== asOf) return;
  if (!sessionShared()) {
    if (isSignedIn()) markSignedIn(true); // signed out since, maybe: then an old answer doesn't sign anyone back in
    return;
  }
  try {
    const seen = JSON.parse(localStorage.getItem(LOGBOOK_ACCOUNT_KEY) ?? "null") as { epoch?: string } | null;
    if (isSignedIn() && seen?.epoch !== asOf) {
      localStorage.setItem(LOGBOOK_ACCOUNT_KEY, accountNow(asOf, id));
      window.dispatchEvent(new Event(SIGNED_IN_EVENT));
      return;
    }
  } catch {
    // Unreadable or full: a new session, below.
  }
  markSignedIn(true, id);
}

function startSession(id: string | undefined): void {
  thisTab = newEpoch();
  try {
    localStorage.setItem(SESSION_KEY, thisTab);
    if (id) localStorage.setItem(LOGBOOK_ACCOUNT_KEY, accountNow(thisTab, id));
    else localStorage.removeItem(LOGBOOK_ACCOUNT_KEY);
    unshared = false;
  } catch {
    // Not kept: other tabs still see the old marker, so they're told it can't be trusted.
    unshared = true;
    channel?.postMessage("unshared");
  }
}
