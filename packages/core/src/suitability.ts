import { z } from "zod";

/**
 * Feature and suitability tags with the evidence behind each one. A tag is only ever set from
 * explicit evidence; a trail without one means "we don't know", never "no" (design > Honest filters).
 */
export const tagKindSchema = z.enum([
  "views", "waterfall", "lake", "river", "beach", "forest", "historic", "cave",
  "dogs-allowed", "dogs-leashed", "dogs-not-allowed", "kid-friendly", "wheelchair",
]);
export type TagKind = z.infer<typeof tagKindSchema>;

export const evidenceSchema = z.discriminatedUnion("kind", [
  /** Tagged on the route relation, or on its ways (`part` when only some ways say so). */
  z.object({ kind: z.literal("route-tag"), key: z.string(), value: z.string(), part: z.literal(true).optional() }),
  /** A mapped feature this far from the route, nearest at `atM` along it. `osm` is like "n123". */
  z.object({ kind: z.literal("nearby"), feature: z.string(), distM: z.number().int().nonnegative(), atM: z.number().int().nonnegative(), osm: z.string().regex(/^[nwr]\d+$/) }),
  /** This share (0–1) of the route runs inside a mapped area. */
  z.object({ kind: z.literal("inside"), feature: z.string(), share: z.number().min(0).max(1) }),
]);
export type Evidence = z.infer<typeof evidenceSchema>;

export const trailTagSchema = z.object({ tag: tagKindSchema, evidence: evidenceSchema });
export type TrailTag = z.infer<typeof trailTagSchema>;

type Tags = Record<string, string>;
const tagged = (key: string, value: string, part?: true): Evidence => ({ kind: "route-tag", key, value, ...(part ? { part } : {}) });

const DOG_RULES: Record<string, TagKind> = { yes: "dogs-allowed", leashed: "dogs-leashed", no: "dogs-not-allowed" };

/** The route's own dog tag wins; otherwise any way saying no means not on part of it, and allowed needs every way to say so. */
function dogTag(relation: Tags, ways: Tags[]): TrailTag | undefined {
  const own = relation.dog?.trim();
  const ownRule = own && Object.hasOwn(DOG_RULES, own) ? DOG_RULES[own] : undefined;
  if (own && ownRule) return { tag: ownRule, evidence: tagged("dog", own) };
  if (!ways.length) return undefined;
  if (ways.some((w) => w.dog === "no")) return { tag: "dogs-not-allowed", evidence: tagged("dog", "no", true) };
  if (!ways.every((w) => w.dog === "yes" || w.dog === "leashed")) return undefined;
  const value = ways.some((w) => w.dog === "leashed") ? "leashed" : "yes";
  return { tag: DOG_RULES[value] as TagKind, evidence: tagged("dog", value) };
}

/** The route's own key=yes, or every one of its ways saying key=yes. */
function saysYes(key: string, relation: Tags, ways: Tags[]): Evidence | undefined {
  if (relation[key] === "yes" || (ways.length > 0 && ways.every((w) => w[key] === "yes"))) return tagged(key, "yes");
  return undefined;
}

/** Tags from the route relation's and its ways' own OSM tags: dogs, wheelchair, kid-friendly (pram or wheelchair access). */
export function routeTagTags(relation: Tags, ways: Tags[]): TrailTag[] {
  const out: TrailTag[] = [];
  const dog = dogTag(relation, ways);
  if (dog) out.push(dog);
  const wheelchair = saysYes("wheelchair", relation, ways);
  if (wheelchair) out.push({ tag: "wheelchair", evidence: wheelchair });
  const kids = wheelchair ?? saysYes("stroller", relation, ways);
  if (kids) out.push({ tag: "kid-friendly", evidence: kids });
  return out;
}
