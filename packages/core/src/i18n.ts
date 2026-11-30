import { DEFAULT_LOCALE } from "./config";
import enAU from "./messages/en-AU.json";

export type MessageKey = keyof typeof enAU;

/** Build a lookup over one catalogue. Fills {placeholders}. */
export function translator<C extends Record<string, string>>(catalog: C) {
  return (key: keyof C & string, vars: Record<string, string | number> = {}): string =>
    (catalog[key] as string).replace(/\{(\w+)\}/g, (m, name: string) => (name in vars ? String(vars[name]) : m));
}

const lookup = translator(enAU);
const catalogs: Record<string, typeof lookup> = { "en-AU": lookup };

/** Look up a user-facing string and fill {placeholders}. Every UI string goes through here. */
export function t(key: MessageKey, vars: Record<string, string | number> = {}, locale = DEFAULT_LOCALE): string {
  return (catalogs[locale] ?? lookup)(key, vars);
}
