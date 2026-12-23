import { z } from "zod";
import { activitySchema, gapRepairSchema, gapSchema, MAX_EPOCH_MS, pointTupleSchema, spanSchema } from "./recording-schemas";
import { trailPhotoSchema, trailSchema } from "./trail";

/** A trail as the public API serves it: the imported record with community edits applied, plus community data. */
export const apiTrailSchema = trailSchema.extend({
  photos: z.array(trailPhotoSchema),
  /** Present when the description was written by the community (CC BY-SA): who wrote it. */
  descriptionBy: z.array(z.string()).optional(),
  /** The edit that wrote the community description, so it can be reported. */
  descriptionId: z.string().optional(),
  rating: z.object({ avg: z.number().min(1).max(5).nullable(), count: z.number().int().nonnegative() }),
  communityTags: z.array(z.object({ tag: z.string(), count: z.number().int().positive() })),
});
export type ApiTrail = z.infer<typeof apiTrailSchema>;

export const apiTrailListSchema = z.object({ importedAt: z.iso.date(), trails: z.array(apiTrailSchema) });
export type ApiTrailList = z.infer<typeof apiTrailListSchema>;

export const apiErrorSchema = z.object({ error: z.string() });

/** A live community photo (its licence and author are shown with it). Location and camera data are never included. */
export const apiPhotoSchema = z.object({
  id: z.string(),
  width: z.number().int(),
  height: z.number().int(),
  alt: z.string(),
  license: z.enum(["CC-BY-SA-4.0", "CC-BY-4.0"]),
  placeholder: z.string(),
  urls: z.object({ w400: z.string(), w960: z.string(), w1600: z.string() }),
});
export type ApiPhoto = z.infer<typeof apiPhotoSchema>;

/** A review as the API serves it (CC BY-SA 4.0). `state` only on the author's own reviews. */
export const apiReviewSchema = z.object({
  id: z.string(),
  rating: z.number().int().min(1).max(5),
  body: z.string().nullable(),
  tags: z.array(z.string()),
  conditions: z.array(z.string()),
  parking: z.string().nullable(),
  difficultyFelt: z.string().nullable(),
  hikedOn: z.string(),
  activity: z.string().nullable(),
  photoIds: z.array(z.string()),
  /** The review's live photos. */
  photos: z.array(apiPhotoSchema).default([]),
  author: z.object({ name: z.string(), handle: z.string() }),
  createdAt: z.string(),
  state: z.enum(["pending", "live", "hidden", "removed"]).optional(),
});
export type ApiReview = z.infer<typeof apiReviewSchema>;

export const apiReviewListSchema = z.object({
  summary: z.object({ avg: z.number().nullable(), count: z.number().int(), distribution: z.record(z.string(), z.number().int()) }),
  reviews: z.array(apiReviewSchema),
  nextCursor: z.number().int().nullable(),
  /** The signed-in person's own reviews of this trail that aren't live yet. */
  mine: z.array(apiReviewSchema),
  /** The weekly AI summary: only with 10+ live reviews, and only while every review it cites is still live. */
  aiSummary: z
    .object({
      sentences: z.array(z.object({ text: z.string(), sources: z.array(z.number().int()) })),
      /** Numbered from 1 in the order they're first cited. */
      sources: z.array(z.object({ id: z.string(), author: z.string(), rating: z.number().int(), excerpt: z.string() })),
      reviewCount: z.number().int(),
      updatedAt: z.string(),
    })
    .nullable()
    .default(null),
});
export type ApiReviewList = z.infer<typeof apiReviewListSchema>;



/** The answer to an upload: live photos have URLs; a photo waiting for a moderator doesn't yet. */
export const apiUploadSchema = z.object({
  id: z.string(),
  state: z.enum(["pending", "live", "hidden", "removed"]),
  altText: z.string(),
  altSuggested: z.boolean(),
  width: z.number().int(),
  height: z.number().int(),
  placeholder: z.string(),
  hasLocation: z.boolean(),
  urls: apiPhotoSchema.shape.urls.optional(),
});
export type ApiUpload = z.infer<typeof apiUploadSchema>;

/** A saved-trails list. `linkToken` only for its owner; `contains` only when asked about a trail. */
export const apiListSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  visibility: z.enum(["private", "link", "public"]),
  system: z.enum(["favourites"]).nullable(),
  count: z.number().int(),
  linkToken: z.string().nullable().optional(),
  contains: z.boolean().optional(),
});
export type ApiList = z.infer<typeof apiListSchema>;

/** A list with its trails, enough to draw their cards. */
export const apiListDetailSchema = z.object({
  list: apiListSchema,
  owner: z.object({ name: z.string(), handle: z.string() }),
  mine: z.boolean(),
  trails: z.array(trailSchema.pick({ slug: true, osmId: true, name: true, lengthM: true, bbox: true, lines: true, park: true }).extend({ gainM: z.number().nullable(), photos: z.array(trailPhotoSchema) })),
});
export type ApiListDetail = z.infer<typeof apiListDetailSchema>;
export const apiListsSchema = z.array(apiListSchema);

/** A community condition or water report. Always shown below official alerts, with who and when. */
export const apiConditionSchema = z.object({
  id: z.string(),
  kind: z.enum(["condition", "water"]),
  type: z.string(),
  note: z.string().nullable(),
  waterPoi: z.string().nullable(),
  author: z.string(),
  createdAt: z.string(),
  expiresAt: z.string().nullable(),
  unconfirmed: z.boolean(),
  disputed: z.boolean(),
  confirmations: z.number().int(),
  mine: z.boolean(),
  state: z.enum(["pending", "live", "hidden", "removed"]),
});
export type ApiCondition = z.infer<typeof apiConditionSchema>;
export const apiConditionListSchema = z.array(apiConditionSchema);

/** What a moderator or an author acts on. "description" is a community description (its edit suggestion's id). */
export const MOD_TARGETS = ["review", "photo", "condition", "suggestion", "description", "trail", "user", "list"] as const;
export type ModTarget = (typeof MOD_TARGETS)[number];
const trailRef = z.object({ slug: z.string(), name: z.string() }).nullable();

/** One item in the moderation queue, with why it's there. */
export const apiModItemSchema = z.object({
  targetType: z.enum(MOD_TARGETS),
  targetId: z.string(),
  state: z.string().nullable(),
  author: z.string().nullable(),
  trail: trailRef,
  text: z.string().nullable(),
  /** Star rating, condition type or suggested field: the client words it. */
  rating: z.number().int().nullable(),
  kind: z.string().nullable(),
  photoUrl: z.string().nullable(),
  reasons: z.array(z.string()),
  /** Condition reports: shown but not yet confirmed, or kept up after reports because they're about safety. */
  flags: z.array(z.enum(["unconfirmed", "disputed"])),
  reports: z.array(z.object({ reason: z.string(), note: z.string().nullable() })),
  createdAt: z.string(),
  /** False for your own posts: someone else decides those. */
  canAct: z.boolean(),
  appeal: z
    .object({ id: z.string(), message: z.string(), removedBy: z.string().nullable(), removedAt: z.string().nullable(), removedReason: z.string().nullable(), canDecide: z.boolean() })
    .nullable(),
});
export type ApiModItem = z.infer<typeof apiModItemSchema>;
export const MOD_TABS = ["held", "reported", "edits", "appeals"] as const;
/** Items per queue tab. A count above this means "more than a page". */
export const MOD_PAGE = 50;
export type ModTab = (typeof MOD_TABS)[number];
export const apiModQueueSchema = z.object({
  items: z.array(apiModItemSchema),
  counts: z.object({ held: z.number().int(), reported: z.number().int(), edits: z.number().int(), appeals: z.number().int() }),
});
export type ApiModQueue = z.infer<typeof apiModQueueSchema>;

/** The public-to-moderators decision log. */
export const apiModLogSchema = z.array(
  z.object({
    id: z.string(),
    at: z.string(),
    moderator: z.string().nullable(),
    by: z.enum(["moderator", "system"]),
    action: z.string(),
    targetType: z.string(),
    trail: trailRef,
    reason: z.string().nullable(),
  }),
);
export type ApiModLog = z.infer<typeof apiModLogSchema>;

/** One of your own posts, with what happened to it and whether you can appeal. */
export const apiContributionSchema = z.object({
  targetType: z.enum(MOD_TARGETS),
  targetId: z.string(),
  state: z.string(),
  trail: trailRef,
  text: z.string().nullable(),
  rating: z.number().int().nullable(),
  kind: z.string().nullable(),
  createdAt: z.string(),
  removedReason: z.string().nullable(),
  removedNote: z.string().nullable(),
  appeal: z.enum(["open", "restored", "kept"]).nullable(),
  canAppeal: z.boolean(),
});
export type ApiContribution = z.infer<typeof apiContributionSchema>;
export const apiContributionsSchema = z.array(apiContributionSchema);

/** Why a moderator removed something; shown to its author (docs/mockups/moderation.html). */
export const REMOVE_REASONS = ["spam", "abuse", "off_topic", "private_info", "unsafe"] as const;
export type RemoveReason = (typeof REMOVE_REASONS)[number];

/** Stands in for a deleted member's name in a description's credits; the page words it ("a former member"). */
export const FORMER_MEMBER = "@former-member";

/** A public profile: only what the person has made public (live reviews, public lists). */
export const apiProfileSchema = z.object({
  name: z.string(),
  handle: z.string(),
  bio: z.string().nullable(),
  joinedAt: z.string(),
  reviews: z.array(z.object({ id: z.string(), trail: z.object({ slug: z.string(), name: z.string() }), rating: z.number().int(), body: z.string().nullable(), hikedOn: z.string() })),
  lists: z.array(z.object({ id: z.string(), name: z.string(), description: z.string().nullable(), count: z.number().int() })),
});
export type ApiProfile = z.infer<typeof apiProfileSchema>;

/** What a person can change about their profile. Handles: 3–20 lower-case letters, digits or underscores. */
export const HANDLE = /^[a-z0-9_]{3,20}$/;
export const profileInputSchema = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  handle: z.string().trim().toLowerCase().regex(HANDLE).optional(),
  bio: z.string().trim().max(300).optional(),
});

const epochMs = z.number().int().min(0).max(MAX_EPOCH_MS);
const waypointSchema = z.object({ id: z.uuid(), t: epochMs, lon: z.number().min(-180).max(180), lat: z.number().min(-90).max(90), name: z.string().max(80).optional() });

/**
 * Start a recording. The id is made on the phone, so a replay finds the same activity. `owner` is the user id the
 * phone recorded it for: a create sent under any other session is refused (409 wrong_account), so a write queued
 * before a sign-out can never land in the next person's account.
 */
export const activityCreateSchema = z.object({ id: z.uuid({ version: "v7" }), owner: z.uuid(), activity: activitySchema, trail: z.string().regex(/^[a-z0-9-]+$/).nullable(), startedAt: epochMs });
/** A chunk of points, as [seq, t, lon, lat, ele, accuracy, speed]. Sending a point again changes nothing. */
export const activityPointsSchema = z.object({ points: z.array(pointTupleSchema).min(1).max(600) });
/**
 * Finish or edit a recording. Sending `endedAt` makes the server work out the stats and the track. `gaps` is the whole
 * list, from the phone that recorded it; `gapRepairs` changes only the gaps it names, among those stored when it arrives.
 */
export const activityPatchSchema = z
  .object({
    endedAt: epochMs, activity: activitySchema, name: z.string().trim().max(80), note: z.string().trim().max(2000),
    pauses: z.array(spanSchema).max(500), autoPauses: z.array(spanSchema).max(5000), gaps: z.array(gapSchema).max(500), gapRepairs: z.array(gapRepairSchema).max(500), waypoints: z.array(waypointSchema).max(200),
  })
  .partial();

/** The most hikes GET /v1/me/activities lists. A list this long may be cut short. */
export const MY_ACTIVITIES_MAX = 500;

/** One of your own recorded hikes, without its points. Private: only its owner ever gets this. */
export const apiActivitySchema = z.object({
  id: z.uuid(),
  activity: activitySchema,
  trail: z.object({ slug: z.string(), name: z.string() }).nullable(),
  startedAt: z.number().int(),
  endedAt: z.number().int().nullable(),
  durationS: z.number().nullable(),
  movingS: z.number().nullable(),
  distanceM: z.number().nullable(),
  estimatedM: z.number().nullable(),
  gainM: z.number().nullable(),
  lossM: z.number().nullable(),
  climbSource: z.enum(["terrain", "gps"]).nullable(),
  name: z.string().nullable(),
  note: z.string().nullable(),
  pauses: z.array(spanSchema),
  autoPauses: z.array(spanSchema),
  gaps: z.array(gapSchema),
  waypoints: z.array(waypointSchema),
  pointCount: z.number().int(),
});
export type ApiActivity = z.infer<typeof apiActivitySchema>;

/** GET /v1/me/activities: your finished hikes, newest first, with the account they're for (so a list fetched while the session changed can't be taken as another account's). */
export const myActivitiesSchema = z.object({ account: z.string().min(1), activities: z.array(apiActivitySchema) });
export type MyActivities = z.infer<typeof myActivitiesSchema>;

/** The hike with its track, as [t, lon, lat, ele, accuracy]. */
export const apiActivityDetailSchema = apiActivitySchema.extend({ points: z.array(z.tuple([z.number(), z.number(), z.number(), z.number().nullable(), z.number()])) });
export type ApiActivityDetail = z.infer<typeof apiActivityDetailSchema>;
