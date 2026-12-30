"use client";
import { type ApiReview, apiReviewSchema } from "@trailaroo/core/api";
import { ct } from "@trailaroo/core/community-i18n";
import { DIFFICULTY_FELT, PARKING, REVIEW_CONDITIONS, REVIEW_TAGS } from "@trailaroo/core/ratings";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { v7 as uuidv7 } from "uuid";
import { Sheet } from "@/components/explore/sheet";
import { Icon } from "@/components/icon";
import { writer } from "@/lib/account";
import { outbox } from "@/lib/outbox";
import { PhotoPicker, type Picked } from "./photo-picker";

/** What became of a post: live, waiting for a moderator, or saved on this phone until there's signal. */
export type Posted = { state: "live" | "pending" | "queued"; review?: ApiReview };
type Props = { open: boolean; onClose: () => void; slug: string; trailName: string; onPosted: (p: Posted) => void };
type Key = Parameters<typeof ct>[0];

/** If the API hasn't answered by then, the review stays in the outbox and the sheet closes ("Saved on this phone"). */
const WAIT_MS = 8000;
const todayLocal = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

/** The write-a-review sheet (docs/mockups/review.html): stars first, everything else optional. */
export default function WriteReviewSheet({ open, onClose, slug, trailName, onPosted }: Props) {
  const [rating, setRating] = useState(0);
  const [body, setBody] = useState("");
  const [tags, setTags] = useState<string[]>([]);
  const [conditions, setConditions] = useState<string[]>([]);
  const [hikedOn, setHikedOn] = useState(todayLocal);
  const [felt, setFelt] = useState<string>();
  const [parking, setParking] = useState<string>();
  const [photos, setPhotos] = useState<Picked[]>([]);
  // The latest photos, for a post that's waiting on uploads to finish.
  const photosNow = useRef(photos);
  useEffect(() => {
    photosNow.current = photos;
  }, [photos]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Key>();

  const reset = () => {
    setRating(0);
    setBody("");
    setTags([]);
    setConditions([]);
    setHikedOn(todayLocal());
    setFelt(undefined);
    setParking(undefined);
    setPhotos([]);
    setError(undefined);
  };

  const post = async (e: FormEvent) => {
    e.preventDefault();
    if (!rating) return setError("write.ratingNeeded");
    if (photos.some((p) => p.status === "done" && !p.altText.trim())) return setError("photos.altNeeded");
    setBusy(true);
    setError(undefined);
    const by = writer(); // whoever pressed Post, even if someone else signs in while photos upload
    // Pressing Post while photos upload waits for them (up to 2 minutes), then posts.
    for (let waited = 0; photosNow.current.some((p) => p.status === "uploading") && waited < 120_000; waited += 200) await new Promise((r) => setTimeout(r, 200));
    const uploaded = photosNow.current.filter((p) => p.status === "done" && p.upload);
    if (uploaded.some((p) => !p.altText.trim())) {
      setBusy(false);
      return setError("photos.altNeeded");
    }
    const box = outbox();
    // Photo details first: the outbox sends in order, so they're saved before the review that shows them.
    for (const p of uploaded) {
      const up = p.upload;
      if (!up) continue;
      const patch = { altText: p.altText.trim() !== up.altText ? p.altText.trim() : undefined, license: p.license !== "CC-BY-SA-4.0" ? p.license : undefined, pinToTrail: p.pin || undefined };
      if (patch.altText || patch.license || patch.pinToTrail) await box.enqueue({ method: "PATCH", path: `/v1/photos/${up.id}`, body: patch, ...by });
    }
    const payload = { rating, body: body.trim() || undefined, tags, conditions, hikedOn, difficultyFelt: felt, parking, photoIds: uploaded.map((p) => p.upload?.id).filter(Boolean) };
    const key = uuidv7(); // known before sending, so only this write's answer counts
    const outcome = new Promise<Posted | { error: Key }>((resolve) => {
      const timer = setTimeout(() => resolve({ state: "queued" }), WAIT_MS);
      const off = box.subscribe((ev) => {
        if (ev.type === "sent" && ev.key === key) {
          const review = apiReviewSchema.safeParse(ev.body);
          resolve(review.success ? { state: review.data.state === "live" ? "live" : "pending", review: review.data } : { state: "pending" });
        } else if (ev.type === "failed" && ev.key === key) {
          void box.discard(key);
          const known = ["already_reviewed", "too_many_requests"].includes(ev.error);
          resolve({ error: (known ? `status.failed.${ev.error}` : "status.failed.generic") as Key });
        } else return;
        clearTimeout(timer);
        off();
      });
    });
    await box.enqueue({ method: "POST", path: `/v1/trails/${slug}/reviews`, body: payload, key, ...by });
    if (!navigator.onLine) {
      setBusy(false);
      reset();
      return onPosted({ state: "queued" });
    }
    const result = await outcome;
    setBusy(false);
    if ("error" in result) return setError(result.error);
    reset();
    onPosted(result);
  };

  const chips = <T extends string>(all: readonly T[], on: (v: T) => boolean, flip: (v: T) => void, label: (v: T) => string) =>
    all.map((v) => (
      <button key={v} type="button" className="chip" aria-pressed={on(v)} onClick={() => flip(v)}>{label(v)}</button>
    ));

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={ct("write.title", { trail: trailName })}
      foot={
        <button type="submit" form="write-review" className="btn btn-primary" disabled={busy}>
          {!busy ? ct("write.post") : photos.some((p) => p.status === "uploading") ? ct("photos.waitingUploads") : ct("write.posting")}
        </button>
      }
    >
      <form id="write-review" onSubmit={post} noValidate style={{ display: "grid", gap: "var(--space-5)" }}>
        <fieldset className="field">
          <legend>{ct("write.rating")}</legend>
          <div className="star-input">
            {[1, 2, 3, 4, 5].map((s) => (
              <span key={s} style={{ display: "contents" }}>
                <input type="radio" name="stars" id={`star-${s}`} value={s} checked={rating === s} onChange={() => setRating(s)} />
                <label htmlFor={`star-${s}`} className={s <= rating ? "on" : undefined}>
                  <svg aria-hidden="true"><use href="/icons.svg#i-star" /></svg>
                  <span className="visually-hidden">{s === 1 ? ct("reviews.starsOne") : ct("reviews.stars", { count: s })}</span>
                </label>
              </span>
            ))}
          </div>
        </fieldset>
        <label className="field">
          <span>{ct("write.body")} <span className="meta">{ct("write.optional")}</span></span>
          <textarea name="body" maxLength={5000} placeholder={ct("write.bodyPlaceholder")} value={body} onChange={(e) => setBody(e.target.value)} />
        </label>
        <PhotoPicker slug={slug} value={photos} onChange={setPhotos} />
        <fieldset className="field">
          <legend>{ct("write.tags")} <span className="meta">{ct("write.optional")}</span></legend>
          <div className="chips wrap">{chips(REVIEW_TAGS, (v) => tags.includes(v), (v) => setTags(toggle(tags, v)), (v) => ct(`tag.${v}` as Key))}</div>
        </fieldset>
        <fieldset className="field">
          <legend>{ct("write.conditions")} <span className="meta">{ct("write.optional")}</span></legend>
          <div className="chips wrap">{chips(REVIEW_CONDITIONS, (v) => conditions.includes(v), (v) => setConditions(toggle(conditions, v)), (v) => ct(`cond.${v}` as Key))}</div>
        </fieldset>
        <details className="more">
          <summary>{ct("write.more")}</summary>
          <div style={{ display: "grid", gap: "var(--space-4)", marginTop: "var(--space-2)" }}>
            <label className="field">
              <span>{ct("write.hikedOn")}</span>
              <input type="date" name="hikedOn" max={todayLocal()} value={hikedOn} onChange={(e) => setHikedOn(e.target.value || todayLocal())} />
            </label>
            <fieldset className="field">
              <legend>{ct("write.felt")}</legend>
              <div className="chips wrap">{chips(DIFFICULTY_FELT, (v) => felt === v, (v) => setFelt(felt === v ? undefined : v), (v) => ct(`felt.${v}` as Key))}</div>
            </fieldset>
            <fieldset className="field">
              <legend>{ct("write.parking")}</legend>
              <div className="chips wrap">{chips(PARKING, (v) => parking === v, (v) => setParking(parking === v ? undefined : v), (v) => ct(`parking.${v}` as Key))}</div>
            </fieldset>
          </div>
        </details>
        {error && (
          <p className="status-line" data-state="removed" role="alert">
            <Icon id="i-alert" small />
            {ct(error)}
          </p>
        )}
      </form>
    </Sheet>
  );
}
