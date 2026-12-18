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
let thisTab = "0"; // storage blocked: only this tab's changes are seen
let stored = true;
export function sessionEpoch(): string {
  try {
    return localStorage.getItem(SESSION_KEY) ?? thisTab;
  } catch {
    return thisTab;
  }
}

/**
 * Whether sessionEpoch is shared by every tab. When storage is blocked it isn't: a sign-in in another tab goes
 * unseen, so no answer about the account can be tied to the session now (lib/account.ts treats it as unknown).
 */
export function sessionShared(): boolean {
  try {
    localStorage.getItem(SESSION_KEY);
    return stored;
  } catch {
    return false;
  }
}

/** Calls `fn` when the session changes in this tab or another. Returns the unsubscribe. */
export function onSessionChange(fn: () => void): () => void {
  const other = (e: StorageEvent) => e.key === SESSION_KEY && fn();
  window.addEventListener("storage", other);
  window.addEventListener(SIGNED_IN_EVENT, fn);
  return () => {
    window.removeEventListener("storage", other);
    window.removeEventListener(SIGNED_IN_EVENT, fn);
  };
}

export function markSignedIn(on: boolean): void {
  thisTab = `${Date.now()}-${Math.random()}`;
  try {
    localStorage.setItem(SESSION_KEY, thisTab);
    localStorage.removeItem(LOGBOOK_ACCOUNT_KEY);
  } catch {
    stored = false; // storage blocked: nothing was kept, and other tabs won't hear of this
  }
  // biome-ignore lint/suspicious/noDocumentCookie: a plain flag cookie; the Cookie Store API isn't in Safari.
  document.cookie = `${NAME}=${on ? "1" : ""}; Path=/; Max-Age=${on ? 60 * 60 * 24 * 60 : 0}; SameSite=Lax${location.protocol === "https:" ? "; Secure" : ""}`;
  void identifyMember(on);
  window.dispatchEvent(new Event(SIGNED_IN_EVENT));
}
