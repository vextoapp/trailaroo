// The nightly sweep (design: docs/superpowers/specs/2026-12-02-m3-community-design.md). Housekeeping that nothing
// depends on for correctness: expired condition reports are already filtered on read, and trust is re-checked at
// post time. Each step is safe to run twice.
import { and, type Db, editSuggestions, eq, idempotencyKeys, isNotNull, isNull, lt, photos, rateEvents, reputationEvents, reviews, user } from "@trailaroo/db";
import { v7 as uuidv7 } from "uuid";
import { recomputeTrail } from "../community/ratings";
import { originalKey } from "../photos/process";
import { withdrawPhoto } from "../photos/routes";
import { disabledStore, type PhotoStore } from "../photos/storage";
import { refreshTrust } from "../writes/trust";

const DAY_MS = 86_400_000;
/** The outbox never replays a write older than 6 days, so its keys can go after 7. */
export const KEEP_KEYS_DAYS = 7;
/** An uploaded photo nobody posted with a review is deleted after this long. */
export const UNATTACHED_PHOTO_HOURS = 24;
/** A deleted account is removed for good after this long (SPEC > Privacy). */
export const DELETED_ACCOUNT_DAYS = 30;

export type SweepDeps = { db: Db; store: PhotoStore; now?: () => Date };
export type SweepRun = { keys: number; rateEvents: number; photos: number; accounts: number; trustChanged: number; windowsClosed: number; photosSkipped: boolean };

/** Deletes a photo's files (public, private and the original) and marks it deleted. */
async function deletePhoto(db: Db, store: PhotoStore, id: string) {
  await withdrawPhoto(db, store, id, true);
  await store.remove("private", originalKey(id));
}

export async function runSweeps({ db, store, now = () => new Date() }: SweepDeps): Promise<SweepRun> {
  const at = now();
  const ago = (ms: number) => new Date(at.getTime() - ms);

  // Idempotency keys and rate-limit counts past their use.
  const keysExpired = ago(KEEP_KEYS_DAYS * DAY_MS);
  const keys = await db.delete(idempotencyKeys).where(lt(idempotencyKeys.createdAt, keysExpired)).returning({ key: idempotencyKeys.key });
  const rate = await db.delete(rateEvents).where(lt(rateEvents.createdAt, keysExpired)).returning({ id: rateEvents.userId });

  // Steps that delete photo files need a store that can delete them. Without one (R2 not set up for this run),
  // they wait: deleting the rows would leave the files public with nothing pointing at them.
  const canDeleteFiles = store !== disabledStore;
  if (!canDeleteFiles) console.warn("sweep: no photo storage set up, so unposted photos and deleted accounts wait for a run that has it");

  // Photos uploaded but never posted: their location-free copies still shouldn't sit around.
  const orphans = canDeleteFiles
    ? await db
        .select({ id: photos.id })
        .from(photos)
        .where(and(isNull(photos.parentId), isNull(photos.deletedAt), lt(photos.createdAt, ago(UNATTACHED_PHOTO_HOURS * 3_600_000))))
    : [];
  for (const p of orphans) await deletePhoto(db, store, p.id);

  // A Trusted member's description edit is live for 48 hours of review; after that nobody objected, so it's accepted.
  const closed = await db
    .update(editSuggestions)
    .set({ state: "accepted", decidedAt: at })
    .where(and(eq(editSuggestions.state, "live"), lt(editSuggestions.reviewWindowEndsAt, at)))
    .returning({ id: editSuggestions.id, userId: editSuggestions.userId });
  for (const s of closed) await db.insert(reputationEvents).values({ id: uuidv7(), userId: s.userId, kind: "approved", ref: { type: "suggestion", id: s.id } }).onConflictDoNothing();

  // Accounts deleted 30+ days ago: their photo files first (rows cascade with the account, files don't), then the account.
  const gone = canDeleteFiles
    ? await db.select({ id: user.id }).from(user).where(and(isNotNull(user.deletedAt), lt(user.deletedAt, ago(DELETED_ACCOUNT_DAYS * DAY_MS))))
    : [];
  for (const u of gone) {
    const theirs = await db.select({ id: photos.id }).from(photos).where(eq(photos.ownerId, u.id));
    for (const p of theirs) await deletePhoto(db, store, p.id);
    // Their reviews go with the account: recount those trails' ratings afterwards.
    const rated = await db.selectDistinct({ trailId: reviews.trailId }).from(reviews).where(eq(reviews.userId, u.id));
    await db.delete(user).where(eq(user.id, u.id));
    for (const r of rated) await recomputeTrail(db, r.trailId);
  }

  // Trust levels: account age alone can lift someone to Member, so recompute everyone who isn't a steward or staff.
  let trustChanged = 0;
  const members = await db.select({ id: user.id, level: user.trustLevel }).from(user).where(and(eq(user.role, "member"), isNull(user.deletedAt), isNull(user.bannedAt)));
  for (const m of members) if ((await refreshTrust(db, m.id, at)) !== m.level) trustChanged++;

  return { keys: keys.length, rateEvents: rate.length, photos: orphans.length, accounts: gone.length, trustChanged, windowsClosed: closed.length, photosSkipped: !canDeleteFiles };
}

/** Rows touched, for the cron log. */
export const describeSweep = (r: SweepRun) =>
  `sweep: ${r.keys} keys, ${r.rateEvents} rate events, ${r.photos} unposted photos, ${r.accounts} accounts removed, ${r.trustChanged} trust changes, ${r.windowsClosed} review windows closed`;

