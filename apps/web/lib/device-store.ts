import type { ZodMiniType } from "zod/mini";
import * as z from "zod/mini";

/** A number within ±limit (180 for longitude, 90 for latitude). Shared by the stored-value schemas. */
export const coord = (limit: number) => z.number().check(z.gte(-limit), z.lte(limit));

/**
 * Small JSON values kept in localStorage on this device only. Storage can be blocked or full
 * (private browsing, site data turned off): then nothing is remembered, and nothing breaks.
 * What's read back is checked with a zod/mini schema (the full Zod stays out of first-load JS).
 */
export function readStored<T>(key: string, schema: ZodMiniType<T>): T | undefined {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return undefined;
    const parsed = schema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** False when it couldn't be kept this time. */
export function writeStored(key: string, value: unknown): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export function clearStored(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    /* nothing to clear */
  }
}
