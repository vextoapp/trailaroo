// A readable hint that this browser has a session, so pages only ask the API about the person when there is one.
// Holds no data; the real session is the API's HttpOnly cookie. Tiny on purpose: it's in first-load JS.
import { identifyMember } from "./lighthouse";

const NAME = "ta_signed_in";
/** Fired on window by markSignedIn, so the recorder's uploader can send what waited for a sign-in. */
export const SIGNED_IN_EVENT = "ta-signed-in";

export const isSignedIn = (): boolean => typeof document !== "undefined" && document.cookie.split("; ").includes(`${NAME}=1`);

/**
 * The last account the logbook saw while signed in (lib/recorder/hike.ts), so it can tell whose hikes to show offline.
 * Cleared whenever the session changes or ends, so it can never stand in for the next person.
 */
export const LOGBOOK_ACCOUNT_KEY = "ta-logbook-account";

export function markSignedIn(on: boolean): void {
  try {
    localStorage.removeItem(LOGBOOK_ACCOUNT_KEY);
  } catch {
    /* storage blocked: nothing was kept */
  }
  // biome-ignore lint/suspicious/noDocumentCookie: a plain flag cookie; the Cookie Store API isn't in Safari.
  document.cookie = `${NAME}=${on ? "1" : ""}; Path=/; Max-Age=${on ? 60 * 60 * 24 * 60 : 0}; SameSite=Lax${location.protocol === "https:" ? "; Secure" : ""}`;
  void identifyMember(on);
  window.dispatchEvent(new Event(SIGNED_IN_EVENT));
}
