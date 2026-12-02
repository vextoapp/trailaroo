// Sends a write through the outbox and waits for its answer (for writes whose result the screen needs, like a new list's id).
import { outbox, type WriteMethod } from "./outbox";

export type Sent = { ok: true; body: unknown } | { ok: false; error: string };

/** The API's answer, or "queued" when it didn't come within `waitMs` (offline: the outbox sends it later). */
export async function sendAndWait(req: { method: WriteMethod; path: string; body?: unknown }, waitMs = 8000): Promise<Sent | "queued"> {
  const box = outbox();
  let key = "";
  const early: Sent[] = [];
  let settle: ((r: Sent | "queued") => void) | undefined;
  const off = box.subscribe((ev) => {
    if ((ev.type === "sent" || ev.type === "failed") && (!key || ev.key === key)) {
      const r: Sent = ev.type === "sent" ? { ok: true, body: ev.body } : { ok: false, error: ev.error };
      if (!key) early.push(r);
      else settle?.(r);
    }
  });
  key = await box.enqueue(req);
  const result = await new Promise<Sent | "queued">((resolve) => {
    settle = resolve;
    if (early.length) resolve(early[early.length - 1] as Sent);
    setTimeout(() => resolve("queued"), waitMs);
  });
  off();
  return result;
}
