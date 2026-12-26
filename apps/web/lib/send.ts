// Sends a write through the outbox and waits for its answer (for writes whose result the screen needs, like a new list's id).
import { v7 as uuidv7 } from "uuid";
import type { Writer } from "./account";
import { outbox, type WriteMethod } from "./outbox";

export type Sent = { ok: true; body: unknown } | { ok: false; error: string };

/** The API's answer, or "queued" when it didn't come within `waitMs` (offline: the outbox sends it later). */
export async function sendAndWait(req: { method: WriteMethod; path: string; body?: unknown } & Writer, waitMs = 8000): Promise<Sent | "queued"> {
  const box = outbox();
  const key = uuidv7(); // known before sending, so only this write's answer counts
  let off = () => {};
  const result = new Promise<Sent | "queued">((resolve) => {
    off = box.subscribe((ev) => {
      if (ev.type === "sent" && ev.key === key) resolve({ ok: true, body: ev.body });
      if (ev.type === "failed" && ev.key === key) resolve({ ok: false, error: ev.error });
    });
    setTimeout(() => resolve("queued"), waitMs);
  });
  await box.enqueue({ ...req, key });
  const r = await result;
  off();
  return r;
}
