/**
 * Small JSON values kept in localStorage on this device only. Storage can be blocked or full
 * (private browsing, site data turned off): then nothing is remembered, and nothing breaks.
 * What's read back is checked with a small hand-written guard, not Zod, to keep Zod out of first-load JS.
 */
export function readStored<T>(key: string, isValid: (v: unknown) => v is T): T | undefined {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return undefined;
    const value: unknown = JSON.parse(raw);
    return isValid(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

export function writeStored(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* not remembered this time */
  }
}

export function clearStored(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    /* nothing to clear */
  }
}
