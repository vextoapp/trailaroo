// Community condition and water reports (SPEC > Feature inventory > Community; Community > Data quality).

/** Days a report shows before it expires; null = until someone trusted clears it. */
export const CONDITION_EXPIRY_DAYS = {
  muddy: 3,
  flooded: 3,
  snow: 5,
  "fallen-tree": 14,
  overgrown: 30,
  "washed-out": 30,
  "wildlife-hazard": 3,
  "markers-missing": 60,
  closed: null,
} as const satisfies Record<string, number | null>;
export type ConditionType = keyof typeof CONDITION_EXPIRY_DAYS;
export const CONDITION_TYPES = Object.keys(CONDITION_EXPIRY_DAYS) as ConditionType[];

/** Water reports pin to a mapped water point and last 7 days. */
export const WATER_TYPES = ["tank-full", "tank-empty", "water-flowing", "creek-dry"] as const;
export type WaterType = (typeof WATER_TYPES)[number];
export const WATER_EXPIRY_DAYS = 7;

/** Report types that are about safety: reports never hide them on their own (they show as disputed instead). */
export const SAFETY_TYPES: readonly string[] = ["closed", "flooded", "washed-out", "wildlife-hazard", "fallen-tree"];

/** "Gone now" from this many different Members clears a non-safety report (Trusted members, stewards and the author clear at once). */
export const GONE_VOTES_TO_CLEAR = 3;
/** However often it's confirmed, a report never lasts longer than this many times its type's life. */
export const MAX_LIFE_FACTOR = 2;

const DAY_MS = 86_400_000;

const lifeDays = (type: ConditionType | WaterType) => ((WATER_TYPES as readonly string[]).includes(type) ? WATER_EXPIRY_DAYS : CONDITION_EXPIRY_DAYS[type as ConditionType]);

/**
 * When a report expires, counted from `from` (when it was made, or last confirmed); null when it waits to be cleared.
 * With `createdAt`, never later than MAX_LIFE_FACTOR times the type's life after the report was made.
 */
export function expiresAt(type: ConditionType | WaterType, from: Date, createdAt?: Date): Date | null {
  const days = lifeDays(type);
  if (days === null) return null;
  const end = from.getTime() + days * DAY_MS;
  return new Date(createdAt ? Math.min(end, createdAt.getTime() + MAX_LIFE_FACTOR * days * DAY_MS) : end);
}
