// Who is signed in, for code that must never act for the wrong person: the uploader, the outbox and the logbook.
// The session cookie is HttpOnly, so the API is asked; an answer is only taken for the session it was asked under
// (signed-in.ts > sessionEpoch), since another tab can sign in as someone else while it's on its way.
// Load only from lazy chunks (zod/mini).
import * as z from "zod/mini";
import { readStored, writeStored } from "./device-store";
import { isSignedIn, LOGBOOK_ACCOUNT_KEY, markSignedIn, sessionEpoch, sessionShared } from "./signed-in";

const meSchema = z.object({ id: z.string().check(z.minLength(1)) });
const storedSchema = z.object({ epoch: z.string(), id: z.string().check(z.minLength(1)) });
/** After an answer that wasn't an account (offline, a server error), wait this long before asking again. */
const ASK_AGAIN_MS = 60_000;
let known: { epoch: string; id: Promise<string | undefined> } | undefined;
let askAgainAt = 0;

async function ask(epoch: string): Promise<string | undefined> {
  try {
    const res = await fetch("/v1/me", { cache: "no-store" });
    // The session changed while asking: this answer may be about someone else, so ask about the session there is now.
    if (sessionEpoch() !== epoch) return signedInAccount();
    if (res.status === 401) {
      markSignedIn(false);
      return undefined;
    }
    const me = meSchema.safeParse(res.ok ? await res.json() : undefined);
    if (sessionEpoch() !== epoch) return signedInAccount();
    if (!me.success) return undefined;
    writeStored(LOGBOOK_ACCOUNT_KEY, { epoch, id: me.data.id });
    return me.data.id;
  } catch {
    return undefined;
  }
}

/**
 * The signed-in account's id, asked of the API once per session (every time if sessions can't be shared between tabs). Undefined when signed out, or when it can't be told
 * now (offline): then nothing is queued until it can. A 401 means the session ended, so the hint is cleared and
 * nothing is asked again until the next sign-in.
 */
export function signedInAccount(): Promise<string | undefined> {
  if (!isSignedIn()) {
    known = undefined;
    return Promise.resolve(undefined);
  }
  const epoch = sessionEpoch();
  // Another tab's sign-in can't be seen (storage blocked): an answer is never reused, so it can't be someone else's.
  if (!sessionShared()) {
    known = undefined;
    return ask(epoch);
  }
  if (!known || known.epoch !== epoch || (askAgainAt && Date.now() >= askAgainAt)) {
    askAgainAt = 0;
    const asked = ask(epoch);
    known = { epoch, id: asked };
    void asked.then((id) => {
      if (id === undefined && known?.id === asked) askAgainAt = Date.now() + ASK_AGAIN_MS;
    });
  }
  return known.id;
}

/** The account the API last named for this very session (so still right offline), or undefined. */
export function lastAccount(): string | undefined {
  const seen = readStored(LOGBOOK_ACCOUNT_KEY, storedSchema);
  return isSignedIn() && sessionShared() && seen?.epoch === sessionEpoch() ? seen.id : undefined;
}

/** Forget the account (signed in or out, or the API said the session ended). */
export const forgetAccount = () => {
  known = undefined;
  askAgainAt = 0;
};
