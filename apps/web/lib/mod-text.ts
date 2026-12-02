// Words for moderation items and your own contributions (the API sends codes; the screen words them).
import { type ApiContribution, type ApiModItem, REMOVE_REASONS } from "@trailaroo/core/api";
import { DEFAULT_LOCALE } from "@trailaroo/core/client";
import { ct } from "@trailaroo/core/community-i18n";

export type Key = Parameters<typeof ct>[0];
/** The launch region's time zone, as on condition reports. */
const dateFmt = new Intl.DateTimeFormat(DEFAULT_LOCALE, { day: "numeric", month: "short", timeZone: "Australia/Sydney" });
const atFmt = new Intl.DateTimeFormat(DEFAULT_LOCALE, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Australia/Sydney" });
/** A string for a code the API sent, or the code itself if this catalogue doesn't know it (never a crash). */
export function say(key: string, vars: Record<string, string | number> = {}, fallback = key.split(".").at(-1) ?? key): string {
  try {
    return ct(key as Key, vars);
  } catch {
    return fallback;
  }
}
export const formatDate = (iso: string) => dateFmt.format(new Date(iso));
export const formatAt = (iso: string) => atFmt.format(new Date(iso));

const what = (kind: string | null) => (kind ? say(`cond.type.${kind}`) : "");
const field = (kind: string | null) => (kind ? say(`edit.field.${kind}`).toLowerCase() : "");
const isSuggestion = (t: string) => t === "suggestion" || t === "description";

/** "Review of Gibraltar Peak by @alexwalks" and the like. */
export function itemTitle(i: ApiModItem): string {
  const v = { trail: i.trail?.name ?? "", author: i.author ?? "", what: what(i.kind), field: field(i.kind), name: i.text ?? "" };
  if (isSuggestion(i.targetType)) return ct("mod.item.suggestion", v);
  return say(`mod.item.${i.targetType}`, v);
}

/** "Review of Gibraltar Peak", "Muddy on Mt Majura". */
export function contributionTitle(c: ApiContribution): string {
  const v = { trail: c.trail?.name ?? "", what: what(c.kind), field: field(c.kind) };
  return ct(isSuggestion(c.targetType) ? "contrib.suggestion" : (`contrib.${c.targetType}` as Key), v);
}

/** A removal reason code as the author and moderators read it. */
export const removeReason = (code: string | null) => (code && (REMOVE_REASONS as readonly string[]).includes(code) ? ct(`mod.removeReason.${code}` as Key) : "");

