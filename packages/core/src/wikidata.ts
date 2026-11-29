import { z } from "zod";

/** Longest description kept for a top sight; Wikidata descriptions are meant to be a short phrase. */
export const MAX_DESCRIPTION = 160;

const bodySchema = z.object({
  entities: z.record(
    z.string(),
    z.object({ id: z.string(), missing: z.string().optional(), descriptions: z.record(z.string(), z.object({ value: z.string() })).optional() }),
  ),
});

function tidy(text: string): string {
  const t = text.trim().replace(/\s+/g, " ");
  const cap = t.charAt(0).toUpperCase() + t.slice(1);
  if (cap.length <= MAX_DESCRIPTION) return cap;
  const cut = cap.slice(0, MAX_DESCRIPTION - 1);
  return `${cut.slice(0, cut.lastIndexOf(" ")).replace(/[\s,;:.]+$/, "")}…`;
}

/** English descriptions by Q-id from a Wikidata `wbgetentities` response (CC0). Items without one are left out. */
export function descriptionsFrom(body: unknown): Map<string, string> {
  const out = new Map<string, string>();
  // Keyed by the id asked for: a redirected item answers under that key with its new id inside.
  for (const [id, e] of Object.entries(bodySchema.parse(body).entities)) {
    const en = e.descriptions?.en?.value?.trim();
    if (e.missing === undefined && en) out.set(id, tidy(en));
  }
  return out;
}
