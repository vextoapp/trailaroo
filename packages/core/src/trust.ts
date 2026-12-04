// Contributor trust levels (SPEC > Community, moderation, trust and safety > Trust levels).

export type Role = "member" | "steward" | "staff";
/** 0 New, 1 Member, 2 Trusted. Stewards and staff come from their role, not from points. */
export type TrustLevel = 0 | 1 | 2;

export type TrustInput = { emailVerified: boolean; accountAgeDays: number; approved: number; upheldReports: number };

export const MEMBER = { accountAgeDays: 7, approved: 3 } as const;
export const TRUSTED = { approved: 25 } as const;
/** New accounts' first reviews and photos wait for a person (SPEC: "held for checks for the first 3"). */
export const HELD_FIRST = 3;

/** Member: verified email, 7 days old, 3 approved contributions. Trusted: 25 approved and no upheld reports. */
export function trustLevel({ emailVerified, accountAgeDays, approved, upheldReports }: TrustInput): TrustLevel {
  if (!emailVerified || accountAgeDays < MEMBER.accountAgeDays || approved < MEMBER.approved) return 0;
  if (approved >= TRUSTED.approved && upheldReports === 0) return 2;
  return 1;
}

/** May this person's post go live without a moderator (when automatic checks pass)? */
export const publishesInstantly = (level: TrustLevel, role: Role): boolean => role !== "member" || level >= 1;
/** May this person confirm or clear other people's condition reports, and edit descriptions with a review window? */
export const isTrusted = (level: TrustLevel, role: Role): boolean => role !== "member" || level >= 2;
/** May this person moderate (the queue, official closures)? */
export const canModerate = (role: Role): boolean => role === "steward" || role === "staff";
